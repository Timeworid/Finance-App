/**
 * Tests unitaires du chiffrement v2 : enveloppement des clés, chiffrement des champs
 * lié au contexte (AAD), index aveugle, rotation et lecture de l'ancien format v1.
 */
const { test, describe, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
require('./helpers'); // fixe ENCRYPTION_KEY
const keys = require('../crypto/keys');
const { isV2, fieldAad, encryptField, decryptField, decodeLegacy } = require('../crypto/fieldCipher');
const legacy = require('../utils/encryption');

const ORIGINAL_KEY = process.env.ENCRYPTION_KEY;
afterEach(() => {
  process.env.ENCRYPTION_KEY = ORIGINAL_KEY;
  delete process.env.ENCRYPTION_KEY_PREVIOUS;
});

describe('chiffrement des champs (v2)', () => {
  const dek = keys.generateDataKey();
  const aad = fieldAad('transactions', 'label', 'user1', 'doc1');

  test('aller-retour pour chaque type', () => {
    assert.equal(decryptField(dek, encryptField(dek, 'CB: Carrefour', 'string', aad), 'string', aad), 'CB: Carrefour');
    assert.equal(decryptField(dek, encryptField(dek, -42.5, 'number', aad), 'number', aad), -42.5);
    assert.deepEqual(decryptField(dek, encryptField(dek, ['lidl', 'aldi'], 'json', aad), 'json', aad), ['lidl', 'aldi']);
    assert.equal(decryptField(dek, encryptField(dek, '', 'string', aad), 'string', aad), '');
  });

  test('format v2 et nonce aléatoire (deux chiffrés différents pour la même valeur)', () => {
    const a = encryptField(dek, 'x', 'string', aad);
    const b = encryptField(dek, 'x', 'string', aad);
    assert.ok(isV2(a) && isV2(b));
    assert.notEqual(a, b);
  });

  test('contexte différent (champ, document, utilisateur) → refus', () => {
    const c = encryptField(dek, '100', 'number', aad);
    for (const other of [
      fieldAad('transactions', 'amount', 'user1', 'doc1'),
      fieldAad('transactions', 'label', 'user1', 'doc2'),
      fieldAad('transactions', 'label', 'user2', 'doc1'),
      fieldAad('envelopes', 'label', 'user1', 'doc1'),
    ]) {
      assert.throws(() => decryptField(dek, c, 'number', other));
    }
  });

  test('mauvaise clé ou chiffré altéré → refus', () => {
    const c = encryptField(dek, 'secret', 'string', aad);
    assert.throws(() => decryptField(keys.generateDataKey(), c, 'string', aad));
    const flipped = c.slice(0, -2) + (c.endsWith('A') ? 'B' : 'A') + c.slice(-1);
    assert.throws(() => decryptField(dek, flipped, 'string', aad));
  });

  test('valeur non v2 (texte en clair, v1) → refus en lecture stricte', () => {
    assert.throws(() => decryptField(dek, 'texte en clair', 'string', aad), /format v2/);
    assert.throws(() => decryptField(dek, 'v2:court', 'string', aad), /format v2/);
  });

  test('nombre invalide refusé à l\'écriture', () => {
    assert.throws(() => encryptField(dek, 'abc', 'number', aad), /numérique/);
  });
});

describe('clés utilisateurs et clé maîtresse', () => {
  test('enveloppement / désenveloppement lié à l\'utilisateur', () => {
    const dek = keys.generateDataKey();
    const wrapped = keys.wrapDataKey(dek, 'user1');
    assert.equal(wrapped.kid, keys.currentKid());
    assert.ok(keys.unwrapDataKey(wrapped, 'user1').equals(dek));
    // Une DEK enveloppée ne peut pas être attribuée à un autre utilisateur
    assert.throws(() => keys.unwrapDataKey(wrapped, 'user2'));
  });

  test('rotation : une DEK enveloppée par l\'ancienne clé reste lisible via ENCRYPTION_KEY_PREVIOUS', () => {
    const dek = keys.generateDataKey();
    const wrappedOld = keys.wrapDataKey(dek, 'u');
    const oldKey = process.env.ENCRYPTION_KEY;

    process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    assert.throws(() => keys.unwrapDataKey(wrappedOld, 'u'), /Clé maîtresse inconnue/);

    process.env.ENCRYPTION_KEY_PREVIOUS = oldKey;
    assert.ok(keys.unwrapDataKey(wrappedOld, 'u').equals(dek));
    assert.notEqual(keys.wrapDataKey(dek, 'u').kid, wrappedOld.kid);
  });

  test('clé maîtresse invalide refusée au démarrage', () => {
    process.env.ENCRYPTION_KEY = 'trop-courte';
    assert.throws(() => keys.assertKeys(), /ENCRYPTION_KEY invalide/);
    process.env.ENCRYPTION_KEY = ORIGINAL_KEY;
    process.env.ENCRYPTION_KEY_PREVIOUS = 'abc';
    assert.throws(() => keys.assertKeys(), /ENCRYPTION_KEY_PREVIOUS invalide/);
  });

  test('l\'identifiant de clé ne révèle pas la clé', () => {
    assert.match(keys.currentKid(), /^[0-9a-f]{16}$/);
    assert.ok(!process.env.ENCRYPTION_KEY.includes(keys.currentKid()));
  });
});

describe('index aveugle des e-mails', () => {
  test('déterministe et insensible à la casse et aux espaces', () => {
    assert.equal(keys.blindIndex(' Alice@Exemple.FR '), keys.blindIndex('alice@exemple.fr'));
    assert.notEqual(keys.blindIndex('alice@exemple.fr'), keys.blindIndex('bob@exemple.fr'));
    assert.match(keys.blindIndex('a@b.fr'), /^[0-9a-f]{64}$/);
  });

  test('dépend de la clé maîtresse (pas un simple hachage de l\'e-mail)', () => {
    const before = keys.blindIndex('a@b.fr');
    process.env.ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
    assert.notEqual(keys.blindIndex('a@b.fr'), before);
    assert.notEqual(before, crypto.createHash('sha256').update('a@b.fr').digest('hex'));
  });
});

describe('lecture des formats historiques (migration)', () => {
  test('v1 (clé globale), texte en clair, nombres et tableaux', () => {
    const kek = Buffer.from(process.env.ENCRYPTION_KEY, 'hex');
    assert.equal(decodeLegacy(legacy.encryptV1ForTests('CB: Lidl', kek), 'string'), 'CB: Lidl');
    assert.equal(decodeLegacy(legacy.encryptV1ForTests('-12.5', kek), 'number'), -12.5);
    assert.equal(decodeLegacy('CB: en clair', 'string'), 'CB: en clair');
    assert.equal(decodeLegacy(7, 'number'), 7);
    assert.deepEqual(decodeLegacy(['a', 'b'], 'json'), ['a', 'b']);
  });

  test('v1 chiffré avec une ancienne clé (rotation) : lisible via ENCRYPTION_KEY_PREVIOUS', () => {
    const oldKey = crypto.randomBytes(32);
    const v1 = legacy.encryptV1ForTests('ancien', oldKey);
    assert.throws(() => decodeLegacy(v1, 'string'), /indéchiffrable/);
    process.env.ENCRYPTION_KEY_PREVIOUS = oldKey.toString('hex');
    assert.equal(decodeLegacy(v1, 'string'), 'ancien');
  });
});
