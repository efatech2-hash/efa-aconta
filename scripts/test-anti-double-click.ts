/**
 * Test anti-double-clic & course limite essai (8/7)
 * Vérifie :
 * 1. Double-clic rapide sur Stock (Enregistrer & Mettre en magasin) => 1 seul produit créé
 * 2. Limite essai 7 produits avec 2 clics concurrents à 6/7 => 1 seul autorisé (7/7), jamais 8/7
 * 3. Double-clic rapide sur Dépenses => 1 seule dépense créée, verrou libéré en cas d'erreur / solde insuffisant
 * 4. Double-clic rapide sur Employés => 1 seul employé créé, vérification quota exécutée sous verrou
 * 5. Contrats statiques sur les composants critiques (verrou useRef synchrone avant await, Loader2, disabled)
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function createAsyncLockedAction<TArgs extends any[], TRes>(
  fn: (...args: TArgs) => Promise<TRes>,
  state: { refLocked: boolean; uiLoading: boolean }
) {
  return async (...args: TArgs): Promise<TRes | undefined> => {
    if (state.refLocked || state.uiLoading) return undefined;
    state.refLocked = true;
    state.uiLoading = true;
    try {
      return await fn(...args);
    } finally {
      state.refLocked = false;
      state.uiLoading = false;
    }
  };
}

async function testStockDoubleClickAndTrialLimit() {
  const products: string[] = [];
  const state = { refLocked: false, uiLoading: false };
  const TRIAL_LIMIT = 7;

  // Pré-remplir 6 produits (6/7)
  for (let i = 1; i <= 6; i++) products.push(`prod-${i}`);

  const checkCanAddProduct = async () => {
    await sleep(40); // simule latence réseau Togo/Bénin
    return { allowed: products.length < TRIAL_LIMIT, count: products.length, max: TRIAL_LIMIT };
  };

  const saveProduct = createAsyncLockedAction(async (nom: string, isMagasin: boolean) => {
    const quota = await checkCanAddProduct();
    if (!quota.allowed) return { ok: false, reason: 'quota' };
    await sleep(30); // simule insert Supabase
    products.push(`${isMagasin ? 'mag' : 'btq'}-${nom}`);
    return { ok: true };
  }, state);

  // Double-clic rapide simultané (ENREGISTRER + Mettre en magasin) à 6/7
  const [r1, r2, r3] = await Promise.all([
    saveProduct('Huile', false),
    saveProduct('Huile', true),
    saveProduct('Riz', false),
  ]);

  assert.equal(products.length, 7, `Attendu 7 produits max, obtenu ${products.length} (dépassement 8/7 évité)`);
  assert.equal(r1?.ok, true);
  assert.equal(r2, undefined, '2e clic simultané doit être bloqué immédiatement');
  assert.equal(r3, undefined, '3e clic simultané doit être bloqué immédiatement');
  assert.equal(state.refLocked, false, 'Le verrou doit être relâché après la fin');
  assert.equal(state.uiLoading, false, 'isLoading doit être remis à false');

  // Nouvelle tentative légitime à 7/7 : doit être bloquée proprement et relâcher le verrou
  const r4 = await saveProduct('Sucre', false);
  assert.deepEqual(r4, { ok: false, reason: 'quota' });
  assert.equal(products.length, 7, 'Toujours 7/7, jamais 8/7');
  assert.equal(state.refLocked, false, 'Verrou libéré après blocage quota');
  assert.equal(state.uiLoading, false);

  // Vérification double-clic rapide sur stock hors plafond (1 seule insertion)
  const freshProducts: string[] = [];
  const state2 = { refLocked: false, uiLoading: false };
  const saveFresh = createAsyncLockedAction(async (nom: string) => {
    await sleep(25);
    freshProducts.push(nom);
    return nom;
  }, state2);
  await Promise.all([saveFresh('Savon'), saveFresh('Savon')]);
  assert.equal(freshProducts.length, 1, 'Double-clic sur stock doit créer strictement 1 produit');
}

async function testDepenseDoubleClickAndErrorReset() {
  const depenses: number[] = [];
  const state = { refLocked: false, uiLoading: false };
  let caisse = 5000;

  const addDepense = createAsyncLockedAction(async (montant: number) => {
    await sleep(30);
    if (montant > caisse) {
      throw new Error('Solde insuffisant');
    }
    caisse -= montant;
    depenses.push(montant);
    return true;
  }, state);

  // Double-clic sur dépense valide
  const [a, b] = await Promise.all([addDepense(2000), addDepense(2000)]);
  assert.equal(a, true);
  assert.equal(b, undefined);
  assert.equal(depenses.length, 1, 'Double-clic sur dépense doit créer strictement 1 dépense');
  assert.equal(caisse, 3000);

  // Dépense trop élevée -> erreur -> verrou libéré
  await assert.rejects(() => addDepense(9999), /Solde insuffisant/);
  assert.equal(state.refLocked, false, 'Verrou dépense libéré après erreur');
  assert.equal(state.uiLoading, false);

  // Clic suivant valide fonctionne normalement
  const c = await addDepense(1000);
  assert.equal(c, true);
  assert.equal(depenses.length, 2);
}

async function testEmployeDoubleClickUnderLock() {
  const employes: string[] = [];
  const state = { refLocked: false, uiLoading: false };
  let quotaCalls = 0;

  const checkCanAddEmploye = async () => {
    quotaCalls += 1;
    await sleep(35);
    return employes.length < 1;
  };

  const addEmploye = createAsyncLockedAction(async (nom: string) => {
    const allowed = await checkCanAddEmploye();
    if (!allowed) return false;
    await sleep(25);
    employes.push(nom);
    return true;
  }, state);

  const [e1, e2] = await Promise.all([addEmploye('Kofi'), addEmploye('Kofi')]);
  assert.equal(e1, true);
  assert.equal(e2, undefined);
  assert.equal(employes.length, 1, 'Double-clic employé doit créer strictement 1 accès');
  assert.equal(quotaCalls, 1, 'checkCanAddEmploye doit être appelé une seule fois sous verrou');
  assert.equal(state.refLocked, false);
  assert.equal(state.uiLoading, false);
}

function assertLockBeforeAwait(
  content: string,
  fileName: string,
  fnMarker: string,
  lockVar: string,
  awaitMarker: string
) {
  const fnIdx = content.indexOf(fnMarker);
  assert.ok(fnIdx !== -1, `${fileName}: fonction introuvable (${fnMarker})`);
  const slice = content.slice(fnIdx, fnIdx + 3500);
  const lockIdx = slice.indexOf(`${lockVar}.current = true`);
  const awaitIdx = slice.indexOf(awaitMarker);
  assert.ok(lockIdx !== -1, `${fileName}: ${lockVar}.current = true manquant dans ${fnMarker}`);
  assert.ok(awaitIdx !== -1, `${fileName}: ${awaitMarker} introuvable dans ${fnMarker}`);
  assert.ok(
    lockIdx < awaitIdx,
    `${fileName}: ${lockVar}.current = true doit précéder ${awaitMarker} (verrou synchrone avant await)`
  );
}

function testStaticContracts() {
  const root = process.cwd();
  const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8');

  const stock = read('src/components/StockScreen.tsx');
  assert.ok(stock.includes('Loader2'), 'StockScreen doit importer/afficher Loader2');
  assert.ok(stock.includes('disabled:opacity-60 disabled:cursor-not-allowed'), 'StockScreen doit styliser disabled');
  assertLockBeforeAwait(stock, 'StockScreen.tsx', 'const saveNewProduct', 'saveLockRef', 'await checkCanAddProduct');
  assertLockBeforeAwait(stock, 'StockScreen.tsx', 'const handleConfirmDelete', 'deleteLockRef', 'await ');

  const ajouter = read('src/components/AjouterStockScreen.tsx');
  assert.ok(ajouter.includes('Loader2'), 'AjouterStockScreen doit importer/afficher Loader2');
  assert.ok(ajouter.includes('disabled:opacity-60 disabled:cursor-not-allowed'), 'AjouterStockScreen doit styliser disabled');
  assertLockBeforeAwait(ajouter, 'AjouterStockScreen.tsx', 'const saveProduct', 'saveLockRef', 'await checkCanAddProduct');

  const employes = read('src/components/EmployesScreen.tsx');
  assert.ok(employes.includes('Loader2'), 'EmployesScreen doit importer/afficher Loader2');
  assert.ok(employes.includes('disabled:opacity-60 disabled:cursor-not-allowed'), 'EmployesScreen doit styliser disabled');
  assertLockBeforeAwait(employes, 'EmployesScreen.tsx', 'const handleAddEmploye', 'addEmpLockRef', 'await checkCanAddEmploye');
  assertLockBeforeAwait(employes, 'EmployesScreen.tsx', 'const handleConfirmDelete', 'delEmpLockRef', 'await ');
  assertLockBeforeAwait(employes, 'EmployesScreen.tsx', 'const handleSaveEditEmpName', 'editEmpLockRef', 'await ');
  assert.ok(
    employes.includes('editEmpLockRef.current = false;\n      setIsSavingEditEmp(false);'),
    'EmployesScreen: handleSaveEditEmpName doit relâcher editEmpLockRef dans finally'
  );

  const monArgent = read('src/components/MonArgentScreen.tsx');
  assert.ok(monArgent.includes('Loader2'), 'MonArgentScreen doit importer/afficher Loader2');
  assert.ok(monArgent.includes('disabled:opacity-60 disabled:cursor-not-allowed'), 'MonArgentScreen doit styliser disabled');
  assert.ok(monArgent.includes('depenseLockRef.current = true'), 'MonArgentScreen: depenseLockRef requis');

  const fournisseurs = read('src/components/FournisseursScreen.tsx');
  assert.ok(fournisseurs.includes('Loader2'), 'FournisseursScreen doit importer/afficher Loader2');
  assert.ok(fournisseurs.includes('saveFrnLockRef.current = true'), 'FournisseursScreen: saveFrnLockRef requis');
  assert.ok(fournisseurs.includes('saveLigneLockRef.current = true'), 'FournisseursScreen: saveLigneLockRef requis');
  assert.ok(fournisseurs.includes('saveRembLockRef.current = true'), 'FournisseursScreen: saveRembLockRef requis');

  const productForm = read('src/components/aconta/ProductForm.tsx');
  assert.ok(productForm.includes('Loader2'), 'ProductForm doit importer/afficher Loader2');
  assertLockBeforeAwait(productForm, 'ProductForm.tsx', 'const handleSubmit', 'saveLockRef', 'await checkProductQuota');

  const arrivage = read('src/components/NouvelArrivageModal.tsx');
  assert.ok(arrivage.includes('Loader2'), 'NouvelArrivageModal doit afficher Loader2');
  assert.ok(arrivage.includes('savingRef.current = true'), 'NouvelArrivageModal: savingRef requis');

  const mesBoutiques = read('src/components/MesBoutiquesScreen.tsx');
  assert.ok(mesBoutiques.includes('Loader2'), 'MesBoutiquesScreen doit afficher Loader2');
  assertLockBeforeAwait(mesBoutiques, 'MesBoutiquesScreen.tsx', 'const handleCreateSubmit', 'createLockRef', 'await createSubBoutique');

  const presences = read('src/components/PresencesTab.tsx');
  assert.ok(presences.includes('Loader2'), 'PresencesTab doit afficher Loader2');
  assertLockBeforeAwait(presences, 'PresencesTab.tsx', 'const handleSaveCorrection', 'saveEditLockRef', 'await ');

  const settings = read('src/components/SettingsModal.tsx');
  assert.ok(settings.includes('Loader2'), 'SettingsModal doit afficher Loader2');
  assertLockBeforeAwait(settings, 'SettingsModal.tsx', 'const handleSaveProfilPatron', 'saveProfilLockRef', 'await ');
  assertLockBeforeAwait(settings, 'SettingsModal.tsx', 'const handleSaveBoutiqueBloc', 'saveBoutiqueLockRef', 'await ');
  assertLockBeforeAwait(settings, 'SettingsModal.tsx', 'const handleSaveEditEmpNom', 'saveEditEmpLockRef', 'await ');
  assertLockBeforeAwait(settings, 'SettingsModal.tsx', 'const handleChangePinSubmit', 'savePinLockRef', 'await ');
  assertLockBeforeAwait(settings, 'SettingsModal.tsx', 'const handleValidateOtpReset', 'saveOtpResetLockRef', 'await ');
}

async function main() {
  await testStockDoubleClickAndTrialLimit();
  await testDepenseDoubleClickAndErrorReset();
  await testEmployeDoubleClickUnderLock();
  testStaticContracts();
  console.log('✅ test-anti-double-click: PASS (double-clics Stock/Dépenses/Employés, limite 7/7, contrats statiques)');
}

main().catch((err) => {
  console.error('❌ test-anti-double-click FAIL:', err);
  process.exit(1);
});
