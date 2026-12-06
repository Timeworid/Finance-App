const mongoose = require('mongoose');
const encryptedFields = require('../crypto/plugin');

/**
 * Position boursière (actions, ETF, crypto).
 * Champs chiffrés (v2) : symbol, name, account, sector, region, notes, quantity,
 * averageBuyPrice, currentPrice, dividendYield. Le symbole est normalisé en
 * majuscules par la validation (Joi) AVANT chiffrement.
 */
const stockPositionSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  symbol: { type: String, required: [true, 'Le symbole ticker est requis'] },        // chiffré
  name: { type: String, required: [true, 'Le nom est requis'] },                     // chiffré
  type: { type: String, required: true, enum: ['ETF', 'ACTION', 'CRYPTO'] },
  quantity: { type: String, required: [true, 'La quantité est requise'] },           // chiffré (nombre)
  averageBuyPrice: { type: String, required: [true, 'Le prix moyen achat est requis'] }, // chiffré (nombre)
  currentPrice: { type: String, default: '0' },                                      // chiffré (nombre)
  currency: { type: String, default: 'EUR', enum: ['EUR', 'USD', 'GBP'] },
  account: { type: String, default: '' },        // chiffré
  sector: { type: String, default: '' },         // chiffré
  region: { type: String, default: '' },         // chiffré
  purchaseDate: { type: Date, default: Date.now },
  dividendYield: { type: String, default: '0' }, // chiffré (nombre)
  notes: { type: String, default: '' },          // chiffré
}, {
  timestamps: true,
});

stockPositionSchema.index({ userId: 1, type: 1 });

stockPositionSchema.plugin(encryptedFields, { collection: 'stockpositions' });

/** Valeur actuelle de la position. */
stockPositionSchema.methods.getTotalValue = function() {
  return (this.decrypted('quantity') ?? 0) * (this.decrypted('currentPrice') ?? 0);
};

/** Coût d'acquisition de la position. */
stockPositionSchema.methods.getTotalCost = function() {
  return (this.decrypted('quantity') ?? 0) * (this.decrypted('averageBuyPrice') ?? 0);
};

stockPositionSchema.set('toJSON', {
  versionKey: false,
  transform(doc, ret) {
    doc.decryptInto(ret);
    ret.id = ret._id.toString();
    delete ret._id;
    return ret;
  },
});

module.exports = mongoose.model('StockPosition', stockPositionSchema);
