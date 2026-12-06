/**
 * Clés des utilisateurs (DEK) : création, désenveloppement et cache mémoire.
 *
 * Le cache (LRU borné) évite de relire et désenvelopper la DEK à chaque accès ;
 * il est alimenté par le middleware d'authentification, l'inscription et la connexion.
 * La sérialisation JSON des documents (toJSON, synchrone) lit la DEK dans ce cache.
 */
const mongoose = require('mongoose');
const { generateDataKey, wrapDataKey, unwrapDataKey } = require('./keys');

const MAX_CACHED_KEYS = 10_000;
const cache = new Map(); // userId → Buffer (ordre d'insertion = ordre LRU)

/** Ajoute une DEK au cache (éviction de la plus ancienne au-delà de la limite). */
function remember(userId, dek) {
  const id = String(userId);
  cache.delete(id);
  cache.set(id, dek);
  if (cache.size > MAX_CACHED_KEYS) cache.delete(cache.keys().next().value);
}

/**
 * Crée la DEK d'un nouvel utilisateur et renvoie sa version enveloppée à stocker.
 * @returns {{kid: string, wrapped: string}}
 */
function createDataKey(userId) {
  const dek = generateDataKey();
  remember(userId, dek);
  return wrapDataKey(dek, userId);
}

/**
 * Désenveloppe et met en cache la DEK à partir du document utilisateur déjà chargé.
 * @param {{_id: *, dataKey?: {kid: string, wrapped: string}}} user
 * @returns {Buffer}
 */
function loadFromUserDoc(user) {
  const id = String(user._id);
  const cached = cache.get(id);
  if (cached) {
    remember(id, cached); // rafraîchit la position LRU
    return cached;
  }
  if (!user.dataKey || !user.dataKey.wrapped) throw new Error('Clé de chiffrement utilisateur absente');
  const dek = unwrapDataKey(user.dataKey, id);
  remember(id, dek);
  return dek;
}

/**
 * Récupère la DEK d'un utilisateur (cache, sinon lecture en base).
 * @returns {Promise<Buffer>}
 */
async function getUserKey(userId) {
  const cached = cache.get(String(userId));
  if (cached) return cached;
  const user = await mongoose.model('User').findById(userId).select('dataKey').lean();
  if (!user) throw new Error('Utilisateur introuvable pour la clé de chiffrement');
  return loadFromUserDoc(user);
}

/** Version synchrone (sérialisation JSON) : DEK présente en cache, sinon null. */
const getUserKeySync = (userId) => cache.get(String(userId)) || null;

/** Retire une DEK du cache (suppression de compte, rotation, tests). */
const forget = (userId) => cache.delete(String(userId));
const clearCache = () => cache.clear();

module.exports = { createDataKey, loadFromUserDoc, getUserKey, getUserKeySync, forget, clearCache, remember };
