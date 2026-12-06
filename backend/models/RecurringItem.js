const mongoose = require('mongoose');
const encryptedFields = require('../crypto/plugin');

/**
 * Revenu ou charge récurrent (abonnements, salaire, loyer…).
 * Champs chiffrés (v2) : name, notes, amount.
 */
const recurringItemSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  name: { type: String, required: [true, 'Le nom est requis'] },     // chiffré
  type: {
    type: String,
    required: [true, 'Le type est requis'],
    enum: ['revenue', 'charge'],
  },
  amount: { type: String, required: [true, 'Le montant est requis'] }, // chiffré (nombre)
  frequency: {
    type: String,
    required: [true, 'La fréquence est requise'],
    enum: ['monthly', 'quarterly', 'yearly', 'weekly'],
  },
  category: {
    type: String,
    enum: [
      'salaire', 'prime', 'allocation', 'pension', 'investissement', 'autre_revenu',
      'logement', 'energie', 'internet', 'telephone', 'assurance', 'transport',
      'abonnements', 'autre_charge',
    ],
    required: true,
  },
  startDate: { type: Date, default: Date.now },
  endDate: { type: Date, default: null },
  isActive: { type: Boolean, default: true },
  dayOfMonth: { type: Number, min: 1, max: 31, default: 1 },
  notes: { type: String, default: '' }, // chiffré
}, {
  timestamps: true,
});

recurringItemSchema.index({ userId: 1, type: 1 });
recurringItemSchema.index({ userId: 1, isActive: 1 });

recurringItemSchema.plugin(encryptedFields, { collection: 'recurringitems' });

// Nombre d'occurrences par an selon la fréquence
const PER_YEAR = { weekly: 52, monthly: 12, quarterly: 4, yearly: 1 };

/** Montant annualisé (déchiffré). */
recurringItemSchema.methods.getAnnualAmount = function() {
  return (this.decrypted('amount') ?? 0) * (PER_YEAR[this.frequency] || 0);
};

/** Montant mensualisé (déchiffré). */
recurringItemSchema.methods.getMonthlyAmount = function() {
  return this.getAnnualAmount() / 12;
};

recurringItemSchema.set('toJSON', {
  versionKey: false,
  transform(doc, ret) {
    doc.decryptInto(ret);
    ret.id = ret._id.toString();
    delete ret._id;
    if (ret.startDate) ret.startDate = new Date(ret.startDate).toISOString().slice(0, 10);
    if (ret.endDate) ret.endDate = new Date(ret.endDate).toISOString().slice(0, 10);
    return ret;
  },
});

module.exports = mongoose.model('RecurringItem', recurringItemSchema);
