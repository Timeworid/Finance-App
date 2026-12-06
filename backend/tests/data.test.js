const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { setup, teardown, clearDb, registerUser, raw, request } = require('./helpers');
const { isV2: isEncrypted } = require('../crypto/fieldCipher');

let app;
let auth;
before(async () => { app = await setup(); });
after(teardown);
beforeEach(async () => {
  await clearDb();
  const { token } = await registerUser(app);
  auth = { Authorization: `Bearer ${token}` };
});

test('transaction avec ":" dans le libellé : chiffrée en base, lisible via l\'API', async () => {
  await request(app).post('/api/transactions').set(auth)
    .send({ date: '2026-01-05', label: 'CB: Carrefour', amount: -42.5 }).expect(201);

  const doc = await raw('transactions').findOne({});
  assert.ok(isEncrypted(doc.label));
  assert.ok(isEncrypted(doc.amount));

  const res = await request(app).get('/api/transactions').set(auth).expect(200);
  assert.equal(res.body.transactions[0].label, 'CB: Carrefour');
  assert.equal(res.body.transactions[0].amount, -42.5);
});

test('import CSV (batch) : données chiffrées en base', async () => {
  await request(app).post('/api/transactions/batch').set(auth).send({
    transactions: [
      { date: '2026-01-01', label: 'Salaire', amount: 2500 },
      { date: '2026-01-02', label: 'Loyer', amount: -900 },
    ],
  }).expect(201);

  const docs = await raw('transactions').find({}).toArray();
  assert.equal(docs.length, 2);
  for (const d of docs) {
    assert.ok(isEncrypted(d.label), 'libellé chiffré');
    assert.ok(isEncrypted(d.amount), 'montant chiffré');
  }
});

test('stats calculées sur les montants déchiffrés', async () => {
  await request(app).post('/api/transactions/batch').set(auth).send({
    transactions: [
      { date: '2026-01-01', label: 'Salaire', amount: 2500 },
      { date: '2026-01-02', label: 'Loyer', amount: -900 },
      { date: '2026-01-03', label: 'Courses', amount: -100 },
    ],
  }).expect(201);

  const res = await request(app).get('/api/transactions/stats').set(auth).expect(200);
  assert.deepEqual(
    { income: res.body.income, expenses: res.body.expenses, balance: res.body.balance, count: res.body.count },
    { income: 2500, expenses: 1000, balance: 1500, count: 3 }
  );
});

test('recherche : filtre sur libellés déchiffrés, total réel, pagination', async () => {
  const transactions = Array.from({ length: 5 }, (_, i) => ({
    date: `2026-01-0${i + 1}`, label: i % 2 ? 'Uber course' : 'Boulangerie', amount: -10,
  }));
  await request(app).post('/api/transactions/batch').set(auth).send({ transactions }).expect(201);

  const res = await request(app).get('/api/transactions?search=boulang&limit=2').set(auth).expect(200);
  assert.equal(res.body.total, 3);
  assert.equal(res.body.transactions.length, 2);
});

test('limit plafonné et paramètres invalides refusés', async () => {
  await request(app).get('/api/transactions?limit=100000').set(auth).expect(400);
  await request(app).get('/api/transactions?category=abc').set(auth).expect(400);
});

test('identifiant mal formé → 400 (et non 500)', async () => {
  await request(app).put('/api/transactions/123').set(auth).send({ label: 'x' }).expect(400);
  await request(app).delete('/api/stocks/not-an-id').set(auth).expect(400);
});

test('PUT transaction validé', async () => {
  const created = await request(app).post('/api/transactions').set(auth)
    .send({ date: '2026-01-05', label: 'A', amount: 1 }).expect(201);
  const id = created.body.transaction.id;
  await request(app).put(`/api/transactions/${id}`).set(auth).send({ amount: 'abc' }).expect(400);
  const ok = await request(app).put(`/api/transactions/${id}`).set(auth).send({ amount: -3 }).expect(200);
  assert.equal(ok.body.transaction.amount, -3);
});

test('isolation : un utilisateur ne peut pas modifier les données d\'un autre', async () => {
  const created = await request(app).post('/api/transactions').set(auth)
    .send({ date: '2026-01-05', label: 'Privé', amount: 1 }).expect(201);
  const other = await registerUser(app);
  await request(app).put(`/api/transactions/${created.body.transaction.id}`)
    .set('Authorization', `Bearer ${other.token}`).send({ label: 'pirate' }).expect(404);
});

test('récurrent : modification chiffrée, userId non modifiable', async () => {
  const created = await request(app).post('/api/recurring').set(auth).send({
    name: 'Netflix', type: 'charge', amount: 13.49, frequency: 'monthly', category: 'abonnements',
  }).expect(201);
  const id = created.body.item.id;
  const before = await raw('recurringitems').findOne({});

  const res = await request(app).put(`/api/recurring/${id}`).set(auth)
    .send({ amount: 17.99, userId: '507f1f77bcf86cd799439011' }).expect(200);
  assert.equal(res.body.item.amount, 17.99);

  const after = await raw('recurringitems').findOne({});
  assert.ok(isEncrypted(after.amount), 'montant toujours chiffré après modification');
  assert.equal(String(after.userId), String(before.userId), 'userId inchangé');

  const summary = await request(app).get('/api/recurring/summary/all').set(auth).expect(200);
  assert.equal(summary.body.summary.charges.monthly, 17.99);
});

test('bourse : modification chiffrée et résumé par compte', async () => {
  const created = await request(app).post('/api/stocks').set(auth).send({
    symbol: 'cw8', name: 'MSCI World', type: 'ETF', quantity: 2, averageBuyPrice: 400, currentPrice: 500, account: 'PEA',
  }).expect(201);
  const id = created.body.position.id;

  await request(app).put(`/api/stocks/${id}`).set(auth).send({ averageBuyPrice: 450 }).expect(200);
  const doc = await raw('stockpositions').findOne({});
  assert.ok(isEncrypted(doc.averageBuyPrice));

  const summary = await request(app).get('/api/stocks/portfolio/summary').set(auth).expect(200);
  assert.equal(summary.body.summary.totalCost, 900);
  assert.equal(summary.body.summary.totalValue, 1000);
  assert.equal(summary.body.summary.byAccount.PEA.count, 1);

  await request(app).post('/api/stocks/prices/update').set(auth).send({ updates: { CW8: 550 } }).expect(200);
  const list = await request(app).get('/api/stocks').set(auth).expect(200);
  assert.equal(list.body.positions[0].currentPrice, 550);
});

test('settings renvoyés en nombres déchiffrés', async () => {
  await request(app).put('/api/settings').set(auth).send({ startBalance: 1234.5 }).expect(200);
  const res = await request(app).get('/api/settings').set(auth).expect(200);
  assert.equal(res.body.settings.startBalance, 1234.5);
  assert.equal(res.body.settings.monthlyCapacity, 1000);
});

test('/health indique l\'état de la base', async () => {
  const res = await request(app).get('/health').expect(200);
  assert.equal(res.body.database, 'connected');
});

test('biens : création avec champs facultatifs vides (formulaire) et chiffrement', async () => {
  const res = await request(app).post('/api/assets').set(auth).send({
    name: 'Vélo', category: 'vehicule', currentValue: '350', purchasePrice: '', purchaseDate: '', description: '',
  }).expect(201);
  assert.equal(res.body.currentValue, 350);
  assert.equal(res.body.purchasePrice, 0);
  assert.equal(res.body.purchaseDate, null);

  const doc = await raw('assets').findOne({});
  assert.ok(isEncrypted(doc.currentValue));

  // Mise à jour : userId ignoré, date vidée → null, valeur rechiffrée
  const upd = await request(app).put(`/api/assets/${res.body.id}`).set(auth)
    .send({ currentValue: 300, purchaseDate: '', userId: '507f1f77bcf86cd799439011' }).expect(200);
  assert.equal(upd.body.currentValue, 300);
  const after = await raw('assets').findOne({});
  assert.equal(String(after.userId), String(doc.userId));
  assert.ok(isEncrypted(after.currentValue));

  await request(app).post('/api/assets').set(auth).send({ name: 'X', category: 'fusée', currentValue: 1 }).expect(400);
});

// ---------------------------------------------------------------------------
// Chiffrement v2 : couverture, intégrité, isolation
// ---------------------------------------------------------------------------
const FIELD_MAP = require('../crypto/fieldMap');

test('aucun champ sensible en clair : toutes les collections, tous les champs (v2)', async () => {
  // Données dans chaque collection
  await request(app).post('/api/transactions').set(auth).send({ date: '2026-01-05', label: 'CB: Lidl', amount: -4 }).expect(201);
  await request(app).post('/api/transactions/batch').set(auth).send({ transactions: [{ date: '2026-01-06', label: 'Import', amount: 9 }] }).expect(201);
  await request(app).post('/api/categories').set(auth).send({ name: 'Voyages', type: 'depense', color: '#123456', budget: 300, keywords: ['Airbnb', 'sncf'] }).expect(201);
  await request(app).post('/api/envelopes').set(auth).send({ name: 'PEA', type: 'Actions', balance: 1000, monthly: 50, expectedReturn: 6 }).expect(201);
  await request(app).post('/api/assets').set(auth).send({ name: 'Vélo', category: 'vehicule', currentValue: 300, purchasePrice: 500, description: 'Cargo' }).expect(201);
  await request(app).post('/api/recurring').set(auth).send({ name: 'Loyer', type: 'charge', amount: 900, frequency: 'monthly', category: 'logement', notes: 'Bail' }).expect(201);
  await request(app).post('/api/stocks').set(auth).send({ symbol: 'cw8', name: 'MSCI World', type: 'ETF', quantity: 2, averageBuyPrice: 400, currentPrice: 500, account: 'PEA', sector: 'Monde', notes: 'DCA' }).expect(201);
  await request(app).put('/api/settings').set(auth).send({ startBalance: 1234 }).expect(200);

  for (const [name, { fields }] of Object.entries(FIELD_MAP)) {
    const docs = await raw(name).find({}).toArray();
    assert.ok(docs.length > 0, `collection ${name} vide`);
    for (const doc of docs) {
      for (const field of Object.keys(fields)) {
        if (doc[field] === undefined || doc[field] === null) continue;
        assert.ok(isEncrypted(doc[field]), `${name}.${field} non chiffré : ${JSON.stringify(doc[field]).slice(0, 40)}`);
      }
    }
  }

  // L'e-mail n'apparaît nulle part en clair dans le document utilisateur
  const users = await raw('users').find({}).toArray();
  assert.ok(users.every(u => !JSON.stringify(u).includes('@test.fr')));

  // Les valeurs restent correctes via l'API
  const stocks = await request(app).get('/api/stocks').set(auth).expect(200);
  assert.deepEqual(
    (({ symbol, quantity, currentPrice, account }) => ({ symbol, quantity, currentPrice, account }))(stocks.body.positions[0]),
    { symbol: 'CW8', quantity: 2, currentPrice: 500, account: 'PEA' }
  );
  const cats = await request(app).get('/api/categories').set(auth).expect(200);
  assert.deepEqual(cats.body.categories.find(c => c.name === 'Voyages').keywords, ['airbnb', 'sncf']);
});

test('intégrité : un chiffré recopié vers un autre document n\'est jamais accepté', async () => {
  const a = await request(app).post('/api/transactions').set(auth).send({ date: '2026-01-05', label: 'A', amount: -1000 }).expect(201);
  const b = await request(app).post('/api/transactions').set(auth).send({ date: '2026-01-06', label: 'B', amount: -1 }).expect(201);
  const { ObjectId } = require('mongodb');
  const docA = await raw('transactions').findOne({ _id: new ObjectId(a.body.transaction.id) });

  // Attaquant avec accès en écriture à la base : copie le montant chiffré de A dans B
  await raw('transactions').updateOne({ _id: new ObjectId(b.body.transaction.id) }, { $set: { amount: docA.amount } });

  const list = await request(app).get('/api/transactions').set(auth).expect(200);
  const txB = list.body.transactions.find(t => t.id === b.body.transaction.id);
  assert.equal(txB.amount, null, 'la valeur déplacée doit être rejetée, pas reprise de A');
  assert.equal(list.body.transactions.find(t => t.id === a.body.transaction.id).amount, -1000);
});

test('intégrité : une valeur en clair injectée en base est rejetée', async () => {
  const t = await request(app).post('/api/transactions').set(auth).send({ date: '2026-01-05', label: 'Légitime', amount: -5 }).expect(201);
  const { ObjectId } = require('mongodb');
  await raw('transactions').updateOne({ _id: new ObjectId(t.body.transaction.id) }, { $set: { label: 'Injecté', amount: '999999' } });
  const list = await request(app).get('/api/transactions').set(auth).expect(200);
  const tx = list.body.transactions.find(x => x.id === t.body.transaction.id);
  assert.equal(tx.label, null);
  assert.equal(tx.amount, null);
});

test('isolation : une transaction déplacée vers un autre utilisateur est illisible pour lui', async () => {
  const t = await request(app).post('/api/transactions').set(auth).send({ date: '2026-01-05', label: 'Secret', amount: -42 }).expect(201);
  const other = await registerUser(app);
  const otherDoc = await raw('users').findOne({ _id: new (require('mongodb').ObjectId)(other.user.id) });
  // Réattribution du document à l'autre utilisateur (accès direct à la base)
  await raw('transactions').updateOne({ _id: new (require('mongodb').ObjectId)(t.body.transaction.id) }, { $set: { userId: otherDoc._id } });
  const list = await request(app).get('/api/transactions').set('Authorization', `Bearer ${other.token}`).expect(200);
  assert.equal(list.body.transactions.length, 1);
  assert.equal(list.body.transactions[0].label, null);
  assert.equal(list.body.transactions[0].amount, null);
});

test('catégories : unicité du nom vérifiée sur les noms déchiffrés (insensible à la casse)', async () => {
  await request(app).post('/api/categories').set(auth).send({ name: 'Voyages', type: 'depense', color: '#123456' }).expect(201);
  await request(app).post('/api/categories').set(auth).send({ name: ' voyages ', type: 'depense', color: '#123456' }).expect(400);
  // Une catégorie par défaut (créée à l'inscription) est bien détectée aussi
  await request(app).post('/api/categories').set(auth).send({ name: 'Courses', type: 'depense', color: '#123456' }).expect(400);
});

test('catégories triées par type puis par nom déchiffré (ordre alphabétique français)', async () => {
  await request(app).post('/api/categories').set(auth).send({ name: 'Électricité', type: 'depense', color: '#123456' }).expect(201);
  const { categories } = (await request(app).get('/api/categories').set(auth).expect(200)).body;
  const names = categories.filter(c => c.type === 'depense').map(c => c.name);
  assert.deepEqual(names, [...names].sort(new Intl.Collator('fr', { sensitivity: 'base' }).compare));
  assert.ok(names.indexOf('Électricité') < names.indexOf('Épargne'), 'É trié avec E, pas après Z');
  assert.equal(categories[0].type, 'depense');
});
