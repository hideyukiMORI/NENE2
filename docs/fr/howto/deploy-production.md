# Déployer en production

Ce guide couvre les étapes minimales pour exécuter une application basée sur NENE2 en production : construction d'une image de production, gestion sécurisée des variables d'environnement, et mise en place d'un proxy inverse.

**Prérequis** : Votre application fonctionne localement avec `docker compose up -d app`.

---

## 1. Construire une image Docker de production

L'image de développement monte le répertoire source et inclut les outils de développement. Pour la production, construisez une image autonome avec uniquement les dépendances d'exécution.

Créez `docker/php/Dockerfile.prod` :

```dockerfile
# Étape 1 — installation des dépendances
FROM composer:2 AS vendor
WORKDIR /app
COPY composer.json composer.lock ./
RUN composer install \
    --no-dev \
    --no-interaction \
    --no-progress \
    --optimize-autoloader \
    --prefer-dist

# Étape 2 — image d'exécution
FROM php:8.4-apache AS runtime

RUN apt-get update \
    && apt-get install -y --no-install-recommends unzip \
    && docker-php-ext-install pdo_mysql \
    && rm -rf /var/lib/apt/lists/* \
    && a2enmod rewrite \
    && printf '<Directory /var/www/html/public_html>\n    AllowOverride All\n    Require all granted\n</Directory>\n' \
       > /etc/apache2/conf-available/nene2.conf \
    && a2enconf nene2 \
    && sed -ri -e 's!/var/www/html!/var/www/html/public_html!g' /etc/apache2/sites-available/*.conf \
    && sed -ri -e 's!/var/www/!/var/www/html/public_html!g' /etc/apache2/apache2.conf

WORKDIR /var/www/html

# Copie du code source de l'application
COPY public_html/ public_html/
COPY src/         src/
COPY config/      config/
COPY templates/   templates/

# Copie du vendor de production depuis l'étape 1
COPY --from=vendor /app/vendor vendor/

# Copie des fichiers composer (nécessaires à l'autoloader)
COPY composer.json composer.lock ./

EXPOSE 80
```

Construisez et poussez l'image :

```bash
docker build -f docker/php/Dockerfile.prod -t my-registry/my-app:latest .
docker push my-registry/my-app:latest
```

---

## 2. Gérer les variables d'environnement de façon sécurisée

N'incluez jamais de fichier `.env` dans une image de production. Injectez les variables d'environnement via la gestion des secrets de votre plateforme.

### Variables requises

| Variable | Valeur de production |
|----------|---------------------|
| `APP_ENV` | `production` |
| `APP_DEBUG` | `false` |
| `DB_ADAPTER` | `mysql` |
| `DB_HOST` | Le nom d'hôte de votre base de données managée |
| `DB_PORT` | `3306` |
| `DB_NAME` | Le nom de votre base de données |
| `DB_USER` | Le nom d'utilisateur de votre base de données |
| `DB_PASSWORD` | Depuis le gestionnaire de secrets — ne jamais coder en dur |
| `NENE2_MACHINE_API_KEY` | Depuis le gestionnaire de secrets — ne jamais coder en dur |

### Exemple : Docker Compose avec un fichier de secrets

```yaml
# compose.prod.yaml
services:
  app:
    image: my-registry/my-app:latest
    env_file:
      - .env.production     # non commité — injecté par la CI/CD ou le gestionnaire de secrets
    ports:
      - "127.0.0.1:8080:80"   # lié uniquement à l'adresse de bouclage — Nginx en amont
    restart: unless-stopped
```

```bash
# .env.production (sur le serveur, pas dans git)
APP_ENV=production
APP_DEBUG=false
DB_ADAPTER=mysql
DB_HOST=db.internal
DB_PORT=3306
DB_NAME=myapp
DB_USER=myapp
DB_PASSWORD=<from secret manager>
NENE2_MACHINE_API_KEY=<from secret manager>
```

### Injection selon la plateforme

| Plateforme | Méthode |
|----------|--------|
| Docker Swarm | `docker secret create` + `secrets:` dans compose |
| Kubernetes | Ressource `Secret` + `envFrom` |
| AWS ECS | Secrets de la définition de tâche depuis Parameter Store / Secrets Manager |
| Railway / Render / Fly.io | Paramètres de variables d'environnement dans le tableau de bord |

---

## 3. Placer un proxy inverse en amont

Le conteneur Apache de NENE2 n'est pas conçu pour être exposé directement à Internet. Placez Nginx, Caddy ou un équilibreur de charge cloud en amont.

### Exemple Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name api.example.com;

    ssl_certificate     /etc/ssl/certs/api.example.com.crt;
    ssl_certificate_key /etc/ssl/private/api.example.com.key;

    location / {
        proxy_pass         http://127.0.0.1:8080;
        proxy_set_header   Host              $host;
        proxy_set_header   X-Real-IP         $remote_addr;
        proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto $scheme;
        proxy_read_timeout 30s;
    }
}

server {
    listen 80;
    server_name api.example.com;
    return 301 https://$host$request_uri;
}
```

### Exemple Caddy

```caddyfile
api.example.com {
    reverse_proxy localhost:8080
}
```

Caddy provisionne automatiquement les certificats TLS via Let's Encrypt.

---

## 4. Authentification JWT en production

> **Avertissement** : `LocalBearerTokenVerifier` (l'implémentation HS256 intégrée) est destiné
> **au développement local et aux tests uniquement**. Il n'utilise aucune bibliothèque externe et
> ne dispose pas du durcissement de sécurité requis pour la validation JWT en production (rotation
> des clés, clés asymétriques RS256, révocation, tolérance au décalage d'horloge au-delà des
> simples vérifications `exp`/`nbf`, etc.).
>
> Avant de déployer une application utilisant l'authentification Bearer JWT :
>
> 1. Implémentez `TokenVerifierInterface` et `TokenIssuerInterface` avec une bibliothèque de
>    qualité production telle que [`firebase/php-jwt`](https://github.com/firebase/php-jwt) ou
>    [`lcobucci/jwt`](https://github.com/lcobucci/jwt).
> 2. Utilisez des clés asymétriques (RS256 ou ES256) pour que l'API puisse vérifier les jetons sans
>    détenir la clé de signature.
> 3. Gardez `NENE2_LOCAL_JWT_SECRET` hors de votre environnement de production — il ne doit
>    apparaître que dans les fichiers `.env` de développement.
>
> Voir [ADR 0008](../../adr/0008-jwt-authentication.md) pour la justification complète.

---

## 5. Liste de contrôle de sécurité pour la production

Avant d'accepter du trafic, vérifiez :

- [ ] `APP_ENV=production` — désactive les détails d'erreur de développement
- [ ] `APP_DEBUG=false` — supprime les traces de pile dans les réponses HTTP
- [ ] Identifiants de base de données depuis un gestionnaire de secrets, et non depuis un `.env` dans l'image
- [ ] `NENE2_MACHINE_API_KEY` est une valeur aléatoire forte (≥ 32 caractères)
- [ ] JWT : `LocalBearerTokenVerifier` remplacé par une bibliothèque de production (voir §4 ci-dessus)
- [ ] `NENE2_LOCAL_JWT_SECRET` n'est **pas** défini en production
- [ ] Port du conteneur lié à l'adresse de bouclage (`127.0.0.1:8080`) ou à un réseau privé, pas à `0.0.0.0`
- [ ] TLS terminé au niveau du proxy inverse
- [ ] En-têtes `X-Forwarded-For` / `X-Real-IP` définis uniquement par le proxy
- [ ] `ServerTokens` d'Apache réglé sur `Prod` et `ServerSignature` sur `Off` (à ajouter à `Dockerfile.prod`)

---

## 6. Vérifier après déploiement

```bash
# Health check
curl -fsS https://api.example.com/health

# Smoke check du client machine
curl -fsS -H 'X-NENE2-API-Key: <key>' https://api.example.com/machine/health
```

Réponse attendue de `/health` :

```json
{ "status": "ok", "service": "NENE2" }
```

---

## 7. URIs de type Problem Details

Les réponses d'erreur de NENE2 contiennent une URI `type` telle que :

```
https://nene2.dev/problems/validation-failed
```

`nene2.dev` est le domaine enregistré du framework NENE2. Les pages des types d'erreurs intégrés se résolvent automatiquement sur ce domaine — aucune configuration requise pour l'ensemble d'erreurs standard.

Si votre projet définit des **types de problèmes personnalisés** (ex. `payment-failed`) et que vous souhaitez que ces URI se résolvent sur votre propre domaine, définissez `PROBLEM_DETAILS_BASE_URL` dans `.env` :

```ini
PROBLEM_DETAILS_BASE_URL=https://problems.example.com/
```

L'URI `type` doit rester stable. La modifier après le lancement casse les clients qui choisissent leur traitement d'après la valeur de `type`.

---

## Pour aller plus loin

- [Tutoriel : Votre première API](../tutorial/first-api.md)
- [How-to : Ajouter un endpoint avec base de données](add-database-endpoint.md)
- [Développement : Guide d'installation](../development/setup.md)
- [Explication : Pourquoi Problem Details ?](../explanation/why-problem-details.md)
