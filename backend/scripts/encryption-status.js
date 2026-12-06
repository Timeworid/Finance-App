#!/usr/bin/env node
/**
 * Diagnostic du chiffrement (LECTURE SEULE) : vérifie que chaque champ sensible
 * est au format v2 et que chaque utilisateur possède une clé enveloppée par la
 * clé maîtresse active. La migration et la rotation sont automatiques au démarrage.
 *
 * Usage : cd backend && npm run crypto:status
 *         docker compose exec backend node scripts/encryption-status.js
 * Code de sortie : 0 si tout est conforme, 1 sinon.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const mongoose = require('mongoose');
const FIELD_MAP = require('../crypto/fieldMap');
const { assertKeys, currentKid } = require('../crypto/keys');

async function main() {
  assertKeys();
  await mongoose.connect(process.env.MONGODB_URI);
  const db = mongoose.connection.db;
  let problems = 0;

  const users = db.collection('users');
  const withoutKey = await users.countDocuments({ 'dataKey.wrapped': { $exists: false } });
  const oldKek = await users.countDocuments({ 'dataKey.kid': { $exists: true, $ne: currentKid() } });
  console.log(`Clé maîtresse active : ${currentKid()}`);
  console.log(`users            sans clé : ${withoutKey} | clé maîtresse ancienne : ${oldKek}`);
  problems += withoutKey + oldKek;

  for (const [name, { fields }] of Object.entries(FIELD_MAP)) {
    const filter = { $or: Object.keys(fields).map(f => ({ [f]: { $exists: true, $ne: null, $not: /^v2:/ } })) };
    const count = await db.collection(name).countDocuments(filter);
    console.log(`${name.padEnd(16)} documents avec un champ hors v2 : ${count}`);
    problems += count;
  }

  console.log(problems === 0 ? '✅ Chiffrement conforme (v2 partout)' : `❌ ${problems} anomalie(s) : redémarrez le backend pour lancer la migration`);
  await mongoose.disconnect();
  process.exit(problems === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error('Échec du diagnostic :', error.message);
  await mongoose.disconnect();
  process.exit(1);
});
