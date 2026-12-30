export interface GuideStep {
  id: string;
  number: number;
  title: string;
  text: string;
}

export const GUIDE_TITLE = "GUIDE D'UTILISATION - EFA ACONTA";

export const GUIDE_INTRODUCTION =
  "Une application simple. EFA Aconta a été conçue pour être la plus simple possible. Si vous savez utiliser WhatsApp, vous savez utiliser EFA Aconta. Il n'y a que 3 boutons fondamentaux à maîtriser : 1. Le Stock, 2. Vendre, 3. Mon Argent, la Caisse.";

export const GUIDE_STEPS: GuideStep[] = [
  {
    id: 'etape-1',
    number: 1,
    title: 'Étape 1 : Le Stock',
    text: "On commence par le stock, parce que s'il n'y a rien dans le stock, il n'y a rien dans le magasin. Cliquez sur Stock, puis Ajouter. Renseignez le nom du produit, la catégorie, le prix d'achat, le prix de vente, la quantité en stock, par exemple 10 ou 20, le seuil d'alerte bas, et la photo du produit. Vous pouvez prendre une photo ou importer depuis la galerie. Vous pouvez aussi utiliser la calculatrice des prix si vous ne connaissez pas votre prix de vente. La marge se calcule automatiquement. Le seuil d'alerte bas, c'est la quantité à laquelle l'application vous signale que le produit est en train de finir. Cliquez sur Enregistrer. Le produit apparaît dans le stock et aussi dans votre boutique. Répétez pour tous vos produits.",
  },
  {
    id: 'etape-2',
    number: 2,
    title: 'Étape 2 : Vendre, la boutique',
    text: "Tous vos produits enregistrés apparaissent ici avec photo, nom et prix de vente. La quantité s'affiche en haut, à côté de l'image. Pour vendre, cliquez sur le produit, il va dans le panier en bas. Pour une vente multiple, choisissez tous les produits du client. Ajustez la quantité avec plus ou moins. Si le client demande un rabais, cliquez dans la case du prix et ajustez. Cela ne change pas le prix dans l'application, seulement le prix sur cette vente-là. Tout se calcule automatiquement. Vente au comptant : le client paie en même temps, pas de dette. Cliquez sur Achat comptant, téléchargez le ticket PDF. Vente à crédit : le client paie une partie, il reste un reste. Cliquez sur le bouton rouge Vente à crédit, remplissez ce qu'il reste à payer, par exemple il a payé 10 000, il reste 3 000, vous mettez 3 000, et le nom du client. Cliquez sur le bouton rouge, c'est automatique. Vous pouvez aussi avoir le reçu en PDF.",
  },
  {
    id: 'etape-3',
    number: 3,
    title: 'Étape 3 : Mon Argent, la caisse',
    text: "Tout ce que vous vendez se synchronise automatiquement dans la caisse. En haut, vous voyez ce que vous avez vendu aujourd'hui, ce qui est dans la caisse, et le bénéfice fait aujourd'hui. Transactions : toutes vos transactions de la journée. Crédits : le nom et le numéro de la personne et ce qui reste à payer. Si le client vient payer tout le reste, cliquez sur le bouton rouge Rembourser et ça disparaît. S'il paie une partie, ajustez ce qu'il a payé, le reste reste là-bas et se synchronise automatiquement avec la caisse. Dépenses, achat de marchandises et apport patron : mettez ici tout ce que vous piochez dans la caisse, loyer, employés, électricité, etc. Cela vous montre tout ce que vous avez dépensé, les achats de marchandises effectués, ce qui vous reste réellement, et l'apport du patron à la caisse.",
  },
  {
    id: 'etape-4',
    number: 4,
    title: 'Étape 4 : Autres fonctionnalités',
    text: "Boutique Multiple, Populaire Avancé (2 boutiques) ou Pro Premium (4 boutiques) : créez plusieurs boutiques sur la même boutique principale et contrôlez-les avec votre appareil. Historique et inventaire : tout ce que vous avez vendu et fait. Ajouter un Vendeur : mettez son nom, son numéro et son code PIN. Son interface est différente, il ne voit que Vendre et l'Historique de ses propres ventes. Il ne voit pas votre caisse, vos gains, ni votre stock.",
  },
  {
    id: 'etape-5',
    number: 5,
    title: "Étape 5 : Connexion de l'employé",
    text: "Sur la page de verrouillage où le code PIN apparaît, descendez en bas et cliquez sur Changer d'utilisateur. Le patron clique sur Patron et met son code secret. L'employé clique sur son nom et met son code PIN.",
  },
  {
    id: 'etape-6',
    number: 6,
    title: 'Étape 6 : Parrainage',
    text: "Envoyez votre lien à un ami commerçant pour qu'il sécurise aussi son commerce. S'il s'inscrit avec votre lien et prend un abonnement d'un an, 16 500, 33 000 ou 73 000, vous gagnez 2 mois gratuits. Exemple : 365 jours plus 60 jours égale 425 jours. Parrainage illimité, parrainez 6 personnes et gagnez jusqu'à 1 an gratuit.",
  },
];

export function buildGuideSpeechQueue(): Array<{ id: string; text: string }> {
  return [
    { id: 'intro', text: GUIDE_INTRODUCTION },
    ...GUIDE_STEPS.map((step) => ({
      id: step.id,
      text: `${step.title}. ${step.text}`,
    })),
  ];
}
