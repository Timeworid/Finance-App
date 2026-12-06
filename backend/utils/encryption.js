/**
 * ANCIEN format de chiffrement (v1) — conservé UNIQUEMENT pour la migration.
 *
 * v1 : "iv:données:tag" en hexadécimal, AES-256-GCM avec la clé globale
 * ENCRYPTION_KEY, sans clé par utilisateur ni données associées (AAD).
 * Le format actuel (v2) est implémenté dans crypto/fieldCipher.js.
 */
const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 16;
const AUTH_TAG_LENGTH = 16;

// "iv:données:tag" : iv 32 hex, données hex paires, tag 32 hex
const V1_PATTERN = /^[0-9a-f]{32}:(?:[0-9a-f]{2})*:[0-9a-f]{32}$/;

/** Indique si une valeur est au format v1. */
function isEncrypted(value) {
  return typeof value === 'string' && V1_PATTERN.test(value);
}

/**
 * Déchiffre une valeur v1 avec une clé donnée.
 * @param {string} ciphertext
 * @param {Buffer} key - 32 octets
 * @returns {string}
 * @throws {Error} si le format est invalide ou l'authentification échoue
 */
function decryptWithKey(ciphertext, key) {
  if (!isEncrypted(ciphertext)) throw new Error('Format v1 invalide');
  const [ivHex, dataHex, tagHex] = ciphertext.split(':');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivHex, 'hex'), { authTagLength: AUTH_TAG_LENGTH });
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}

/**
 * Chiffre au format v1 — réservé aux TESTS de migration (fabrication de données historiques).
 * @param {string} text
 * @param {Buffer} key
 */
function encryptV1ForTests(text, key) {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv, { authTagLength: AUTH_TAG_LENGTH });
  const data = Buffer.concat([cipher.update(String(text), 'utf8'), cipher.final()]);
  return `${iv.toString('hex')}:${data.toString('hex')}:${cipher.getAuthTag().toString('hex')}`;
}

module.exports = { isEncrypted, decryptWithKey, encryptV1ForTests };
