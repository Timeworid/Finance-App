/**
 * Carte UNIQUE des champs chiffrés, par collection MongoDB.
 * Utilisée par les modèles (plugin) ET par la migration : impossible d'oublier
 * un champ d'un côté et pas de l'autre.
 *
 * owner : champ contenant l'identifiant du propriétaire (dont la DEK chiffre le document).
 * Types : 'string' | 'number' | 'json'.
 *
 * Restent en clair (nécessaires aux requêtes, peu sensibles) : identifiants, dates,
 * types/énumérations (revenu/dépense, fréquence, catégorie de bien…), couleurs.
 */
module.exports = {
  users: {
    owner: '_id',
    fields: { email: 'string', firstName: 'string', lastName: 'string' },
  },
  transactions: {
    owner: 'userId',
    fields: { label: 'string', amount: 'number' },
  },
  categories: {
    owner: 'userId',
    fields: { name: 'string', budget: 'number', keywords: 'json' },
  },
  envelopes: {
    owner: 'userId',
    fields: { name: 'string', balance: 'number', monthly: 'number', expectedReturn: 'number' },
  },
  assets: {
    owner: 'userId',
    fields: { name: 'string', description: 'string', purchasePrice: 'number', currentValue: 'number' },
  },
  recurringitems: {
    owner: 'userId',
    fields: { name: 'string', notes: 'string', amount: 'number' },
  },
  stockpositions: {
    owner: 'userId',
    fields: {
      symbol: 'string', name: 'string', account: 'string', sector: 'string', region: 'string', notes: 'string',
      quantity: 'number', averageBuyPrice: 'number', currentPrice: 'number', dividendYield: 'number',
    },
  },
  settings: {
    owner: 'userId',
    fields: { startBalance: 'number', monthlyCapacity: 'number' },
  },
};
