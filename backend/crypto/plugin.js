/**
 * Plugin Mongoose de chiffrement des champs sensibles (format v2).
 *
 * - pre('save') : chiffre chaque champ sensible nouveau ou modifié, avec la DEK du
 *   propriétaire et le contexte (collection, champ, propriétaire, document).
 * - doc.decrypted(champ) : valeur déchiffrée et typée (calculs côté serveur).
 * - doc.decryptInto(ret) : déchiffre les champs d'un objet de sérialisation (toJSON).
 * - Model.encryptForInsert(objet) : chiffre un objet brut destiné à insertMany
 *   (insertMany ne déclenche pas pre('save')).
 *
 * Lecture STRICTE : une valeur absente du format v2, altérée, déplacée depuis un
 * autre contexte ou chiffrée pour un autre utilisateur n'est JAMAIS renvoyée :
 * elle est remplacée par null et une alerte d'intégrité est journalisée.
 */
const mongoose = require('mongoose');
const logger = require('../config/logger');
const FIELD_MAP = require('./fieldMap');
const { fieldAad, encryptField, decryptField } = require('./fieldCipher');
const { getUserKey, getUserKeySync } = require('./userKeys');

/** Valeur neutre renvoyée pour un champ vide ou illisible. */
const emptyValue = (type) => (type === 'json' ? [] : null);

/**
 * @param {mongoose.Schema} schema
 * @param {{collection: string}} options - nom de la collection dans FIELD_MAP
 */
function encryptedFieldsPlugin(schema, { collection }) {
  const spec = FIELD_MAP[collection];
  if (!spec) throw new Error(`Collection inconnue dans fieldMap : ${collection}`);
  const { owner, fields } = spec;
  const entries = Object.entries(fields);

  const ownerOf = (doc) => (owner === '_id' ? doc._id : doc.get(owner));

  /** Déchiffre une valeur stockée ; null (et alerte) si illisible. */
  function decode(dek, stored, field, type, ownerId, docId) {
    if (stored === null || stored === undefined) return emptyValue(type);
    try {
      return decryptField(dek, stored, type, fieldAad(collection, field, ownerId, docId));
    } catch (error) {
      logger.error('Intégrité : valeur chiffrée illisible ou altérée', {
        collection, field, docId: String(docId), reason: error.message,
      });
      return emptyValue(type);
    }
  }

  // Chiffrement à l'écriture (les champs non modifiés restent tels quels)
  schema.pre('save', async function encryptSensitiveFields() {
    const toEncrypt = entries.filter(([field]) => {
      const value = this.get(field);
      return value !== null && value !== undefined && (this.isNew || this.isModified(field));
    });
    if (toEncrypt.length === 0) return;

    const ownerId = ownerOf(this);
    const dek = await getUserKey(ownerId);
    for (const [field, type] of toEncrypt) {
      const aad = fieldAad(collection, field, ownerId, this._id);
      this.set(field, encryptField(dek, this.get(field), type, aad));
    }
  });

  /**
   * Valeur déchiffrée et typée d'un champ.
   * @param {string} field
   */
  schema.methods.decrypted = function decrypted(field) {
    const type = fields[field];
    if (!type) throw new Error(`Champ non chiffré : ${field}`);
    const ownerId = ownerOf(this);
    const dek = getUserKeySync(ownerId);
    if (!dek) throw new Error('Clé utilisateur non chargée');
    return decode(dek, this.get(field), field, type, ownerId, this._id);
  };

  /** Déchiffre les champs sensibles présents dans un objet de sérialisation. */
  schema.methods.decryptInto = function decryptInto(ret) {
    const ownerId = ownerOf(this);
    const dek = getUserKeySync(ownerId);
    for (const [field, type] of entries) {
      if (!(field in ret)) continue; // champ exclu par une projection
      ret[field] = dek ? decode(dek, ret[field], field, type, ownerId, this._id) : emptyValue(type);
    }
    if (!dek) logger.error('Intégrité : clé utilisateur non chargée lors de la sérialisation', { collection });
    return ret;
  };

  /**
   * Chiffre un objet brut pour insertMany (génère son _id, nécessaire au contexte AAD).
   * @param {object} plain
   * @returns {Promise<object>}
   */
  schema.statics.encryptForInsert = async function encryptForInsert(plain) {
    const doc = { _id: plain._id || new mongoose.Types.ObjectId(), ...plain };
    const ownerId = owner === '_id' ? doc._id : doc[owner];
    const dek = await getUserKey(ownerId);
    for (const [field, type] of entries) {
      if (doc[field] === null || doc[field] === undefined) continue;
      doc[field] = encryptField(dek, doc[field], type, fieldAad(collection, field, ownerId, doc._id));
    }
    return doc;
  };
}

module.exports = encryptedFieldsPlugin;
