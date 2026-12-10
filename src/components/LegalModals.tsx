import React from 'react';
import { X, FileText, Shield } from 'lucide-react';

export type LegalModalType = 'conditions' | 'confidentialite' | null;

export const CONDITIONS_UTILISATION_SECTIONS: Array<{ title: string; lines: string[] }> = [
  {
    title: '1. Présentation',
    lines: [
      'EFA-ACONTA est une application de gestion de boutique, de caisse, de stock et de ventes, développée par EFA TECHNOLOGIE / YESSOUFOU malik.',
      'En utilisant EFA-ACONTA, tu acceptes ces conditions.',
    ],
  },
  {
    title: '2. Inscription',
    lines: [
      "Pour utiliser l'application, tu dois créer un compte avec ton nom, ton numéro de téléphone et un mot de passe. Tu es responsable de la confidentialité de ton compte. Si quelqu'un utilise ton compte, c'est ta responsabilité.",
    ],
  },
  {
    title: '3. Services proposés',
    lines: [
      'EFA-ACONTA permet de :',
      '- Enregistrer les ventes',
      '- Suivre la caisse dans la partie "MON ARGENT"',
      '- Suivre les bénéfices et les ventes du jour',
      '- Suivre le stock',
      '- Voir quel employé a vendu quoi',
      '- Gérer les employés et leurs accès',
    ],
  },
  {
    title: '4. Rôles',
    lines: [
      '- Le Patron : il est propriétaire du compte, il voit tout, il peut ajouter ou supprimer des employés.',
      "- L'Employé : il a seulement accès à ce que le patron lui autorise. Il ne peut pas voir les bénéfices du patron s'il n'y a pas accès.",
    ],
  },
  {
    title: '5. Paiements et Abonnement',
    lines: [
      "Certaines fonctionnalités sont gratuites, d'autres sont payantes par abonnement mensuel / annuel.",
      "Les prix sont affichés dans l'application avant le paiement. Aucun remboursement après utilisation du service, sauf erreur technique prouvée de notre part.",
    ],
  },
  {
    title: "6. Responsabilités de l'utilisateur",
    lines: [
      "Tu t'engages à :",
      '- Ne pas utiliser EFA-ACONTA pour des activités illégales',
      '- Ne pas partager ton compte à des personnes non autorisées',
      '- Entrer des informations vraies',
      "- Ne pas tenter de pirater ou de modifier l'application",
    ],
  },
  {
    title: "7. Responsabilités d'EFA-ACONTA",
    lines: [
      "Nous faisons tout pour que l'application fonctionne 24h/24. Mais nous ne sommes pas responsables :",
      "- D'une coupure d'internet de l'utilisateur",
      "- D'une perte de données causée par la suppression du compte par l'utilisateur",
      "- D'une mauvaise utilisation par l'employé",
    ],
  },
  {
    title: '8. Suspension du compte',
    lines: [
      'Nous pouvons suspendre ou supprimer un compte en cas de fraude, de non-paiement, ou de non-respect de ces conditions, sans remboursement.',
    ],
  },
  {
    title: '9. Modification des conditions',
    lines: [
      "Nous pouvons modifier ces conditions à tout moment. La nouvelle version sera visible dans l'application. Continuer à utiliser l'application veut dire que tu acceptes.",
    ],
  },
  {
    title: '10. Contact',
    lines: [
      'Pour toute question : efatech2@gmail.com / (+228) 96100972',
      'Dernière mise à jour : 10/12/2026',
    ],
  },
];

export const POLITIQUE_CONFIDENTIALITE_SECTIONS: Array<{ title: string; lines: string[] }> = [
  {
    title: '1. Qui sommes-nous ?',
    lines: [
      'EFA-ACONTA est éditée par EFA TECHNOLOGIE , basée à Lomé, Togo .',
      'Contact : efatech2@gmail.com / (+228) 96100972',
    ],
  },
  {
    title: '2. Quelles données nous collectons ?',
    lines: [
      'a) Données du compte : Nom, prénom, numéro de téléphone, email, mot de passe crypté.',
      'b) Données de la boutique : Nom de la boutique, produits, prix, stock, ventes, caisse, bénéfices.',
      'c) Données des employés : Nom, rôle, ventes effectuées.',
      "d) Données techniques : Type de téléphone, version de l'application, connexion.",
      'Nous ne collectons JAMAIS : tes codes bancaires, tes mots de passe Mobile Money, tes messages privés.',
    ],
  },
  {
    title: '3. Pourquoi nous collectons ces données ?',
    lines: [
      '- Pour faire fonctionner ton compte',
      '- Pour afficher ta caisse, tes ventes et ton stock en direct',
      '- Pour te permettre de voir quel employé a vendu quoi',
      "- Pour améliorer l'application et corriger les bugs",
      '- Pour te contacter en cas de problème',
    ],
  },
  {
    title: '4. Qui voit tes données ?',
    lines: [
      '- Toi seul, le patron, vois tes bénéfices et ta caisse complète.',
      '- Tes employés voient seulement ce que tu les autorises à voir.',
      '- Nous ne vendons JAMAIS tes données à des tiers.',
      "- Nous ne partageons tes données que si la loi nous l'oblige.",
    ],
  },
  {
    title: '5. Sécurité de tes données',
    lines: [
      'Tes données sont stockées de manière sécurisée sur nos serveurs. Ton mot de passe est crypté. Même si ton téléphone est volé, tes données restent dans ton compte, protégées par ton mot de passe.',
    ],
  },
  {
    title: '6. Conservation des données',
    lines: [
      'Tes données sont conservées tant que ton compte est actif. Si tu supprimes ton compte, tes données sont supprimées sous 30 jours, sauf obligation légale.',
    ],
  },
  {
    title: '7. Tes droits',
    lines: [
      'Tu as le droit de :',
      '- Voir tes données',
      '- Corriger tes données',
      '- Demander la suppression de ton compte',
      '- Demander l\'export de tes données',
      'Pour exercer tes droits, contacte-nous à : efatech2@gmail.com / (+228) 96100972',
    ],
  },
  {
    title: '8. Cookies et suivi',
    lines: [
      "L'application peut utiliser des outils d'analyse pour comprendre comment l'application est utilisée, pour l'améliorer. Aucune publicité ciblée sur tes données de ventes.",
    ],
  },
  {
    title: '9. Modification de la politique',
    lines: [
      "Nous pouvons modifier cette politique. La nouvelle version sera publiée dans l'application.",
    ],
  },
  {
    title: '10. Contact',
    lines: [
      'Questions sur la confidentialité : efatech2@gmail.com / (+228) 96100972',
      'Dernière mise à jour : 10/12/2026',
    ],
  },
];

interface LegalModalProps {
  type: LegalModalType;
  onClose: () => void;
}

export const LegalModal: React.FC<LegalModalProps> = ({ type, onClose }) => {
  if (!type) return null;

  const isConditions = type === 'conditions';

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm animate-in fade-in select-none"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg bg-white rounded-3xl shadow-2xl border-4 border-gray-200 max-h-[85vh] flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-10 h-10 rounded-2xl bg-blue-50 text-[#0984E3] flex items-center justify-center shrink-0">
              {isConditions ? <FileText className="w-5 h-5" /> : <Shield className="w-5 h-5" />}
            </div>
            <div className="min-w-0">
              <h3 className="text-base sm:text-lg font-black text-gray-900 leading-tight truncate">
                {isConditions ? "CONDITIONS D'UTILISATION" : 'POLITIQUE DE CONFIDENTIALITÉ'}
              </h3>
              <p className="text-xs font-bold text-gray-500">EFA-ACONTA</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="w-10 h-10 rounded-full bg-gray-100 hover:bg-gray-200 flex items-center justify-center text-gray-700 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4 text-sm text-gray-700 leading-relaxed select-text">
          {(isConditions ? CONDITIONS_UTILISATION_SECTIONS : POLITIQUE_CONFIDENTIALITE_SECTIONS).map((sec) => (
            <div key={sec.title} className="space-y-1.5">
              <h4 className="font-black text-gray-900 text-sm sm:text-base">{sec.title}</h4>
              <div className="space-y-1 font-medium text-gray-700">
                {sec.lines.map((line, idx) => (
                  <p key={idx}>{line}</p>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-gray-100 bg-gray-50/70 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="w-full py-3 px-6 rounded-2xl bg-[#6C5CE7] hover:bg-[#5b4bc4] active:scale-[0.98] text-white font-black text-sm shadow transition cursor-pointer"
          >
            Fermer
          </button>
        </div>
      </div>
    </div>
  );
};
