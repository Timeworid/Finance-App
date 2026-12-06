const mongoose = require('mongoose');
const encryptedFields = require('../crypto/plugin');

/**
 * Enveloppe d'épargne / d'investissement.
 * Champs chiffrés (v2) : name, balance, monthly, expectedReturn.
 */
const envelopeSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  name: { type: String, required: [true, 'Le nom est requis'] },     // chiffré
  type: { type: String, required: [true, 'Le type est requis'], trim: true },
  balance: { type: String, required: [true, 'Le solde est requis'] }, // chiffré (nombre)
  expectedReturn: { type: String, default: '0' },                     // chiffré (nombre)
  monthly: { type: String, default: '0' },                            // chiffré (nombre)
  color: {
    type: String,
    match: [/^#[0-9A-F]{6}$/i, 'Format de couleur invalide'],
    default: '#2dd4bf',
  },
}, {
  timestamps: true,
});

envelopeSchema.plugin(encryptedFields, { collection: 'envelopes' });

envelopeSchema.set('toJSON', {
  versionKey: false,
  transform(doc, ret) {
    doc.decryptInto(ret);
    ret.id = ret._id.toString();
    delete ret._id;
    return ret;
  },
});

module.exports = mongoose.model('Envelope', envelopeSchema);
