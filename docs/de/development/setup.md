# Lokale Einrichtungsanleitung

Diese Anleitung beschreibt die lokale Einrichtung von NENE2, von einem frischen Klon bis zu einer laufenden API.

## Voraussetzungen

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (oder Docker Engine + Compose-Plugin)
- Git

PHP und MySQL müssen nicht auf dem Host installiert werden; alle Laufzeitabhängigkeiten des Backends laufen in Docker. Node.js wird auf dem Host nur für die optionale Frontend-Einrichtung benötigt.

## 1. Klonen und Konfigurieren

```bash
git clone https://github.com/hideyukiMORI/NENE2.git
cd NENE2
cp .env.example .env
```

Öffnen Sie `.env` und passen Sie Werte bei Bedarf an. Die Standardwerte funktionieren für die lokale Entwicklung ohne Änderungen.

Wichtige Umgebungsvariablen:

| Variable | Standard | Zweck |
|---|---|---|
| `APP_ENV` | `local` | Laufzeitumgebung |
| `NENE2_MACHINE_API_KEY` | *(leer)* | Leer lassen, um Maschinen-Client-Auth in der lokalen Entwicklung zu deaktivieren |
| `DB_ADAPTER` | `mysql` | `sqlite` oder `mysql` |
| `DB_HOST` | `127.0.0.1` | Standardwert für Ausführungen auf dem Host; auf `mysql` (den Docker-Compose-Service-Namen) setzen, um MySQL aus dem `app`-Container zu erreichen |

## 2. Erstellen und Installieren

```bash
docker compose build
docker compose run --rm app composer install
```

## 3. Backend-Prüfungen ausführen

```bash
docker compose run --rm app composer check
```

Dieser Befehl führt PHPUnit, PHPStan, PHP-CS-Fixer, OpenAPI-Validierung, MCP-Katalog-Validierung, die Konformitätsprüfung und die Versionsprüfung sequenziell aus. Bei einem sauberen Klon sollten alle Prüfungen erfolgreich sein.

## 4. Webserver starten

```bash
docker compose up -d app
```

Prüfen, ob er läuft:

```bash
curl -i http://localhost:8200/health
```

Erwartete Antwort:

```json
{"status":"ok","service":"NENE2"}
```

Andere nützliche lokale Endpunkte:

| URL | Beschreibung |
|---|---|
| `http://localhost:8200/` | Framework-Informationen |
| `http://localhost:8200/health` | Health-Check |
| `http://localhost:8200/examples/ping` | Ping-Beispiel |
| `http://localhost:8200/examples/notes/{id}` | Notiz nach ID (benötigt DB) |
| `http://localhost:8200/openapi.php` | Rohes OpenAPI-YAML |
| `http://localhost:8200/docs/` | Swagger UI |

## 5. Server stoppen

```bash
docker compose down
```

## Optional: MySQL-Datenbank einrichten

Die Standard-Testsuite verwendet SQLite im Speicher. Um den MySQL-Adapter zu verifizieren oder Smoke-Tests für Schreiboperationen gegen einen echten Datenbank-Service durchzuführen, führen Sie Folgendes aus:

```bash
docker compose up -d mysql
docker compose run --rm app composer migrations:migrate
docker compose run --rm app composer test:database:mysql
```

Den Vergleich zwischen SQLite und MySQL finden Sie in `docs/development/docker.md`.

## Optional: Maschinen-Client-Authentifizierung

Der Endpunkt `/machine/health` erfordert einen API-Schlüssel. Zum lokalen Testen:

1. `NENE2_MACHINE_API_KEY=local-dev-key` in `.env` setzen.
2. App-Service neu starten: `docker compose up -d app`
3. Den geschützten Endpunkt aufrufen:

```bash
curl -i -H 'X-NENE2-API-Key: local-dev-key' http://localhost:8200/machine/health
```

Den vollständigen Smoke-Workflow für Maschinen-Clients beschreibt `docs/development/machine-client-smoke.md`.

## Optional: Frontend-Einrichtung

```bash
npm install --prefix frontend
npm run dev --prefix frontend
```

Der Frontend-Entwicklungsserver leitet API-Aufrufe per Proxy an den `app`-Container weiter. Siehe `docs/development/frontend-integration.md`.

## Optional: Lokaler MCP-Server

```bash
docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://app app php tools/local-mcp-server.php
```

Die Konfiguration des MCP-Clients beschreibt `docs/integrations/local-mcp-server.md`.

## Optional: Request-ID in Logs überprüfen

Jeder Anfrage wird eine `X-Request-Id` zugewiesen, die im Response-Header zurückgegeben und jedem Monolog-Log-Eintrag als `extra.request_id` angehängt wird. So prüfen Sie, ob das funktioniert:

1. App starten: `docker compose up -d app`
2. Anfrage senden:
   ```bash
   curl -i http://localhost:8200/health
   # X-Request-Id in den Response-Headern suchen
   ```
3. Strukturierte Log-Ausgabe beobachten:
   ```bash
   docker compose logs app
   # Jede JSON-Zeile enthält "extra":{"request_id":"<id>"}
   ```

Sie können auch Ihre eigene ID angeben:
```bash
curl -i -H 'X-Request-Id: my-trace-id' http://localhost:8200/health
```

## Fehlerbehebung

**`composer check` schlägt bei einem sauberen Klon fehl**
Führen Sie zuerst `docker compose run --rm app composer install` aus. Das `vendor/`-Verzeichnis ist nicht versioniert.

**Port 8200 bereits belegt**
Beenden Sie den Prozess, der ihn belegt, oder ändern Sie die Port-Zuordnung in `compose.yaml`:
```yaml
ports:
  - "8201:80"   # stattdessen 8201 verwenden
```

**MySQL-Verbindung bei Migrationen abgelehnt**
Der `mysql`-Container benötigt nach `docker compose up -d mysql` einige Sekunden, bis er bereit ist. Warten Sie einen Moment und wiederholen Sie den Versuch.

**`DB_HOST` steht standardmäßig auf `127.0.0.1`, aber in Docker wird die Verbindung abgelehnt**
`.env.example` setzt `DB_HOST=127.0.0.1` für Ausführungen auf dem Host. Im `app`-Container setzt `compose.yaml` den Wert `DB_HOST=mysql` nur, wenn `.env` kein `DB_HOST` setzt — stellen Sie sicher, dass Ihre `.env` ihn bei `docker compose up` nicht wieder mit `127.0.0.1` überschreibt.
