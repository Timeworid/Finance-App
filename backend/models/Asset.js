const mongoose = require('mongoose');
const encryptedFields = require('../crypto/plugin');

/**
 * Bien physique (voiture, immobilier, électronique…).
 * Champs chiffrés (v2) : name, description, purchasePrice, currentValue.
 */
const assetSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  name: { type: String, required: [true, 'Le nom du bien est requis'] }, // chiffré
  category: {
    type: String,
    required: [true, 'La catégorie est requise'],
    enum: ['vehicule', 'immobilier', 'electronique', 'mobilier', 'bijoux', 'collection', 'autre'],
  },
  purchaseDate: { type: Date, default: null },
  purchasePrice: { type: String, default: '0' },                                       // chiffré (nombre)
  currentValue: { type: String, required: [true, 'La valeur actuelle est requise'] },  // chiffré (nombre)
  description: { type: String, default: '' },                                          // chiffré
}, {
  timestamps: true,
});

assetSchema.index({ userId: 1, category: 1 });

assetSchema.plugin(encryptedFields, { collection: 'assets' });

assetSchema.set('toJSON', {
  versionKey: false,
  transform(doc, ret) {
    doc.decryptInto(ret);
    ret.id = ret._id.toString();
    delete ret._id;
    return ret;
  },
});

module.exports = mongoose.model('Asset', assetSchema);
