const mongoose = require('mongoose');
const encryptedFields = require('../crypto/plugin');

/**
 * Catégorie de transactions. Champs chiffrés (v2) : name, budget, keywords.
 * L'unicité du nom par utilisateur est vérifiée dans les routes (sur noms déchiffrés).
 */
const categorySchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  name: { type: String, required: [true, 'Le nom est requis'] }, // chiffré
  type: {
    type: String,
    required: [true, 'Le type est requis'],
    enum: {
      values: ['depense', 'revenu'],
      message: 'Le type doit être "depense" ou "revenu"',
    },
  },
  color: {
    type: String,
    match: [/^#[0-9A-F]{6}$/i, 'Format de couleur invalide (utilisez #RRGGBB)'],
    default: '#60a5fa',
  },
  budget: { type: String, default: '0' },                         // chiffré (nombre)
  keywords: { type: mongoose.Schema.Types.Mixed, default: () => [] }, // chiffré (JSON)
}, {
  timestamps: true,
});

categorySchema.index({ userId: 1, type: 1 });

// Normalisation des mots-clés AVANT chiffrement (hook déclaré avant le plugin)
categorySchema.pre('save', function normalizeKeywords() {
  if ((this.isNew || this.isModified('keywords')) && Array.isArray(this.keywords)) {
    this.keywords = [...new Set(this.keywords.map(k => String(k).trim().toLowerCase()).filter(Boolean))];
  }
});

categorySchema.plugin(encryptedFields, { collection: 'categories' });

categorySchema.set('toJSON', {
  versionKey: false,
  transform(doc, ret) {
    doc.decryptInto(ret);
    ret.id = ret._id.toString();
    delete ret._id;
    return ret;
  },
});

module.exports = mongoose.model('Category', categorySchema);
