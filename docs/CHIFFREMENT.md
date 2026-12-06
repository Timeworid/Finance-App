# Chiffrement des données — FinancePilot

## Vue d'ensemble

```
ENCRYPTION_KEY (clé maîtresse, 256 bits, .env.docker)
  ├─ HKDF-SHA256 « dek-wrap »    → enveloppe la clé de chaque utilisateur
  └─ HKDF-SHA256 « blind-index » → index aveugle des e-mails (HMAC-SHA256)

Clé utilisateur (DEK, 256 bits aléatoires, une par compte, stockée ENVELOPPÉE)
  └─ AES-256-GCM des champs sensibles de cet utilisateur
```

| Élément | Choix | Pourquoi |
|---|---|---|
| Chiffrement des champs | AES-256-GCM, nonce aléatoire de 96 bits, tag de 128 bits | Confidentialité et intégrité authentifiée |
| Clés | Une clé (DEK) par utilisateur, enveloppée par la clé maîtresse (AES-256-GCM) | Isolation entre comptes, rotation rapide, effacement d'un compte possible en détruisant sa clé |
| Liaison au contexte | Données associées (AAD) : `collection │ champ │ utilisateur │ document` | Un chiffré recopié vers un autre champ, document ou utilisateur est refusé |
| Lecture | **Stricte** : toute valeur hors format v2, altérée ou déplacée est rejetée (`null`) avec une alerte « Intégrité » dans les logs | Une modification directe de la base ne peut pas injecter de fausses valeurs |
| E-mail | Chiffré, plus un index aveugle HMAC-SHA256 (clé dérivée) pour la connexion et l'unicité | Aucune adresse en clair en base |
| Séparation des usages | Sous-clés dérivées par HKDF-SHA256 | La clé maîtresse ne chiffre jamais de données directement |

Format stocké : `v2:` + base64url(nonce ‖ texte chiffré ‖ tag).

### Résistance au quantique

Tous les algorithmes de stockage sont **symétriques** (AES-256, HMAC et HKDF-SHA256). L'algorithme de Grover ramène leur sécurité à environ 128 bits, ce qui reste hors de portée. Le chiffrement asymétrique, lui, n'est utilisé que pour le transport HTTPS : Caddy y négocie un échange de clés hybride post-quantique **X25519MLKEM768** (ML-KEM, NIST FIPS 203), vérifié avec Chromium.

## Champs chiffrés

La liste fait foi dans [`backend/crypto/fieldMap.js`](../backend/crypto/fieldMap.js), partagée par les modèles et la migration.

| Collection | Champs chiffrés |
|---|---|
| users | email, prénom, nom |
| transactions | libellé, montant |
| categories | nom, budget, mots-clés |
| envelopes | nom, solde, versement mensuel, rendement attendu |
| assets | nom, description, prix d'achat, valeur actuelle |
| recurringitems | nom, notes, montant |
| stockpositions | symbole, nom, compte, secteur, région, notes, quantité, prix moyen, prix actuel, rendement du dividende |
| settings | solde de départ, capacité d'épargne |

Ce qui reste en clair, parce que nécessaire aux requêtes et peu sensible : identifiants, dates, types et énumérations (revenu/dépense, fréquence, catégorie de bien, type de titre), couleurs, devise. Mots de passe : bcrypt (coût 12). Refresh tokens : SHA-256.

**Conséquence** : les tris et recherches sur des champs chiffrés (noms, libellés) se font après déchiffrement, côté serveur.

## Migration (automatique)

Au premier démarrage de cette version, la migration `encryption-v2` :
- crée la clé de chaque utilisateur ;
- chiffre son e-mail et calcule l'index aveugle ;
- rechiffre en v2 toutes les valeurs historiques (texte en clair ou ancien format v1) ;
- supprime l'ancien index sur l'e-mail en clair.

Elle s'exécute une seule fois. Le script de déploiement fait une sauvegarde juste avant.

Contrôle (lecture seule) :
```bash
docker compose exec backend node scripts/encryption-status.js   # code 0 si tout est en v2
```

## Rotation de la clé maîtresse

1. Générez une nouvelle clé : `openssl rand -hex 32`.
2. Dans `.env.docker` : mettez l'ancienne valeur dans `ENCRYPTION_KEY_PREVIOUS` et la nouvelle dans `ENCRYPTION_KEY`.
3. Lancez `./scripts/deploy-production.sh`. Au démarrage, les clés utilisateurs sont **ré-enveloppées** et les index aveugles recalculés, sans rechiffrer les données : l'opération est rapide quel que soit le volume. Les logs affichent `Rotation de la clé maîtresse terminée`.
4. Retirez `ENCRYPTION_KEY_PREVIOUS` et redéployez.

> ⚠️ Les **sauvegardes antérieures** à la rotation restent liées à l'ancienne clé : conservez-la avec ces sauvegardes, tant qu'elles existent.

Si l'ancienne clé n'est pas fournie alors que des comptes en dépendent, le backend refuse de démarrer (« Clé maîtresse inconnue ») sans rien modifier.

## Limites (modèle de menace)

- Le serveur déchiffre pour répondre à l'API : quelqu'un qui contrôle le serveur **et** la clé maîtresse peut lire les données. Pour qu'il ne le puisse pas, il faudrait un chiffrement de bout en bout côté navigateur (option B, non retenue).
- La protection vise surtout une fuite de la base ou des sauvegardes sans `.env.docker`, ainsi que la modification directe de la base (détectée).
- La clé maîtresse est une variable d'environnement. Pour aller plus loin : secret Docker, coffre-fort de secrets ou HSM/KMS.
