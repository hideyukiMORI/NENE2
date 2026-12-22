# Guide d'installation locale

Ce guide explique comment configurer NENE2 localement, depuis un clone vierge jusqu'à une API fonctionnelle.

## Prérequis

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (ou Docker Engine + plugin Compose)
- Git

Il n'est pas nécessaire d'installer PHP ou MySQL sur l'hôte : toutes les dépendances d'exécution du backend fonctionnent dans Docker. Node.js n'est requis sur l'hôte que pour la configuration facultative du frontend.

## 1. Cloner et configurer

```bash
git clone https://github.com/hideyukiMORI/NENE2.git
cd NENE2
cp .env.example .env
```

Ouvrez `.env` et ajustez les valeurs si nécessaire. Les valeurs par défaut fonctionnent pour le développement local sans modification.

Variables d'environnement principales :

| Variable | Défaut | Utilité |
|---|---|---|
| `APP_ENV` | `local` | Environnement d'exécution |
| `NENE2_MACHINE_API_KEY` | *(vide)* | Laisser vide pour désactiver l'authentification des clients machine en développement local |
| `DB_ADAPTER` | `mysql` | `sqlite` ou `mysql` |
| `DB_HOST` | `127.0.0.1` | Valeur par défaut côté hôte ; définissez-la à `mysql` (le nom du service Docker Compose) pour atteindre MySQL depuis le conteneur `app` |

## 2. Construire et installer

```bash
docker compose build
docker compose run --rm app composer install
```

## 3. Lancer les vérifications backend

```bash
docker compose run --rm app composer check
```

Cette commande exécute PHPUnit, PHPStan, PHP-CS-Fixer, la validation OpenAPI, la validation du catalogue MCP, le contrôle de conformité et le contrôle de version en séquence. Tout doit passer sur un clone propre.

## 4. Démarrer le serveur web

```bash
docker compose up -d app
```

Vérifiez qu'il fonctionne :

```bash
curl -i http://localhost:8200/health
```

Réponse attendue :

```json
{"status":"ok","service":"NENE2"}
```

Autres endpoints locaux utiles :

| URL | Description |
|---|---|
| `http://localhost:8200/` | Informations sur le framework |
| `http://localhost:8200/health` | Contrôle d'état (health check) |
| `http://localhost:8200/examples/ping` | Exemple ping |
| `http://localhost:8200/examples/notes/{id}` | Note par ID (nécessite une base de données) |
| `http://localhost:8200/openapi.php` | YAML OpenAPI brut |
| `http://localhost:8200/docs/` | Interface Swagger |

## 5. Arrêter le serveur

```bash
docker compose down
```

## Optionnel : Configuration de la base de données MySQL

La suite de tests par défaut utilise SQLite en mémoire (voir `docs/development/docker.md` pour la comparaison entre SQLite et MySQL). Pour vérifier l'adaptateur MySQL ou exécuter des smoke tests sur les opérations d'écriture avec un vrai service de base de données, lancez :

```bash
docker compose up -d mysql
docker compose run --rm app composer migrations:migrate
docker compose run --rm app composer test:database:mysql
```

## Optionnel : Authentification des clients machine

L'endpoint `/machine/health` nécessite une clé API. Pour le tester localement :

1. Définir `NENE2_MACHINE_API_KEY=local-dev-key` dans `.env`.
2. Redémarrer le service app : `docker compose up -d app`
3. Appeler l'endpoint protégé :

```bash
curl -i -H 'X-NENE2-API-Key: local-dev-key' http://localhost:8200/machine/health
```

Voir `docs/development/machine-client-smoke.md` pour le workflow complet de smoke test des clients machine.

## Optionnel : Configuration du frontend

```bash
npm install --prefix frontend
npm run dev --prefix frontend
```

Le serveur de développement frontend relaie les appels d'API vers le conteneur `app`. Voir `docs/development/frontend-integration.md`.

## Optionnel : Serveur MCP local

```bash
docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://app app php tools/local-mcp-server.php
```

Voir `docs/integrations/local-mcp-server.md` pour la configuration du client MCP.

## Optionnel : Vérifier le Request ID dans les logs

Chaque requête reçoit un `X-Request-Id`, renvoyé dans l'en-tête de réponse et ajouté à chaque enregistrement Monolog sous `extra.request_id`. Pour vérifier que cela fonctionne :

1. Démarrer l'app : `docker compose up -d app`
2. Envoyer une requête :
   ```bash
   curl -i http://localhost:8200/health
   # Chercher X-Request-Id dans les en-têtes de réponse
   ```
3. Observer la sortie de log structurée :
   ```bash
   docker compose logs app
   # Chaque ligne JSON inclut "extra":{"request_id":"<id>"}
   ```

Vous pouvez aussi fournir votre propre ID :
```bash
curl -i -H 'X-Request-Id: my-trace-id' http://localhost:8200/health
```

## Dépannage

**`composer check` échoue sur un clone propre**
Exécutez d'abord `docker compose run --rm app composer install`. Le répertoire `vendor/` n'est pas versionné.

**Le port 8200 est déjà utilisé**
Arrêtez ce qui l'utilise, ou changez la correspondance de port dans `compose.yaml` :
```yaml
ports:
  - "8201:80"   # utiliser 8201 à la place
```

**Connexion MySQL refusée pendant les migrations**
Le conteneur `mysql` prend quelques secondes pour être prêt après `docker compose up -d mysql`. Attendez un moment et réessayez.

**La valeur par défaut de `DB_HOST` est `127.0.0.1`, mais la connexion est refusée dans Docker**
`.env.example` définit `DB_HOST=127.0.0.1` pour les exécutions côté hôte. Dans le conteneur `app`, `compose.yaml` n'injecte `DB_HOST=mysql` que si `.env` ne définit pas `DB_HOST` — vérifiez que votre `.env` ne rétablit pas `127.0.0.1` lorsque vous utilisez `docker compose up`.
