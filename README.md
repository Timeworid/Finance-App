# FinancePilot

Application de pilotage financier personnel : transactions, budgets, enveloppes d'épargne, biens, charges récurrentes et portefeuille boursier. Les données sensibles sont chiffrées en base.

| Couche | Technologies |
|---|---|
| Backend | Node.js 26 LTS (≥ 22 supporté), Express 5, MongoDB 8 (Mongoose 9) |
| Frontend | React 19, Vite 8, Tailwind CSS 3, Recharts |
| Sécurité | JWT (access 15 min en mémoire + refresh 7 j en cookie httpOnly avec rotation), AES-256-GCM, bcrypt, helmet, rate limiting |
| Qualité | Tests backend (`node:test` + supertest + MongoDB en mémoire), tests frontend (Vitest + Testing Library), ESLint, CI GitHub Actions |

## Démarrage rapide (développement)

Prérequis : Node.js ≥ 22 (26 LTS recommandé) et MongoDB en local.

```bash
npm run install:all                    # dépendances racine, backend et frontend
./scripts/generate-secrets.sh --write  # crée backend/.env avec des secrets aléatoires (jamais d'écrasement)
./start.sh                             # backend :5000, frontend :3000 (logs : backend.log, frontend.log)
./stop.sh                              # arrêt
```

Le frontend appelle l'API en relatif (`/api`) : le proxy Vite la relaie au backend en dev et nginx le fait en production. Il n'y a donc pas de CORS à configurer.

> Le backend **refuse de démarrer** si un secret est absent ou faible : `ENCRYPTION_KEY` doit faire 64 caractères hexadécimaux, les secrets JWT au moins 32 caractères et être différents l'un de l'autre.

## Déploiement Docker

```bash
./scripts/deploy-production.sh                          # HTTP
DOMAIN=finance.exemple.fr ./scripts/deploy-production.sh # HTTPS automatique (Let's Encrypt)
```

Tout est automatique : secrets, sauvegarde avant mise à jour, build, migrations, HTTPS (certificat obtenu et renouvelé par Caddy), sauvegardes quotidiennes (service `backup`, rétention 30 jours) et vérification finale.

Le script crée `.env.docker` avec des secrets forts à la première installation. Il sauvegarde la base avant chaque mise à jour et ne modifie jamais `ENCRYPTION_KEY`. **Conservez une copie de `.env.docker` hors du serveur.**

Seul nginx est exposé (port `HTTP_PORT`, 80 par défaut). MongoDB et l'API restent sur le réseau Docker interne. Voir [docs/DEPLOIEMENT.md](docs/DEPLOIEMENT.md) pour HTTPS, les sauvegardes et la mise à jour depuis une ancienne version.

## Commandes

| Commande | Effet |
|---|---|
| `npm test` (racine) | Tests backend + frontend |
| `cd backend && npm test` | Tests d'intégration API (télécharge MongoDB au premier lancement) |
| `cd frontend && npm test` | Tests frontend (Vitest) ; `npm run test:watch` en continu |
| `cd backend && npm run lint` / `cd frontend && npm run lint` | ESLint |
| `cd frontend && npm run build` | Build de production dans `frontend/dist` |
| `cd backend && npm run crypto:status` | Diagnostic du chiffrement (lecture seule) : tout champ sensible doit être au format v2 |
| `./scripts/backup-mongodb.sh` / `./scripts/restore-mongodb.sh <fichier>` | Sauvegarde immédiate / restauration (les sauvegardes quotidiennes sont automatiques) |
| `./scripts/health-check.sh` | État des services |

## Structure

```
backend/
  app.js            Application Express (testable, sans écoute de port)
  server.js         Démarrage : validation de la config, connexion Mongo, arrêt propre
  config/           Logger winston, connexion MongoDB, validation des variables d'env
  middleware/       Authentification JWT, rate limiting, validation des ObjectId
  models/           Modèles Mongoose (chiffrement dans les hooks pre('save'))
  routes/           Routes REST (validation Joi en liste blanche)
  utils/            Chiffrement AES-256-GCM, schémas Joi
  migrations/       Migrations de données automatiques au démarrage (exécution unique)
  scripts/          Exécution manuelle de la migration (diagnostic)
  tests/            Tests d'intégration
frontend/src/
  App.jsx           Racine : mise en page, navigation, modale d'export
  hooks/            useFinanceData : chargement API, état, persistance (debounce des éditions inline)
  views/            Vues : tableau de bord, transactions (+ import CSV, édition), catégories, enveloppes, simulateurs
  lib/              Logique pure testée : formats, parsing, calculs financiers, reducer, export CSV
  components/       Composants UI génériques (ui.jsx) et écrans bourse, biens, récurrents, connexion
  services/api.js   Client axios (refresh automatique single-flight)
  __tests__/        Tests Vitest (unitaires, caractérisation de l'app, non-régression)
docs/               Déploiement ; archive/ = anciens documents de travail
```

## API

Toutes les routes sauf `/api/auth/*` exigent `Authorization: Bearer <accessToken>`.

| Route | Méthodes |
|---|---|
| `/api/auth/register`, `/login`, `/refresh`, `/logout` | POST |
| `/api/auth/me` | GET |
| `/api/transactions` | GET (`limit` ≤ 1000, `offset`, `search`, `category`, `startDate`, `endDate`), POST |
| `/api/transactions/batch` | POST (import CSV, 1000 lignes max) |
| `/api/transactions/stats` | GET |
| `/api/transactions/:id` | PUT, DELETE |
| `/api/categories`, `/api/envelopes`, `/api/assets`, `/api/recurring`, `/api/stocks` | GET, POST ; `/:id` PUT, DELETE |
| `/api/recurring/summary/all`, `/api/stocks/portfolio/summary` | GET |
| `/api/stocks/prices/update` | POST `{ updates: { SYMBOLE: prix } }` |
| `/api/settings` | GET, PUT |
| `/health` | GET (inclut l'état de MongoDB, 503 si déconnecté) |

## Sécurité : points clés

- **Chiffrement par utilisateur** ([docs/CHIFFREMENT.md](docs/CHIFFREMENT.md)) :
  - chaque compte a sa propre clé AES-256, protégée par la clé maîtresse `ENCRYPTION_KEY` ;
  - montants, libellés, noms, e-mails et notes sont chiffrés en AES-256-GCM, liés à leur contexte (utilisateur, document, champ) : une valeur déplacée ou altérée en base est rejetée ;
  - rotation de la clé maîtresse sans rechiffrer les données ;
  - algorithmes symétriques résistants au quantique, HTTPS avec échange de clés post-quantique hybride (X25519MLKEM768).
  **Conservez `ENCRYPTION_KEY`** : sans elle, les données sont perdues.
- L'access token (15 min) reste en mémoire : il n'est jamais écrit dans `localStorage`. Le refresh token vit dans un cookie httpOnly et est stocké haché (SHA-256) en base. Il change à chaque renouvellement (rotation par famille, atomique). La réutilisation d'un ancien token révoque la session ; deux onglets simultanés sont tolérés 30 s.
- Les entrées sont validées par Joi en liste blanche : `userId` et les champs inconnus sont ignorés.

## Licence

MIT
