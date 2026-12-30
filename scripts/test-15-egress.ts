import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { PLAN_COMPRESSION_CONFIGS } from '../src/lib/productCompressor';

function readRepo(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

console.log('=== TEST 15 : OPTIMISATIONS EGRESS SUPABASE ===');

// 1. Service Worker : cache-first strict sur images publiques efa-photos, jamais DB/Auth/API
const sw = readRepo('public/sw.js');
assert.ok(sw.includes('efa-aconta-img-cache-v1'), 'Cache images dédié présent');
assert.ok(sw.includes('/storage/v1/object/public/efa-photos/'), 'Cache limité strictement au bucket public efa-photos');
assert.ok(sw.includes('IMG_CACHE_MAX_ENTRIES'), 'Cache borné pour téléphones bas de gamme');
assert.ok(sw.includes("url.pathname.startsWith('/rest/')"), 'PostgREST jamais intercepté');
assert.ok(sw.includes("url.pathname.startsWith('/auth/')"), 'Auth jamais interceptée');
assert.ok(sw.includes("url.pathname.startsWith('/api/')"), 'API backend jamais interceptée');

// 2. Cache-Control 1 an sur tous les uploads Storage
const prodStorage = readRepo('src/lib/productStorage.ts');
assert.equal((prodStorage.match(/cacheControl:\s*'31536000'/g) || []).length, 4, '4 uploads productStorage ont cacheControl 1 an');
const camera = readRepo('src/lib/camera.ts');
assert.ok(camera.includes("cacheControl: '31536000'"), 'Upload caméra a cacheControl 1 an');

// 3. Compression mobile allégée
assert.ok(PLAN_COMPRESSION_CONFIGS.gratuit.maxBytes <= 120 * 1024);
assert.ok(PLAN_COMPRESSION_CONFIGS.payant.maxBytes <= 160 * 1024);
assert.ok(PLAN_COMPRESSION_CONFIGS.pro.maxBytes <= 220 * 1024);

// 4. Realtime filtré par boutique_id + sync incrémentale par table (aucune coupure du Realtime)
const app = readRepo('src/App.tsx');
assert.ok(app.includes('const btqFilter = `boutique_id=eq.${activeBtqId}`'), 'App.tsx filtre Realtime par boutique_id');
assert.ok(app.includes("filter: `id=eq.${activeBtqId}`"), 'App.tsx filtre boutiques Realtime par id');
assert.ok(app.includes('pendingRealtimeTablesRef'), 'App.tsx cumule les tables modifiées');
assert.ok(app.includes('wantTable('), 'App.tsx sync de manière incrémentale par table');
assert.ok(app.includes('canUseMultiBoutique(currentPatron)'), 'App.tsx évite getOwnerStores pour les comptes mono-boutique');
assert.equal(/table:\s*'historique_actions'/.test(app), false, 'App.tsx n écoute plus historique_actions inutilement');

const monArgent = readRepo('src/components/MonArgentScreen.tsx');
assert.ok(monArgent.includes('const btqFilter = `boutique_id=eq.${activeBoutiqueId}`'), 'MonArgent filtre Realtime par boutique_id');
assert.ok(monArgent.includes('filter: `id=eq.${activeBoutiqueId}`'), 'MonArgent filtre boutiques Realtime par id');

const hist = readRepo('src/components/HistoriqueScreen.tsx');
assert.ok(hist.includes('filter: `boutique_id=eq.${activeBoutiqueId}`'), 'Historique filtre Realtime par boutique_id');

const mesVentes = readRepo('src/components/MesVentesScreen.tsx');
assert.ok(mesVentes.includes('boutique_id=eq.${activeBoutiqueId}'), 'MesVentes filtre Realtime par boutique_id');
assert.ok(mesVentes.includes(".gte('date', sinceIso)"), 'MesVentes limité à 48h (affichage jour uniquement)');
assert.ok(mesVentes.includes('.limit(200)'), 'MesVentes borné à 200 lignes');

// 5. Cache court anti-doublon sur Inventaire et Stock
const inventaire = readRepo('src/components/InventaireView.tsx');
assert.ok(inventaire.includes('INVENTAIRE_CACHE_TTL_MS = 45000'), 'Inventaire cache 45s actif');
const stock = readRepo('src/components/StockScreen.tsx');
assert.ok(stock.includes('45000'), 'Stock cache 45s actif');
assert.equal((stock.match(/loading="lazy"/g) || []).length >= 3, true, 'Images lazy dans StockScreen');

// 6. Migration SQL index sûre & idempotente (zéro modification de données)
const sql = readRepo('supabase/migrations/20261230_000011_egress_indexes.sql');
assert.equal(/DELETE FROM|UPDATE |DROP TABLE|DROP COLUMN/i.test(sql), false, 'Aucune opération destructive SQL');
assert.ok(sql.includes('CREATE INDEX IF NOT EXISTS'));
assert.ok(sql.includes('information_schema.columns'));
assert.ok(sql.includes("NOTIFY pgrst, 'reload schema'"));

console.log('✅ TOUS LES TESTS D OPTIMISATION EGRESS (SUITE 15) ONT RÉUSSI !');
