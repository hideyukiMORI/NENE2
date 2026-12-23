# In Produktion deployen

Diese Anleitung beschreibt die Mindestschritte für den Betrieb einer NENE2-basierten Anwendung in der Produktion: Erstellen eines Produktions-Images, sichere Verwaltung von Umgebungsvariablen und Vorschalten eines Reverse-Proxys.

**Voraussetzung**: Ihre Anwendung funktioniert lokal mit `docker compose up -d app`.

---

## 1. Produktions-Docker-Image erstellen

Das Entwicklungs-Image mountet das Quellverzeichnis und enthält Entwicklungswerkzeuge. Für die Produktion erstellen Sie ein eigenständiges Image mit nur den Runtime-Abhängigkeiten.

Erstellen Sie `docker/php/Dockerfile.prod`:

```dockerfile
# Stage 1 — Abhängigkeiten installieren
FROM composer:2 AS vendor
WORKDIR /app
COPY composer.json composer.lock ./
RUN composer install \
    --no-dev \
    --no-interaction \
    --no-progress \
    --optimize-autoloader \
    --prefer-dist

# Stage 2 — Runtime-Image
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

# Anwendungsquellcode kopieren
COPY public_html/ public_html/
COPY src/         src/
COPY config/      config/
COPY templates/   templates/

# Produktions-Vendor aus Stage 1 kopieren
COPY --from=vendor /app/vendor vendor/

# Composer-Dateien kopieren (für den Autoloader erforderlich)
COPY composer.json composer.lock ./

EXPOSE 80
```

Erstellen und pushen:

```bash
docker build -f docker/php/Dockerfile.prod -t my-registry/my-app:latest .
docker push my-registry/my-app:latest
```

---

## 2. Umgebungsvariablen sicher verwalten

Fügen Sie niemals eine `.env`-Datei in ein Produktions-Image ein. Injizieren Sie Umgebungsvariablen über das Secret-Management Ihrer Plattform.

### Erforderliche Variablen

| Variable | Produktionswert |
|----------|----------------|
| `APP_ENV` | `production` |
| `APP_DEBUG` | `false` |
| `DB_ADAPTER` | `mysql` |
| `DB_HOST` | Hostname Ihrer verwalteten Datenbank |
| `DB_PORT` | `3306` |
| `DB_NAME` | Ihr Datenbankname |
| `DB_USER` | Ihr Datenbankbenutzer |
| `DB_PASSWORD` | Aus dem Secret Store — niemals hartcodieren |
| `NENE2_MACHINE_API_KEY` | Aus dem Secret Store — niemals hartcodieren |

### Beispiel: Docker Compose mit Secrets-Datei

```yaml
# compose.prod.yaml
services:
  app:
    image: my-registry/my-app:latest
    env_file:
      - .env.production     # nicht committet — von CI/CD oder Secret-Manager injiziert
    ports:
      - "127.0.0.1:8080:80"   # nur an Loopback binden — Nginx davor
    restart: unless-stopped
```

```bash
# .env.production (auf dem Server, nicht in Git)
APP_ENV=production
APP_DEBUG=false
DB_ADAPTER=mysql
DB_HOST=db.internal
DB_PORT=3306
DB_NAME=myapp
DB_USER=myapp
DB_PASSWORD=<aus dem Secret-Manager>
NENE2_MACHINE_API_KEY=<aus dem Secret-Manager>
```

### Plattformspezifische Injektion

| Plattform | Methode |
|----------|--------|
| Docker Swarm | `docker secret create` + `secrets:` in Compose |
| Kubernetes | `Secret`-Ressource + `envFrom` |
| AWS ECS | Secrets in der Task-Definition aus Parameter Store / Secrets Manager |
| Railway / Render / Fly.io | Einstellungen für Umgebungsvariablen im Dashboard |

---

## 3. Reverse-Proxy vorschalten

Der NENE2-Apache-Container ist nicht dafür ausgelegt, direkt dem Internet ausgesetzt zu sein. Schalten Sie Nginx, Caddy oder einen Cloud-Load-Balancer vor.

### Nginx-Beispiel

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

### Caddy-Beispiel

```caddyfile
api.example.com {
    reverse_proxy localhost:8080
}
```

Caddy stellt TLS-Zertifikate automatisch über Let's Encrypt bereit.

---

## 4. JWT-Authentifizierung in Produktion

> **Warnung**: `LocalBearerTokenVerifier` (die eingebaute HS256-Implementierung) ist
> **ausschließlich für lokale Entwicklung und Tests** gedacht. Sie verwendet keine externe
> Bibliothek und besitzt nicht die für die produktive JWT-Validierung erforderliche
> Sicherheitshärtung (Schlüsselrotation, asymmetrische RS256-Schlüssel, Widerruf, Toleranz
> gegenüber Uhrenabweichungen über die einfachen `exp`/`nbf`-Prüfungen hinaus usw.).
>
> Bevor Sie eine Anwendung mit Bearer-JWT-Authentifizierung deployen:
>
> 1. Implementieren Sie `TokenVerifierInterface` und `TokenIssuerInterface` mit einer
>    produktionstauglichen Bibliothek wie [`firebase/php-jwt`](https://github.com/firebase/php-jwt)
>    oder [`lcobucci/jwt`](https://github.com/lcobucci/jwt).
> 2. Verwenden Sie asymmetrische Schlüssel (RS256 oder ES256), damit die API Token verifizieren
>    kann, ohne den Signaturschlüssel zu besitzen.
> 3. Halten Sie `NENE2_LOCAL_JWT_SECRET` aus Ihrer Produktionsumgebung heraus — die Variable gehört nur in
>    `.env`-Dateien für die Entwicklung.
>
> Die vollständige Begründung finden Sie in [ADR 0008](../../adr/0008-jwt-authentication.md).

---

## 5. Produktions-Sicherheits-Checkliste

Prüfen Sie, bevor Sie Traffic annehmen:

- [ ] `APP_ENV=production` — deaktiviert Entwicklungs-Fehlerdetails
- [ ] `APP_DEBUG=false` — unterdrückt Stack-Traces in HTTP-Antworten
- [ ] Datenbank-Zugangsdaten stammen aus einem Secret Store, nicht aus einer `.env` im Image
- [ ] `NENE2_MACHINE_API_KEY` ist ein starker Zufallswert (≥ 32 Zeichen)
- [ ] JWT: `LocalBearerTokenVerifier` durch eine Produktionsbibliothek ersetzt (siehe §4 oben)
- [ ] `NENE2_LOCAL_JWT_SECRET` ist in Produktion **nicht** gesetzt
- [ ] Container-Port nur an Loopback (`127.0.0.1:8080`) oder ein privates Netzwerk gebunden, nicht an `0.0.0.0`
- [ ] TLS am Reverse-Proxy terminiert
- [ ] Die Header `X-Forwarded-For` / `X-Real-IP` werden ausschließlich vom Proxy gesetzt
- [ ] Apache `ServerTokens` ist auf `Prod` und `ServerSignature` auf `Off` gesetzt (in `Dockerfile.prod` ergänzen)

---

## 6. Nach dem Deployment verifizieren

```bash
# Health Check
curl -fsS https://api.example.com/health

# Smoke-Check für Machine-Clients
curl -fsS -H 'X-NENE2-API-Key: <key>' https://api.example.com/machine/health
```

Erwartete Antwort von `/health`:

```json
{ "status": "ok", "service": "NENE2" }
```

---

## 7. Typ-URIs für Problem Details

NENE2-Fehlerantworten enthalten eine `type`-URI wie:

```
https://nene2.dev/problems/validation-failed
```

`nene2.dev` ist die registrierte Domain des NENE2-Frameworks. Die eingebauten Fehlertyp-Seiten sind dort ohne weiteres Zutun erreichbar — für die Standardfehlertypen ist keine Konfiguration erforderlich.

Wenn Ihr Projekt **eigene Problemtypen** definiert (z.B. `payment-failed`) und diese URIs unter Ihrer eigenen Domain auflösen sollen, setzen Sie `PROBLEM_DETAILS_BASE_URL` in `.env`:

```ini
PROBLEM_DETAILS_BASE_URL=https://problems.example.com/
```

Die `type`-URI sollte stabil sein. Wird sie nach dem Start geändert, funktionieren Clients nicht mehr, die anhand des `type`-Werts verzweigen.

---

## Weiterführende Dokumentation

- [Tutorial: Ihre erste API](../tutorial/first-api.md)
- [HOWTO: Datenbankendpunkt hinzufügen](add-database-endpoint.md)
- [Entwicklung: Einrichtungsanleitung](../development/setup.md)
- [Erklärung: Warum Problem Details?](../explanation/why-problem-details.md)
