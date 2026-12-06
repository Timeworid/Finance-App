/**
 * Clés maîtresses (KEK) et dérivations.
 *
 * Hiérarchie :
 *   ENCRYPTION_KEY (KEK, 256 bits)
 *     ├─ HKDF-SHA256 « dek-wrap »    → clé d'enveloppement des clés utilisateurs (DEK)
 *     └─ HKDF-SHA256 « blind-index » → clé HMAC de l'index aveugle des e-mails
 *   DEK (256 bits aléatoires, une par utilisateur, stockée enveloppée)
 *     └─ AES-256-GCM des champs sensibles de l'utilisateur (voir fieldCipher.js)
 *
 * Rotation : ENCRYPTION_KEY = nouvelle clé, ENCRYPTION_KEY_PREVIOUS = ancienne(s)
 * (séparées par des virgules). Au démarrage, les DEK sont ré-enveloppées avec la
 * nouvelle clé (migrations/rotateKeys.js) ; ensuite l'ancienne peut être retirée.
 *
 * Tous les algorithmes sont symétriques (AES-256, HMAC/HKDF-SHA256) : leur sécurité
 * reste d'au moins 128 bits face à un ordinateur quantique (algorithme de Grover).
 */
const crypto = require('crypto');

const KEY_BYTES = 32;
const IV_BYTES = 12;   // nonce GCM recommandé (96 bits)
const TAG_BYTES = 16;  // tag d'authentification GCM (128 bits)
const HKDF_SALT = Buffer.from('financepilot/kek/v2');

/** Vérifie et décode une clé hexadécimale de 256 bits. */
function parseKeyHex(hex, name) {
  if (typeof hex !== 'string' || !/^[0-9a-fA-F]{64}$/.test(hex.trim())) {
    throw new Error(`${name} invalide : 32 octets attendus en hexadécimal (64 caractères)`);
  }
  return Buffer.from(hex.trim(), 'hex');
}

/** Dérive une sous-clé de 256 bits (HKDF-SHA256) : séparation des usages. */
function derive(kek, info) {
  return Buffer.from(crypto.hkdfSync('sha256', kek, HKDF_SALT, Buffer.from(info), KEY_BYTES));
}

/**
 * Identifiant public d'une KEK (16 caractères hex) : permet de savoir avec quelle
 * clé une DEK a été enveloppée, sans rien révéler de la clé elle-même.
 */
function keyId(kek) {
  return crypto.createHmac('sha256', kek).update('financepilot/kek-id/v2').digest('hex').slice(0, 16);
}

/** Matériel dérivé d'une KEK (calculé une fois, mis en cache). */
function buildEntry(kek) {
  return {
    kid: keyId(kek),
    kek,
    wrapKey: derive(kek, 'financepilot/dek-wrap/v2'),
    indexKey: derive(kek, 'financepilot/blind-index/v2'),
  };
}

let cache = null; // { signature, current, byKid: Map }

/**
 * Trousseau courant : clé active + anciennes clés (rotation).
 * Recalculé si les variables d'environnement changent (tests).
 */
function keyring() {
  const signature = `${process.env.ENCRYPTION_KEY}|${process.env.ENCRYPTION_KEY_PREVIOUS || ''}`;
  if (cache && cache.signature === signature) return cache;

  const current = buildEntry(parseKeyHex(process.env.ENCRYPTION_KEY, 'ENCRYPTION_KEY'));
  const byKid = new Map([[current.kid, current]]);
  for (const hex of (process.env.ENCRYPTION_KEY_PREVIOUS || '').split(',').map(s => s.trim()).filter(Boolean)) {
    const entry = buildEntry(parseKeyHex(hex, 'ENCRYPTION_KEY_PREVIOUS'));
    if (!byKid.has(entry.kid)) byKid.set(entry.kid, entry);
  }
  cache = { signature, current, byKid };
  return cache;
}

/** Vérifie la configuration des clés au démarrage (fail-fast). */
function assertKeys() {
  keyring();
}

/** Identifiant de la clé maîtresse active. */
const currentKid = () => keyring().current.kid;

/** Toutes les KEK connues (active en premier) — utilisé pour lire l'ancien format v1. */
const allKeks = () => [...keyring().byKid.values()].map(e => e.kek);

/** Chiffrement AES-256-GCM générique → base64url(iv | chiffré | tag). */
function seal(key, plaintext, aad) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, body, cipher.getAuthTag()]).toString('base64url');
}

/**
 * Déchiffrement AES-256-GCM générique. Lève une erreur si le tag ne correspond pas
 * (donnée altérée, mauvaise clé ou mauvais contexte AAD).
 * @returns {Buffer}
 */
function open(key, sealed, aad) {
  const raw = Buffer.from(sealed, 'base64url');
  if (raw.length < IV_BYTES + TAG_BYTES) throw new Error('Données chiffrées tronquées');
  const iv = raw.subarray(0, IV_BYTES);
  const tag = raw.subarray(raw.length - TAG_BYTES);
  const body = raw.subarray(IV_BYTES, raw.length - TAG_BYTES);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(body), decipher.final()]);
}

/** Contexte d'enveloppement : une DEK ne peut être ré-attribuée à un autre utilisateur. */
const wrapAad = (userId) => `financepilot|dek|v2|${String(userId)}`;

/** Génère une nouvelle DEK aléatoire de 256 bits. */
const generateDataKey = () => crypto.randomBytes(KEY_BYTES);

/**
 * Enveloppe une DEK avec la clé maîtresse active.
 * @returns {{kid: string, wrapped: string}}
 */
function wrapDataKey(dek, userId) {
  const { current } = keyring();
  return { kid: current.kid, wrapped: seal(current.wrapKey, dek, wrapAad(userId)) };
}

/**
 * Désenveloppe une DEK (clé active ou ancienne clé de rotation).
 * @param {{kid: string, wrapped: string}} dataKey
 * @returns {Buffer}
 */
function unwrapDataKey(dataKey, userId) {
  const entry = dataKey && keyring().byKid.get(dataKey.kid);
  if (!entry) {
    throw new Error('Clé maîtresse inconnue pour cette clé utilisateur (ENCRYPTION_KEY / ENCRYPTION_KEY_PREVIOUS)');
  }
  const dek = open(entry.wrapKey, dataKey.wrapped, wrapAad(userId));
  if (dek.length !== KEY_BYTES) throw new Error('Clé utilisateur invalide');
  return dek;
}

/** Normalisation d'un e-mail avant indexation (casse, espaces, Unicode). */
const normalizeEmail = (email) => String(email).normalize('NFC').trim().toLowerCase();

/**
 * Index aveugle d'un e-mail : HMAC-SHA256 déterministe, permet la recherche
 * exacte (connexion, unicité) sans stocker l'e-mail en clair.
 * @param {string} email
 * @param {string} [kid] - clé à utiliser (défaut : clé active)
 */
function blindIndex(email, kid) {
  const entry = kid ? keyring().byKid.get(kid) : keyring().current;
  if (!entry) throw new Error('Clé maîtresse inconnue pour l\'index aveugle');
  return crypto.createHmac('sha256', entry.indexKey).update(normalizeEmail(email)).digest('hex');
}

module.exports = {
  IV_BYTES,
  TAG_BYTES,
  assertKeys,
  currentKid,
  allKeks,
  seal,
  open,
  generateDataKey,
  wrapDataKey,
  unwrapDataKey,
  blindIndex,
  normalizeEmail,
};
