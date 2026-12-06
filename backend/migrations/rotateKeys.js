/**
 * Rotation de la clé maîtresse — exécutée à CHAQUE démarrage (opération idempotente).
 *
 * Procédure : ENCRYPTION_KEY = nouvelle clé, ENCRYPTION_KEY_PREVIOUS = ancienne clé,
 * puis redémarrage. Les clés utilisateurs (DEK) enveloppées avec l'ancienne clé sont
 * ré-enveloppées avec la nouvelle, et l'index aveugle des e-mails est recalculé
 * (sa clé dérive de la clé maîtresse). Les données elles-mêmes ne sont PAS rechiffrées :
 * la rotation est rapide quel que soit le volume.
 * Une fois terminé (log « Rotation … terminée »), ENCRYPTION_KEY_PREVIOUS peut être retirée.
 */
const logger = require('../config/logger');
const { currentKid, wrapDataKey, unwrapDataKey, blindIndex } = require('../crypto/keys');
const { decryptField, fieldAad, isV2 } = require('../crypto/fieldCipher');

/**
 * @param {import('mongodb').Db} db
 * @returns {Promise<number>} nombre de clés ré-enveloppées
 */
async function rotateKeysIfNeeded(db) {
  const users = db.collection('users');
  const kid = currentKid();
  let rotated = 0;

  for await (const user of users.find({ 'dataKey.kid': { $exists: true, $ne: kid } }, { projection: { dataKey: 1, email: 1 } })) {
    const id = String(user._id);
    const dek = unwrapDataKey(user.dataKey, id); // lève une erreur si l'ancienne clé n'est pas fournie
    const $set = { dataKey: wrapDataKey(dek, id) };
    if (isV2(user.email)) {
      $set.emailIndex = blindIndex(decryptField(dek, user.email, 'string', fieldAad('users', 'email', id, id)));
    }
    await users.updateOne({ _id: user._id }, { $set });
    rotated++;
  }

  if (rotated > 0) {
    logger.info(`Rotation de la clé maîtresse terminée : ${rotated} clé(s) utilisateur ré-enveloppée(s)`);
  }
  return rotated;
}

module.exports = { rotateKeysIfNeeded };
