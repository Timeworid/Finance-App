/**
 * Migration « encryption-v2 » : passage au chiffrement par utilisateur, lié au contexte.
 *
 * Pour chaque utilisateur :
 *   1. création de sa clé de données (DEK), enveloppée par la clé maîtresse ;
 *   2. e-mail : index aveugle (HMAC) + chiffrement ; prénom/nom chiffrés.
 * Pour chaque collection de données (crypto/fieldMap.js) :
 *   3. chaque champ sensible au format historique (texte en clair, nombre, tableau,
 *      ou v1 chiffré avec la clé globale) est rechiffré en v2 avec la DEK du
 *      propriétaire et le contexte (collection, champ, propriétaire, document).
 * Enfin :
 *   4. suppression de l'ancien index unique sur l'e-mail en clair (email_1).
 *
 * Idempotente : les valeurs déjà en v2 sont ignorées ; reprise possible après un échec.
 * Opère directement sur les collections (pas de hooks Mongoose) par lots de 500.
 */
const logger = require('../config/logger');
const FIELD_MAP = require('../crypto/fieldMap');
const { generateDataKey, wrapDataKey, unwrapDataKey, blindIndex } = require('../crypto/keys');
const { isV2, fieldAad, encryptField, decodeLegacy } = require('../crypto/fieldCipher');

const BATCH_SIZE = 500;

/** Obtient (ou crée) la DEK de chaque utilisateur, et migre les champs de la collection users. */
async function migrateUsers(db) {
  const users = db.collection('users');
  const { fields } = FIELD_MAP.users;
  const keys = new Map(); // userId → DEK
  let migrated = 0;

  for await (const user of users.find({})) {
    const id = String(user._id);
    const $set = {};

    let dek;
    if (user.dataKey && user.dataKey.wrapped) {
      dek = unwrapDataKey(user.dataKey, id);
    } else {
      dek = generateDataKey();
      $set.dataKey = wrapDataKey(dek, id);
    }
    keys.set(id, dek);

    // E-mail historique en clair : index aveugle calculé AVANT chiffrement
    if (user.email && !isV2(user.email)) $set.emailIndex = blindIndex(user.email);

    for (const [field, type] of Object.entries(fields)) {
      const value = user[field];
      if (value === null || value === undefined || isV2(value)) continue;
      const plain = field === 'email' ? String(value).trim().toLowerCase() : decodeLegacy(value, type);
      $set[field] = encryptField(dek, plain, type, fieldAad('users', field, id, id));
    }

    if (Object.keys($set).length > 0) {
      await users.updateOne({ _id: user._id }, { $set });
      migrated++;
    }
  }
  return { keys, migrated };
}

/** Rechiffre en v2 les champs sensibles d'une collection de données. */
async function migrateCollection(db, name, keys) {
  const { owner, fields } = FIELD_MAP[name];
  const collection = db.collection(name);
  const entries = Object.entries(fields);
  let ops = [];
  let migrated = 0;
  let orphans = 0;

  // Seuls les documents ayant au moins un champ sensible hors v2 sont lus (filtre côté base)
  const notV2 = entries.map(([f]) => ({ [f]: { $exists: true, $ne: null, $not: /^v2:/ } }));
  const projection = Object.fromEntries([[owner, 1], ...entries.map(([f]) => [f, 1])]);

  for await (const doc of collection.find({ $or: notV2 }, { projection })) {
    const ownerId = String(doc[owner]);
    const dek = keys.get(ownerId);
    if (!dek) { orphans++; continue; } // document sans utilisateur existant

    const $set = {};
    for (const [field, type] of entries) {
      const value = doc[field];
      if (value === null || value === undefined || isV2(value)) continue;
      $set[field] = encryptField(dek, decodeLegacy(value, type), type, fieldAad(name, field, ownerId, doc._id));
    }
    if (Object.keys($set).length === 0) continue;

    ops.push({ updateOne: { filter: { _id: doc._id }, update: { $set } } });
    migrated++;
    if (ops.length >= BATCH_SIZE) {
      await collection.bulkWrite(ops, { ordered: false });
      ops = [];
    }
  }
  if (ops.length > 0) await collection.bulkWrite(ops, { ordered: false });
  if (orphans > 0) logger.warn(`Migration encryption-v2 : ${orphans} document(s) orphelin(s) ignoré(s) dans ${name}`);
  return migrated;
}

/** Supprime l'ancien index unique sur l'e-mail en clair (inutile et trompeur sur du chiffré). */
async function dropLegacyEmailIndex(db) {
  try {
    const indexes = await db.collection('users').indexes();
    if (indexes.some(i => i.name === 'email_1')) await db.collection('users').dropIndex('email_1');
  } catch (error) {
    if (error.codeName !== 'NamespaceNotFound') throw error;
  }
}

/**
 * @param {import('mongodb').Db} db
 * @returns {Promise<Record<string, number>>} documents migrés par collection
 */
async function run(db) {
  const { keys, migrated } = await migrateUsers(db);
  const result = { users: migrated };
  for (const name of Object.keys(FIELD_MAP)) {
    if (name === 'users') continue;
    result[name] = await migrateCollection(db, name, keys);
  }
  await dropLegacyEmailIndex(db);
  // Index unique sur l'index aveugle (créé aussi par Mongoose ; idempotent)
  await db.collection('users').createIndex({ emailIndex: 1 }, { unique: true, partialFilterExpression: { emailIndex: { $type: 'string' } } });
  return result;
}

module.exports = { id: 'encryption-v2', run };
