/**
 * Chiffrement des champs sensibles (format v2).
 *
 * Format stocké : "v2:" + base64url(nonce 12 o | chiffré | tag 16 o), AES-256-GCM
 * avec la clé de l'utilisateur (DEK).
 *
 * Données associées (AAD) : "financepilot|v2|<collection>|<champ>|<utilisateur>|<document>".
 * La valeur est authentifiée AVEC son contexte : recopier un chiffré vers un autre
 * champ, un autre document ou un autre utilisateur le rend indéchiffrable
 * (détection d'altération par toute personne ayant un accès en écriture à la base).
 */
const { seal, open, allKeks } = require('./keys');
const legacy = require('../utils/encryption');

const PREFIX = 'v2:';
// Préfixe + au moins nonce (12 o) + tag (16 o) = 28 octets → 38 caractères base64url
const V2_PATTERN = /^v2:[A-Za-z0-9_-]{38,}$/;

/** Indique si une valeur est au format chiffré v2. */
const isV2 = (value) => typeof value === 'string' && V2_PATTERN.test(value);

/** Construit le contexte AAD d'un champ. */
function fieldAad(collection, field, ownerId, docId) {
  return `financepilot|v2|${collection}|${field}|${String(ownerId)}|${String(docId)}`;
}

/**
 * Sérialise une valeur selon son type avant chiffrement.
 * @param {*} value
 * @param {'string'|'number'|'json'} type
 */
function serialize(value, type) {
  if (type === 'number') {
    const n = typeof value === 'number' ? value : parseFloat(value);
    if (!Number.isFinite(n)) throw new Error('Valeur numérique invalide');
    return String(n);
  }
  if (type === 'json') return JSON.stringify(value);
  return String(value);
}

/** Désérialise une valeur déchiffrée selon son type. */
function deserialize(text, type) {
  if (type === 'number') {
    const n = parseFloat(text);
    return Number.isFinite(n) ? n : null;
  }
  if (type === 'json') return JSON.parse(text);
  return text;
}

/**
 * Chiffre une valeur de champ.
 * @param {Buffer} dek - clé de l'utilisateur
 * @param {*} value
 * @param {'string'|'number'|'json'} type
 * @param {string} aad - contexte (fieldAad)
 * @returns {string} "v2:…"
 */
function encryptField(dek, value, type, aad) {
  return PREFIX + seal(dek, Buffer.from(serialize(value, type), 'utf8'), aad);
}

/**
 * Déchiffre une valeur v2. Lève une erreur si elle est absente du format v2,
 * altérée, ou chiffrée pour un autre contexte.
 */
function decryptField(dek, stored, type, aad) {
  if (!isV2(stored)) throw new Error('Valeur non chiffrée (format v2 attendu)');
  return deserialize(open(dek, stored.slice(PREFIX.length), aad).toString('utf8'), type);
}

/**
 * Décode une valeur HISTORIQUE (migration uniquement) : texte en clair, nombre,
 * tableau, ou ancien format v1 chiffré avec la clé globale.
 * @returns {*} valeur en clair, prête à être rechiffrée en v2
 */
function decodeLegacy(stored, type) {
  if (stored === null || stored === undefined) return stored;
  if (type === 'json') {
    if (Array.isArray(stored) || typeof stored === 'object') return stored;
  }
  if (typeof stored === 'string' && legacy.isEncrypted(stored)) {
    // v1 : essai avec la clé active puis les anciennes (rotation)
    for (const kek of allKeks()) {
      try {
        return deserialize(legacy.decryptWithKey(stored, kek), type);
      } catch { /* clé suivante */ }
    }
    throw new Error('Valeur v1 indéchiffrable avec les clés configurées');
  }
  if (type === 'number') return deserialize(String(stored), 'number');
  if (type === 'json') {
    try { return JSON.parse(stored); } catch { return String(stored).split(',').map(s => s.trim()).filter(Boolean); }
  }
  return String(stored);
}

module.exports = { isV2, fieldAad, encryptField, decryptField, decodeLegacy, serialize, deserialize };
