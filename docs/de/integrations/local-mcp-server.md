# Lokale MCP-Server-Integration

Die lokale MCP-Server-Integration soll Agenten dabei helfen, NENE2 über dokumentierte Grenzen zu inspizieren und zu verifizieren.

Sie ist eine Erleichterung für die Entwicklung, keine Hintertür zur Produktion.

## Position

Ein lokaler MCP-Server kann Lese- und Schreib-Tools bereitstellen, die auf den ausgelieferten OpenAPI-Katalog abgestimmt sind. Schreib-Tools erfordern ein JWT und sind nur verfügbar, wenn `NENE2_LOCAL_JWT_SECRET` gesetzt ist.

Er sollte Folgendes verwenden:

- Öffentliche lokale HTTP-APIs
- Committete Dokumentation
- `docs/mcp/tools.json`
- Dokumentierte sichere lokale Kommandos

## Erster lokaler Server

NENE2 enthält einen ersten, rein lokalen stdio-MCP-Server:

```bash
docker compose run --rm app php tools/local-mcp-server.php
```

Standardmäßig ruft er die lokale API unter `http://localhost:8200` auf. Die Basis-URL bei Bedarf außerhalb des Repositorys überschreiben:

```bash
docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://localhost:8200 app php tools/local-mcp-server.php
```

Wenn der Server in Docker läuft und den Compose-Service `app` anspricht, den Service-Namen als API-Basis-URL verwenden:

```bash
docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://app app php tools/local-mcp-server.php
```

### DB-Voraussetzungen für Schreib-Tools

Lese-Tools (`getHealth`, `listExampleNotes`, `getExampleNoteById` usw.) benötigen nur den `app`-Container.

Schreib-Tools (`createExampleNote`, `updateExampleNoteById`, `deleteExampleNoteById`) rufen Endpunkte auf, die Daten in der Datenbank speichern. Vor dem Aufruf von Schreib-Tools MySQL starten und die Migrationen anwenden:

```bash
docker compose up -d mysql
docker compose run --rm app composer migrations:migrate
```

Ohne diesen Schritt liefern Aufrufe von Schreib-Tools HTTP 500 ohne weitere Details. Gibt ein Schreib-Tool 500 zurück, vor weiteren Untersuchungen prüfen, ob MySQL läuft und die Migrationen angewendet sind.

Der Server unterstützt folgende Methoden:

- `initialize`
- `tools/list`
- `tools/call`

Tools werden aus `docs/mcp/tools.json` geladen. Bereitgestellt werden sowohl Lese-Tools (`safety: read`) als auch Schreib-Tools (`safety: write`), die auf OpenAPI abgestimmt sind.

Lese-Tools (etwa `getHealth`, `getFrameworkSmoke`, `listExampleNotes` und `getExampleNoteById`) werden auf HTTP GET abgebildet, mit Ausnahme von `machineDatabasePreflight`, das auf POST abgebildet wird. Argumente werden zu Pfadparametern oder Query-String-Werten.

Schreib-Tools (`createExampleNote`, `updateExampleNoteById`, `deleteExampleNoteById`) werden auf HTTP POST, PUT bzw. DELETE abgebildet. Pfadparameter werden aus den Argumenten eingesetzt; die übrigen Argumente werden als JSON-Request-Body gesendet.

Der Server kommuniziert über stdio mit durch Zeilenumbrüche getrennten JSON-RPC-Nachrichten. Er ist für lokale MCP-Clients und Smoke-Checks in der Entwicklung gedacht, nicht für die direkte Nutzung im Browser.

Konkrete Konfigurationsbeispiele für lokale MCP-Clients stehen in `docs/integrations/local-mcp-client-configuration.md`.

Der Server darf Folgendes nicht verwenden:

- Direkten Zugriff auf die Produktionsdatenbank
- Direktes Auslesen von Secrets aus `.env`
- Private Dateisystempfade des Benutzers
- Verstecktes Anwendungsverhalten, das nicht über normale Grenzen testbar ist

## Erlaubte Operationen für lokale Tools

Ein lokaler MCP-Server darf:

- Committeten MCP-Katalog lesen
- `http://localhost:8200/` und andere dokumentierte lokale API-Routen aufrufen
- `X-Request-Id`-Metadaten aus HTTP-Antworten zurückgeben
- Dokumentierte Validierungskommandos aus `docs/integrations/local-ai-commands.md` ausführen
- Committete Projektdokumentation lesen, um Fragen zur Projektstruktur zu beantworten

Ein lokaler MCP-Server sollte seine Tools klein und überprüfbar halten. Benötigt ein Tool Geschäftsverhalten, vorzugsweise zuerst eine Anwendungs-API hinzufügen oder dokumentieren.

## Anmeldedaten

Die Konfiguration des lokalen MCP-Servers darf Umgebungsvariablen benennen, aber keine Werte von Anmeldedaten enthalten.

Erlaubte Beispiele:

```text
NENE2_LOCAL_API_BASE_URL=http://localhost:8200
NENE2_LOCAL_MCP_API_KEY=<set outside the repository>
```

Für Anmeldedaten gilt `docs/development/authentication-boundary.md`.

Lokale Tools, die keine Authentifizierung benötigen, sollten nicht vorgeben, Anmeldedaten zu erfordern. Tools, die Anmeldedaten benötigen, sollten die erforderlichen Scopes dokumentieren, keine rohen Secret-Werte.

## Tool-Form

Lokale Tools sollten, soweit praktikabel, auf vorhandene Katalog- oder OpenAPI-Operationen abgebildet werden.

Empfohlene Metadaten:

- Tool-Name
- Sicherheitsstufe (`read`, `write`, `admin` oder `destructive`)
- Quell-Operation oder -Kommando
- Erforderliche Scopes (falls vorhanden)
- Ob das Tool HTTP aufruft
- Ob das Tool Request-ID-Metadaten zurückgibt

`admin`- und `destructive`-Tools liegen außerhalb des Umfangs der aktuellen Anleitung zum lokalen MCP-Server.

### Ganzzahlige Pfadparameter

Wenn ein Tool auf einen OpenAPI-Pfad mit ganzzahligen Parametern wie `{year}` oder `{id}` abgebildet wird, diese Parameter als `"type": "integer"` im `inputSchema` des Tools deklarieren und in den `tools/call`-Argumenten als JSON-Zahlen übergeben.

Strings wie `"2026"` werden von der Adapter-Validierung abgelehnt, wenn das Schema einen Integer-Typ vorgibt. Die vollständige Richtlinie zu Pfadparametern steht in `docs/integrations/mcp-tools.md`.

## HTTP-Verhalten

Wenn ein lokales MCP-Tool eine HTTP-API aufruft:

- Die konfigurierte lokale API-Basis-URL verwenden
- `Accept: application/json` für JSON-APIs senden
- Problem-Details-Fehler beibehalten, statt sie in andere Formate umzuschreiben
- `X-Request-Id`-Antwort-Header zurückgeben oder loggen, wenn vorhanden
- Keine Anmeldedaten in die zurückgegebenen Metadaten aufnehmen

## Sichere Kommandos

Lokale Kommando-Tools sollten auf dokumentierte Prüfungen wie die folgenden beschränkt sein:

```bash
docker compose run --rm app composer check
docker compose run --rm app composer mcp
npm run check --prefix frontend
git diff --check
```

Kommandos, die Abhängigkeiten installieren, Datenbanken modifizieren, Releases taggen, PRs mergen oder den Git-Verlauf ändern, erfordern ein fokussiertes Issue und eine ausdrückliche Anweisung des Benutzers.

## Produktionsgrenze

Produktions-MCP-Tools müssen als Produktfunktionen mit Authentifizierung, Autorisierung, Audit und klarer Betriebsverantwortung gestaltet werden.

Die lokale MCP-Server-Konfiguration nicht als Produktionskonfiguration wiederverwenden.

Bevor eine MCP-Integration für die Produktion existiert, Folgendes dokumentieren:

- Eigentümer
- Erlaubte Umgebungen
- Anmeldedaten und Scopes
- Audit-Felder
- Ratenbegrenzungen oder Missbrauchskontrollen
- Fehler- und Rollback-Verhalten
