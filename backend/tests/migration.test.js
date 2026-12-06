/**
 * Migrations au démarrage : passage au chiffrement v2 depuis une base historique,
 * exécution unique, verrou, nouvelle tentative, rotation de la clé maîtresse.
 */
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const mongoose = require('mongoose');
const bcrypt = require('bcrypt');
const { setup, teardown, clearDb, raw, request } = require('./helpers');
const { runMigrations, MIGRATIONS } = require('../migrations');
const { rotateKeysIfNeeded } = require('../migrations/rotateKeys');
const { isV2 } = require('../crypto/fieldCipher');
const { clearCache } = require('../crypto/userKeys');
const legacy = require('../utils/encryption');
const FIELD_MAP = require('../crypto/fieldMap');

let app;
before(async () => { app = await setup(); });
after(teardown);
beforeEach(async () => {
  await clearDb();
  clearCache();
  // Ancien index unique sur l'e-mail en clair (versions précédentes)
  await raw('users').dropIndexes().catch(() => {});
  delete process.env.ENCRYPTION_KEY_PREVIOUS;
});

const db = () => mongoose.connection.db;
const kek = () => Buffer.from(process.env.ENCRYPTION_KEY, 'hex');

/** Fabrique une base « version précédente » : e-mail en clair, valeurs en clair et v1. */
async function seedLegacyDatabase() {
  await raw('users').createIndex({ email: 1 }, { unique: true, name: 'email_1' });
  const userId = new mongoose.Types.ObjectId();
  await raw('users').insertOne({
    _id: userId, email: 'ancien@test.fr', firstName: 'Ancien', lastName: 'Compte',
    password: await bcrypt.hash('Password123', 4), refreshTokens: [],
  });
  const catId = new mongoose.Types.ObjectId();
  await raw('categories').insertOne({ _id: catId, userId, name: 'Courses', type: 'depense', color: '#fbbf24', budget: 450, keywords: ['lidl', 'aldi'] });
  await raw('transactions').insertMany([
    { userId, date: new Date('2026-01-05'), label: legacy.encryptV1ForTests('CB: Lidl', kek()), amount: legacy.encryptV1ForTests('-42.5', kek()), category: catId },
    { userId, date: new Date('2026-01-06'), label: 'Import CSV en clair', amount: '-10', category: null },
  ]);
  await raw('envelopes').insertOne({ userId, name: 'Livret A', type: 'Sécurisé', balance: legacy.encryptV1ForTests('12000', kek()), monthly: '100', expectedReturn: 2.4 });
  await raw('assets').insertOne({ userId, name: 'Voiture', category: 'vehicule', currentValue: legacy.encryptV1ForTests('9000', kek()), purchasePrice: '15000', description: 'Citadine' });
  await raw('recurringitems').insertOne({ userId, name: 'Netflix', type: 'charge', amount: '13.49', frequency: 'monthly', category: 'abonnements', notes: '', isActive: true, startDate: new Date('2025-01-01') });
  await raw('stockpositions').insertOne({ userId, symbol: 'CW8', name: 'MSCI World', type: 'ETF', quantity: 3, averageBuyPrice: legacy.encryptV1ForTests('450', kek()), currentPrice: 520, account: 'PEA', sector: '', region: '', dividendYield: 0, notes: '' });
  await raw('settings').insertOne({ userId, startBalance: legacy.encryptV1ForTests('3200', kek()), monthlyCapacity: '800' });
  return userId;
}

test('migration v2 : base historique entièrement convertie, valeurs préservées', async () => {
  await seedLegacyDatabase();
  const executed = await runMigrations(db());
  assert.deepEqual(executed, ['encryption-v2']);

  // Plus aucun champ sensible hors v2, dans aucune collection
  for (const [name, { fields }] of Object.entries(FIELD_MAP)) {
    for (const doc of await raw(name).find({}).toArray()) {
      for (const field of Object.keys(fields)) {
        if (doc[field] === undefined || doc[field] === null) continue;
        assert.ok(isV2(doc[field]), `${name}.${field} non migré`);
      }
    }
  }
  const user = await raw('users').findOne({});
  assert.ok(user.dataKey && user.dataKey.wrapped, 'clé utilisateur créée');
  assert.match(user.emailIndex, /^[0-9a-f]{64}$/);
  const indexes = await raw('users').indexes();
  assert.equal(indexes.some(i => i.name === 'email_1'), false, 'ancien index e-mail supprimé');

  // Le compte historique se connecte et retrouve ses données intactes
  const login = await request(app).post('/api/auth/login').send({ email: 'Ancien@test.fr', password: 'Password123' }).expect(200);
  assert.equal(login.body.user.firstName, 'Ancien');
  const auth = { Authorization: `Bearer ${login.body.accessToken}` };

  const tx = (await request(app).get('/api/transactions').set(auth).expect(200)).body.transactions;
  assert.deepEqual(tx.map(t => [t.label, t.amount]).sort(), [['CB: Lidl', -42.5], ['Import CSV en clair', -10]]);
  assert.equal(tx.find(t => t.label === 'CB: Lidl').category.name, 'Courses');

  const cat = (await request(app).get('/api/categories').set(auth).expect(200)).body.categories[0];
  assert.deepEqual([cat.name, cat.budget, cat.keywords], ['Courses', 450, ['lidl', 'aldi']]);

  const env = (await request(app).get('/api/envelopes').set(auth).expect(200)).body.envelopes[0];
  assert.deepEqual([env.name, env.balance, env.monthly, env.expectedReturn], ['Livret A', 12000, 100, 2.4]);

  const stock = (await request(app).get('/api/stocks').set(auth).expect(200)).body.positions[0];
  assert.deepEqual([stock.symbol, stock.quantity, stock.averageBuyPrice, stock.currentPrice], ['CW8', 3, 450, 520]);

  const settings = (await request(app).get('/api/settings').set(auth).expect(200)).body.settings;
  assert.deepEqual([settings.startBalance, settings.monthlyCapacity], [3200, 800]);

  const summary = (await request(app).get('/api/recurring/summary/all').set(auth).expect(200)).body.summary;
  assert.equal(summary.charges.items[0].name, 'Netflix');

  // Deuxième démarrage : rien n'est ré-exécuté
  assert.deepEqual(await runMigrations(db()), []);
});

test('migrations concurrentes : une seule instance exécute (verrou par marqueur)', async () => {
  const [a, b] = await Promise.all([runMigrations(db()), runMigrations(db())]);
  assert.equal(a.length + b.length, 1);
});

test('migration en échec : marqueur retiré pour réessayer au prochain démarrage', async () => {
  const migration = MIGRATIONS[0];
  const original = migration.run;
  migration.run = async () => { throw new Error('panne simulée'); };
  try {
    await assert.rejects(runMigrations(db()), /panne simulée/);
    assert.equal(await raw('_migrations').countDocuments(), 0);
  } finally {
    migration.run = original;
  }
  assert.deepEqual(await runMigrations(db()), ['encryption-v2']);
});

test('rotation de la clé maîtresse : clés ré-enveloppées, connexion et données préservées', async () => {
  // Compte créé avec la clé actuelle
  await request(app).post('/api/auth/register').send({ email: 'rot@test.fr', password: 'Password123' }).expect(201);
  const login1 = await request(app).post('/api/auth/login').send({ email: 'rot@test.fr', password: 'Password123' }).expect(200);
  await request(app).post('/api/transactions').set('Authorization', `Bearer ${login1.body.accessToken}`)
    .send({ date: '2026-01-05', label: 'Avant rotation', amount: -7 }).expect(201);
  const before = await raw('users').findOne({});

  // Nouvelle clé maîtresse, ancienne fournie pour la transition
  const oldKey = process.env.ENCRYPTION_KEY;
  process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  process.env.ENCRYPTION_KEY_PREVIOUS = oldKey;
  clearCache();
  try {
    assert.equal(await rotateKeysIfNeeded(db()), 1);
    const afterDoc = await raw('users').findOne({});
    assert.notEqual(afterDoc.dataKey.kid, before.dataKey.kid);
    assert.notEqual(afterDoc.emailIndex, before.emailIndex);
    assert.equal(await rotateKeysIfNeeded(db()), 0, 'idempotente');

    // L'ancienne clé n'est plus nécessaire
    delete process.env.ENCRYPTION_KEY_PREVIOUS;
    clearCache();
    const login2 = await request(app).post('/api/auth/login').send({ email: 'rot@test.fr', password: 'Password123' }).expect(200);
    const tx = (await request(app).get('/api/transactions').set('Authorization', `Bearer ${login2.body.accessToken}`).expect(200)).body.transactions;
    assert.deepEqual([tx[0].label, tx[0].amount], ['Avant rotation', -7]);
  } finally {
    process.env.ENCRYPTION_KEY = oldKey;
    clearCache();
  }
});

test('rotation sans l\'ancienne clé : erreur explicite (aucune donnée modifiée)', async () => {
  await request(app).post('/api/auth/register').send({ email: 'sans@test.fr', password: 'Password123' }).expect(201);
  const before = await raw('users').findOne({});
  const oldKey = process.env.ENCRYPTION_KEY;
  process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  try {
    await assert.rejects(rotateKeysIfNeeded(db()), /Clé maîtresse inconnue/);
    assert.deepEqual((await raw('users').findOne({})).dataKey, before.dataKey);
  } finally {
    process.env.ENCRYPTION_KEY = oldKey;
    clearCache();
  }
});
