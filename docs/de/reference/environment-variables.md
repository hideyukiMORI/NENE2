# Umgebungsvariablen

Alle von NENE2 unterstützten Umgebungsvariablen.
Setzen Sie diese in `.env` (von phpdotenv geladen) oder exportieren Sie sie vor dem Serverstart.

## Anwendung

| Variable | Typ | Standard | Beschreibung |
|---|---|---|---|
| `APP_ENV` | string | `local` | Laufzeitumgebung. Gültige Werte: `local`, `test`, `production`. |
| `APP_DEBUG` | boolean | `false` | Debug-Ausgabe aktivieren. Nur in der Entwicklung auf `true` setzen. |
| `APP_NAME` | string | `NENE2` | Anwendungsname für Log-Ausgaben. Darf nicht leer sein. |
| `PROBLEM_DETAILS_BASE_URL` | string | `https://nene2.dev/problems/` | Basis-URL, die den `type`-Bezeichnern von Problem Details vorangestellt wird. Bei benutzerdefinierten Problemtypen auf eigener Domain überschreiben. |

## Authentifizierung

| Variable | Typ | Standard | Beschreibung |
|---|---|---|---|
| `NENE2_MACHINE_API_KEY` | string | *(leer — deaktiviert)* | API-Schlüssel, der im `X-NENE2-API-Key`-Header für Machine-Client-Endpunkte erwartet wird. Leer lassen, um den Machine-Key-Pfad zu deaktivieren. |
| `NENE2_LOCAL_JWT_SECRET` | string | *(leer — deaktiviert)* | HS256-Geheimnis (HMAC-SHA256), das von `LocalBearerTokenVerifier` verwendet wird. Aktiviert die Bearer-JWT-Prüfung für `GET /examples/protected` und schützt die Schreib-Tools des lokalen MCP-Servers. Leer lassen, um die JWT-Authentifizierung zu deaktivieren und nur lesenden MCP-Zugriff zuzulassen. Bei Auflösung über `Nene2\Auth\GuardedJwtSecretResolver` führt ein leerer Wert zum Abbruch (fail-closed), sofern nicht das unten beschriebene Opt-in für das Entwicklungsgeheimnis gesetzt ist (in der Produktion wird das Opt-in ignoriert). |
| `NENE2_ALLOW_DEV_SECRET` | boolean (strikt) | `false` | Opt-in für das Entwicklungsgeheimnis, das von `Nene2\Auth\GuardedJwtSecretResolver` ausgewertet wird (verfügbar als `AppConfig::$allowDevSecret`). Akzeptiert **nur** `1`, `true` oder `yes` (Groß-/Kleinschreibung und umgebende Leerzeichen werden ignoriert); jeder andere Wert — auch ein Tippfehler — gilt als nicht aktiviert. Wenn `NENE2_LOCAL_JWT_SECRET` in einer `local`/`test`-Umgebung nicht gesetzt ist, erlaubt dies das vom Produkt injizierte Entwicklungsgeheimnis. **In der Produktion ignoriert** — dort wird immer fail-closed abgebrochen. Siehe [ADR 0013](../../adr/0013-guarded-jwt-secret-resolution.md). |

## Lokaler MCP-Server

| Variable | Typ | Standard | Beschreibung |
|---|---|---|---|
| `NENE2_LOCAL_API_BASE_URL` | string | `http://localhost:8200` | Basis-URL, an die der lokale MCP-Server API-Aufrufe weiterleitet (z. B. `http://app`). Erforderlich, wenn der MCP-Server in Docker Compose läuft. |

## Datenbank

| Variable | Typ | Standard | Beschreibung |
|---|---|---|---|
| `DATABASE_URL` | string | *(leer — verwendet `DB_*`)* | Vollständige Datenbankverbindungs-URL. Wenn sie nicht leer ist, überschreibt sie alle einzelnen `DB_*`-Variablen. |
| `DB_ADAPTER` | string | `mysql` | Datenbanktreiber. Gültige Werte: `sqlite`, `mysql`, `pgsql` (experimentell — siehe [PostgreSQL verwenden](../howto/use-postgresql.md)). |
| `DB_HOST` | string | `127.0.0.1` | Hostname oder IP-Adresse der Datenbank. **Von SQLite nicht verwendet.** Innerhalb von Docker Compose überschreibt `compose.yaml` diesen Wert für den `app`-Dienst mit `mysql`. |
| `DB_PORT` | integer | `3306` | Datenbankport (1–65535). **Für SQLite nicht validiert.** |
| `DB_NAME` | string | `nene2` | Datenbankname. Bei SQLite: Dateipfad (z. B. `/tmp/myapp.sqlite`). |
| `DB_USER` | string | `nene2` | Datenbankbenutzername. **Von SQLite nicht verwendet.** |
| `DB_PASSWORD` | string | *(leer)* | Datenbankpasswort. |
| `DB_CHARSET` | string | `utf8mb4` | Datenbankzeichensatz. **Von SQLite nicht verwendet.** |
| `DB_ENV` | string | `local` | Name der Phinx-Migrationsumgebung (siehe `phinx.php`). |


### SQLite-Adapter

Bei `DB_ADAPTER=sqlite` ist nur `DB_NAME` (der Dateipfad) erforderlich. `DB_HOST`, `DB_USER` und `DB_CHARSET` werden nicht validiert und müssen nicht gesetzt werden.

```dotenv
DB_ADAPTER=sqlite
DB_NAME=/tmp/myapp.sqlite
```

Für In-Memory-SQLite (nützlich in Tests) verwenden Sie `DB_NAME=:memory:`.

::: warning Keine Geheimnisse committen
Committen Sie keine `.env`-Dateien mit Passwörtern, API-Schlüsseln oder JWT-Geheimnissen.
:::
