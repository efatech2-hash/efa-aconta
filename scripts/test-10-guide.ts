import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  GUIDE_INTRODUCTION,
  GUIDE_STEPS,
  GUIDE_TITLE,
  buildGuideSpeechQueue,
} from '../src/lib/guideContent';
import {
  isSpeechSupported,
  sanitizeTextForSpeech,
  speakFrench,
  stopFrenchSpeech,
} from '../src/lib/speech';
import { PLAN_CONFIGS } from '../src/lib/checkLimits';

function readRepo(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

console.log('=== TEST MODIFICATION 10 : GUIDE UTILISATION + VOIX EFA ===');

// 1. Contenu exact & structure stricte (Introduction + Étapes 1 à 6 uniquement)
assert.equal(GUIDE_TITLE, "GUIDE D'UTILISATION - EFA ACONTA");
assert.equal(
  GUIDE_INTRODUCTION,
  "Une application simple. EFA Aconta a été conçue pour être la plus simple possible. Si vous savez utiliser WhatsApp, vous savez utiliser EFA Aconta. Il n'y a que 3 boutons fondamentaux à maîtriser : 1. Le Stock, 2. Vendre, 3. Mon Argent, la Caisse."
);
assert.equal(GUIDE_STEPS.length, 6, 'Le guide doit contenir exactement 6 étapes');
assert.deepEqual(
  GUIDE_STEPS.map((s) => s.title),
  [
    'Étape 1 : Le Stock',
    'Étape 2 : Vendre, la boutique',
    'Étape 3 : Mon Argent, la caisse',
    'Étape 4 : Autres fonctionnalités',
    "Étape 5 : Connexion de l'employé",
    'Étape 6 : Parrainage',
  ]
);

// Pas d'étape Forfaits, pas de Conclusion
for (const step of GUIDE_STEPS) {
  assert.equal(/forfait/i.test(step.title), false, "Aucune étape Forfaits ne doit exister");
  assert.equal(/conclusion/i.test(step.title), false, "Aucune étape Conclusion ne doit exister");
}

// 2. File de lecture "Écouter tout le guide" dans l'ordre exact
const queue = buildGuideSpeechQueue();
assert.equal(queue.length, 7);
assert.equal(queue[0].id, 'intro');
assert.equal(queue[0].text, GUIDE_INTRODUCTION);
assert.equal(queue[1].id, 'etape-1');
assert.equal(queue[6].id, 'etape-6');

// 3. Nettoyage texte avant lecture vocale (sans symboles, étoiles, flèches, emojis)
const dirty = "📖 ★ Étape 1 ➔ Cliquez *ici* • 10 000 F → ✅";
const cleaned = sanitizeTextForSpeech(dirty);
assert.equal(/[📖★➔*•→✅]/.test(cleaned), false);
assert.ok(cleaned.includes('Étape 1'));
assert.ok(cleaned.includes('10 000 F'));

// 4. Vérification comportement quand speechSynthesis est absent (aucun plantage)
const prevWindow = (globalThis as any).window;
const prevUtterance = (globalThis as any).SpeechSynthesisUtterance;
try {
  delete (globalThis as any).window;
  delete (globalThis as any).SpeechSynthesisUtterance;
  assert.equal(isSpeechSupported(), false);
  let fallbackEnded = false;
  speakFrench('Test sans voix', () => {
    fallbackEnded = true;
  }, { ignoreMute: true });
  assert.equal(fallbackEnded, true, 'onEnd doit être appelé même sans synthèse vocale');
  stopFrenchSpeech();

  // 5. Simulation speechSynthesis : lecture étape, mute global, arrêt immédiat
  const spoken: string[] = [];
  let cancelCount = 0;

  class MockUtterance {
    text: string;
    lang = '';
    rate = 1;
    pitch = 1;
    voice: any = null;
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(text: string) {
      this.text = text;
    }
  }

  const mockStorage = new Map<string, string>();
  (globalThis as any).SpeechSynthesisUtterance = MockUtterance;
  (globalThis as any).localStorage = {
    getItem: (k: string) => mockStorage.get(k) ?? null,
    setItem: (k: string, v: string) => mockStorage.set(k, v),
  };
  (globalThis as any).window = {
    speechSynthesis: {
      cancel: () => {
        cancelCount += 1;
      },
      getVoices: () => [{ lang: 'fr-FR', name: 'Voix FR' }],
      speak: (u: MockUtterance) => {
        spoken.push(u.text);
        if (u.onend) u.onend();
      },
    },
    dispatchEvent: () => true,
  };

  assert.equal(isSpeechSupported(), true);

  // Voix automatique coupée -> comportement existant inchangé
  mockStorage.set('efa_voice_on', 'false');
  speakFrench('Action auto muette');
  assert.equal(spoken.length, 0);

  // Clic explicite dans le Guide -> ignoreMute permet d'écouter
  speakFrench(`${GUIDE_STEPS[0].title}. ${GUIDE_STEPS[0].text}`, undefined, { ignoreMute: true });
  assert.equal(spoken.length, 1);
  assert.ok(spoken[0].startsWith('Étape 1 : Le Stock'));

  // Clic sur Étape 2 -> annule la lecture précédente et lit uniquement Étape 2
  const cancelBefore = cancelCount;
  speakFrench(`${GUIDE_STEPS[1].title}. ${GUIDE_STEPS[1].text}`, undefined, { ignoreMute: true });
  assert.ok(cancelCount > cancelBefore);
  assert.equal(spoken.length, 2);
  assert.ok(spoken[1].startsWith('Étape 2 : Vendre, la boutique'));

  // Arrêt explicite
  const cancelBeforeStop = cancelCount;
  stopFrenchSpeech();
  assert.equal(cancelCount, cancelBeforeStop + 1);
} finally {
  (globalThis as any).window = prevWindow;
  (globalThis as any).SpeechSynthesisUtterance = prevUtterance;
}

// 6. Contrôles statiques : accès universel, réutilisation Voix EFA, Micro Pro intact
const homeSrc = readRepo('src/components/HomeScreen.tsx');
assert.ok(homeSrc.includes('gold-tca-card'), 'Le cadre jaune/or doit exister');
assert.ok(homeSrc.includes('setShowGuideModal(true)'), 'Le bouton Guide doit ouvrir le modal');
assert.ok(homeSrc.includes('<GuideModal isOpen={showGuideModal}'), 'GuideModal doit être monté dans HomeScreen');
assert.ok(homeSrc.includes('BookOpen'), 'Icône livre ouvert présente');

// Le bouton Guide ne doit être bloqué ni par isPro ni par isPatron
const guideBtnIdx = homeSrc.indexOf('setShowGuideModal(true)');
assert.ok(guideBtnIdx > 0);
const guideBtnContext = homeSrc.slice(Math.max(0, guideBtnIdx - 250), guideBtnIdx + 400);
assert.equal(/isPro|isPatron|isBoutiquePro/.test(guideBtnContext), false, 'Le bouton Guide doit être accessible à tous');

const guideModalSrc = readRepo('src/components/GuideModal.tsx');
assert.ok(guideModalSrc.includes("from '../lib/speech'"), 'GuideModal doit réutiliser Voix EFA (src/lib/speech.ts)');
assert.equal(guideModalSrc.includes('new SpeechSynthesisUtterance'), false, 'Aucun 2ème moteur de voix ne doit être créé');
assert.ok(guideModalSrc.includes('Écouter tout le guide'));
assert.ok(guideModalSrc.includes('Arrêter'));
assert.ok(guideModalSrc.includes('stopFrenchSpeech()'));

// Micro Pro STRICTEMENT inchangé
assert.equal(PLAN_CONFIGS.trial.hasVocal, false);
assert.equal(PLAN_CONFIGS.free.hasVocal, false);
assert.equal(PLAN_CONFIGS.populaire.hasVocal, false);
assert.equal(PLAN_CONFIGS.pro.hasVocal, true);

console.log('✅ TOUS LES TESTS DE LA MODIFICATION 10 SONT PASSÉS AVEC SUCCÈS !');
