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

COPY public_html/ public_html/
COPY src/         src/
COPY config/      config/
COPY templates/   templates/
COPY --from=vendor /app/vendor vendor/
COPY composer.json composer.lock ./

EXPOSE 80
```

Construisez et poussez l'image :

```bash
docker build -f docker/php/Dockerfile.prod -t my-app:latest .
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
| `DB_HOST` | Le nom d'hôte de votre base de données managée |
| `DB_PASSWORD` | Depuis le gestionnaire de secrets — ne jamais coder en dur |
| `NENE2_MACHINE_API_KEY` | Depuis le gestionnaire de secrets — ne jamais coder en dur |

---

## 3. Placer un proxy inverse en amont

Le conteneur Apache de NENE2 n'est pas conçu pour être exposé directement à Internet. Placez Nginx, Caddy ou un équilibreur de charge cloud en amont.

### Exemple Nginx

```nginx
server {
    listen 443 ssl http2;
    server_name api.example.com;

    location / {
        proxy_pass         http://127.0.0.1:8080;
        proxy_set_header   Host              $host;
        proxy_set_header   X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header   X-Forwarded-Proto $scheme;
    }
}
```

### Exemple Caddy

```caddyfile
api.example.com {
    reverse_proxy localhost:8080
}
```

---

## 4. Authentification JWT en production

> **Avertissement** : `LocalBearerTokenVerifier` (l'implémentation HMAC-HS256 intégrée) est destiné
> **au développement local et aux tests uniquement**. Il n'utilise aucune bibliothèque externe et
> ne dispose pas du durcissement de sécurité requis pour la validation JWT en production (rotation
> des clés, clés asymétriques RS256, révocation, tolérance au décalage d'horloge au-delà des
> simples vérifications `exp`/`nbf`, etc.).
>
> Avant de déployer une application utilisant l'authentification Bearer JWT :
>
> 1. Implémentez `TokenVerifierInterface` et `TokenIssuerInterface` avec une bibliothèque de
>    qualité production telle que [`firebase/php-jwt`](https://github.com/firebase/php-jwt) ou
>    [`lcobuzi/jwt`](https://github.com/lcobuzi/jwt).
> 2. Utilisez des clés asymétriques (RS256 ou ES256) pour que l'API puisse vérifier les jetons sans
>    détenir la clé de signature.
> 3. Gardez `NENE2_LOCAL_JWT_SECRET` hors de votre environnement de production — il ne doit
>    apparaître que dans les fichiers `.env` de développement.
>
> Voir [ADR 0008](../adr/0008-jwt-authentication.md) pour la justification complète.

---

## 5. Liste de contrôle de sécurité production

- [ ] `APP_ENV=production` — désactive les détails d'erreur de développement
- [ ] `APP_DEBUG=false` — supprime les traces de pile dans les réponses HTTP
- [ ] Identifiants de base de données depuis un gestionnaire de secrets, et non depuis un `.env` dans l'image
- [ ] `NENE2_MACHINE_API_KEY` est une valeur aléatoire forte (≥ 32 caractères)
- [ ] JWT : `LocalBearerTokenVerifier` remplacé par une bibliothèque de production (voir §4 ci-dessus)
- [ ] `NENE2_LOCAL_JWT_SECRET` n'est **pas** défini en production
- [ ] Port du conteneur lié à l'adresse de bouclage (`127.0.0.1:8080`) ou à un réseau privé, pas à `0.0.0.0`
- [ ] TLS terminé au niveau du proxy inverse

---

## 6. Vérifier après déploiement

```bash
curl -fsS https://api.example.com/health
curl -fsS -H 'X-NENE2-API-Key: <key>' https://api.example.com/machine/health
```

---

## 7. URIs de type Problem Details

Les réponses d'erreur de NENE2 contiennent un URI de type de la forme `https://nene2.dev/problems/...`, sur le domaine officiel du framework. Les pages des types d'erreurs intégrés se résolvent automatiquement sur ce domaine — aucune configuration requise pour l'ensemble d'erreurs standard.

Si votre projet définit des **types de problèmes personnalisés** (ex. `payment-failed`) et que vous souhaitez que ces URI se résolvent sur votre propre domaine, définissez `PROBLEM_DETAILS_BASE_URL` dans `.env` :

```ini
PROBLEM_DETAILS_BASE_URL=https://problems.example.com/
```
