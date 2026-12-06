const mongoose = require('mongoose');
const encryptedFields = require('../crypto/plugin');

/**
 * Transaction bancaire. Champs chiffrés (v2) : label, amount (voir crypto/fieldMap.js).
 */
const transactionSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  date: {
    type: Date,
    required: [true, 'La date est requise'],
    index: true,
  },
  label: { type: String, required: [true, 'Le libellé est requis'] },   // chiffré
  amount: { type: String, required: [true, 'Le montant est requis'] },  // chiffré (nombre)
  category: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Category',
    default: null,
  },
}, {
  timestamps: true,
});

// Index composés pour les requêtes par utilisateur
transactionSchema.index({ userId: 1, date: -1 });
transactionSchema.index({ userId: 1, category: 1 });

transactionSchema.plugin(encryptedFields, { collection: 'transactions' });

/** Montant déchiffré (nombre) pour les calculs côté serveur. */
transactionSchema.methods.getAmount = function() {
  return this.decrypted('amount') ?? 0;
};

/** Libellé déchiffré pour la recherche côté serveur. */
transactionSchema.methods.getLabel = function() {
  return this.decrypted('label') || '';
};

transactionSchema.set('toJSON', {
  virtuals: false,
  versionKey: false,
  transform(doc, ret) {
    doc.decryptInto(ret);
    ret.id = ret._id.toString();
    delete ret._id;
    if (ret.date) ret.date = new Date(ret.date).toISOString().slice(0, 10); // YYYY-MM-DD
    return ret;
  },
});

module.exports = mongoose.model('Transaction', transactionSchema);
