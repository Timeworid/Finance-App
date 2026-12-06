# Déploiement de FinancePilot

## 1. Docker Compose (recommandé) — une seule commande

```bash
./scripts/deploy-production.sh
# ou, avec votre domaine :
FRONTEND_URL=https://finance.exemple.fr ./scripts/deploy-production.sh
```

Le script fait **tout automatiquement**, à l'installation comme à chaque mise à jour :

| Étape | Comportement |
|---|---|
| Configuration | Crée `.env.docker` (permissions 600) avec des secrets aléatoires forts s'il n'existe pas. Il régénère les secrets JWT absents, faibles ou identiques (seul effet : une reconnexion). |
| Clé de chiffrement | Générée **uniquement** pour une installation neuve et **jamais modifiée** ensuite. Si elle est absente ou invalide alors que des données existent, le déploiement s'arrête sans rien changer. |
| Sauvegarde | Si une base existe, elle est sauvegardée dans `./backups` **avant** toute mise à jour. En cas d'échec de la sauvegarde, le déploiement s'arrête. |
| Build et démarrage | Build des images, démarrage, attente des healthchecks. |
| Migrations | Exécutées par le backend au démarrage, **une seule fois** chacune (marqueurs dans la collection `_migrations`) : re-chiffrement des données historiques en clair, suppression de l'ancien index TTL dangereux. |
| Vérification | Frontend et chaîne nginx → API → MongoDB testés. |

`./scripts/deploy-production.sh --prepare-only` prépare et vérifie la configuration sans déployer.

> ⚠️ **Conservez une copie de `.env.docker` hors du serveur.** Il contient `ENCRYPTION_KEY` : sans elle, les données (et leurs sauvegardes) sont illisibles. Si `.env.docker` est absent alors que des données existent, le script refuse de générer de nouveaux secrets et demande de restaurer le fichier d'origine.

Architecture :

```
navigateur ──HTTP_PORT──▶ nginx (frontend) ──/api──▶ backend:5000 ──▶ mongodb:27017
                          seul service exposé        réseau Docker interne uniquement
```

- Le backend se connecte avec le compte `financepilot_user` (droits `readWrite` sur la base `financepilot`), pas avec le compte root.
- Le compte applicatif est créé par `mongo-init.js` **au premier démarrage uniquement**, quand le volume est vide. Si vous changez `MONGO_APP_PASSWORD` ensuite, mettez à jour l'utilisateur à la main dans Mongo.

### Variables (`.env.docker`)

| Variable | Rôle |
|---|---|
| `MONGO_ROOT_PASSWORD`, `MONGO_APP_PASSWORD` | Mots de passe MongoDB (obligatoires) |
| `JWT_SECRET`, `JWT_REFRESH_SECRET` | Secrets JWT, ≥ 32 caractères, différents (obligatoires) |
| `ENCRYPTION_KEY` | Clé AES-256 de 64 caractères hexadécimaux (obligatoire, **ne jamais la changer**) |
| `FRONTEND_URL` | Origine publique exacte (ex. `https://finance.mondomaine.fr`), utilisée par le contrôle CORS |
| `HTTP_PORT` | Port publié par nginx (80 par défaut) |
| `FORCE_HTTPS` | `true` si un proxy TLS en amont transmet `X-Forwarded-Proto: https` |
| `COOKIE_SECURE` | `true` par défaut ; `false` seulement pour un accès HTTP sans TLS via une IP ou un domaine |

## 2. HTTPS automatique

```bash
DOMAIN=finance.exemple.fr ./scripts/deploy-production.sh
```

Prérequis : le nom de domaine pointe vers le serveur (enregistrement DNS A/AAAA) et les ports **80 et 443** sont ouverts.

Le script active alors le service **Caddy** (profil `https`), qui :
- obtient le certificat **Let's Encrypt** et le **renouvelle automatiquement** ;
- redirige HTTP → HTTPS et ajoute l'en-tête **HSTS** ; il sert aussi HTTP/2 et HTTP/3 ;
- relaie vers nginx, qui n'écoute plus que sur `127.0.0.1:8080`.

Le reste est réglé automatiquement :
- `FRONTEND_URL=https://DOMAIN` (contrôle CORS) ;
- `TRUST_PROXY=2` (Caddy puis nginx), pour que le backend voie l'IP réelle des clients ;
- vérification HTTPS en fin de déploiement.

Le domaine est mémorisé dans `.env.docker` : les déploiements suivants n'ont pas besoin de le repréciser. Pour revenir en HTTP simple : `DOMAIN= ./scripts/deploy-production.sh` (Caddy est arrêté, le port 80 est rétabli). Les certificats sont conservés dans le volume `caddy_data`.

## 3. Mise à jour depuis une version antérieure (avant novembre 2026)

Relancez simplement `./scripts/deploy-production.sh` : tout est automatique.

- **Sauvegarde** : faite avant la mise à jour.
- **Chiffrement v2** (clé par utilisateur, e-mails chiffrés, liaison au contexte) : la migration `encryption-v2` convertit toutes les données au premier démarrage, y compris les valeurs historiques en clair. Voir [CHIFFREMENT.md](CHIFFREMENT.md).
- **Index TTL dangereux** (`refreshTokens.createdAt_1`, qui supprimait des comptes) : supprimé au démarrage.
- **Secrets JWT faibles** : régénérés. `ENCRYPTION_KEY` est conservée.
- **Sessions** : chaque utilisateur se reconnecte une fois, rien à faire.

Pour vérifier : `docker compose exec backend node scripts/encryption-status.js`. Rotation de la clé maîtresse : [CHIFFREMENT.md](CHIFFREMENT.md#rotation-de-la-clé-maîtresse).

## 4. Sauvegardes (automatiques)

Le service **`backup`** (démarré avec le reste de l'application) sauvegarde la base :
- **tous les jours** à `BACKUP_TIME` (défaut `03:00`, fuseau `TZ`, défaut `Europe/Paris`) ;
- **au démarrage**, si la dernière sauvegarde réussie a plus de 24 h (serveur éteint, première installation) ;
- **avant chaque déploiement**, via le script de déploiement.

Fonctionnement :
- les archives `./backups/financepilot-AAAAMMJJ_HHMMSS.archive.gz` sont écrites de façon atomique, en permissions 600 ;
- celles de plus de `BACKUP_RETENTION_DAYS` jours (défaut 30) sont supprimées ;
- en cas d'échec, 4 nouvelles tentatives sont faites à 15 min d'intervalle ;
- le service passe **unhealthy** si aucune sauvegarde n'a réussi depuis 26 h (`docker compose ps`).

```bash
./scripts/backup-mongodb.sh                                  # sauvegarde immédiate
./scripts/restore-mongodb.sh backups/<fichier>.archive.gz    # restauration (sauvegarde de sécurité avant)
```

> ⚠️ Copiez régulièrement `./backups` **hors du serveur** (rsync, stockage objet…), avec `.env.docker` conservé séparément : une sauvegarde sans `ENCRYPTION_KEY` est inutilisable.

## 5. Supervision

- `GET /health` sur le backend renvoie 503 si MongoDB est déconnecté (utilisé par le healthcheck Docker).
- Les logs backend sont en JSON, avec rotation quotidienne dans le volume `backend_logs`. Ils ne contiennent ni corps de requête, ni montant, ni mot de passe.
- `./scripts/health-check.sh` vérifie les services, les containers, le disque et les statistiques Mongo.
