const mongoose = require('mongoose');
const encryptedFields = require('../crypto/plugin');

/**
 * Réglages de l'utilisateur. Champs chiffrés (v2) : startBalance, monthlyCapacity.
 */
const settingsSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  startBalance: { type: String, default: '0' },       // chiffré (nombre)
  monthlyCapacity: { type: String, default: '1000' }, // chiffré (nombre)
}, {
  timestamps: true,
});

settingsSchema.index({ userId: 1 }, { unique: true });

settingsSchema.plugin(encryptedFields, { collection: 'settings' });

settingsSchema.set('toJSON', {
  versionKey: false,
  transform(doc, ret) {
    doc.decryptInto(ret);
    ret.id = ret._id.toString();
    delete ret._id;
    return ret;
  },
});

module.exports = mongoose.model('Settings', settingsSchema);
