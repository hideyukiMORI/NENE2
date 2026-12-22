# Warum MCP als KI-Integrationsgrenze?

NENE2 integriert KI-Agenten über das Model Context Protocol (MCP), anstatt ihnen direkten Datenbank- oder Dateisystemzugriff zu geben. Diese Seite erklärt die Designentscheidung.

## Wie die Grenze aussieht

```
KI-Agent (Claude, Cursor, …)
    │  MCP stdio
    ▼
local-mcp-server.php          ← NENE2s MCP-Server
    │  HTTP
    ▼
NENE2-API (PSR-7 / OpenAPI)   ← Dieselben Endpunkte wie der Browser
    │  PDO
    ▼
Datenbank
```

Der KI-Agent erreicht die Datenbank niemals direkt. Jede Operation läuft über einen dokumentierten HTTP-Endpunkt mit Request-Validierung, Authentifizierung und strukturierten Fehlerantworten.

## Warum Agenten nicht direkt die Datenbank abfragen lassen?

### 1. Der API-Vertrag ist die maßgebliche Quelle

Das OpenAPI-Dokument beschreibt, welche Operationen existieren, welche Eingaben sie akzeptieren und welche Ausgaben sie zurückgeben. SQL-Abfragen umgehen diesen Vertrag. Ein Agent, der SQL schreibt, kann unbemerkt Daten außerhalb des vorgesehenen Umfangs einer Operation verändern oder lesen.

### 2. Die Autorisierung liegt in der API-Schicht

API-Schlüssel-Authentifizierung, CORS-Richtlinie und Request-Größenlimits werden in PSR-15-Middleware durchgesetzt. Eine direkte Datenbankverbindung umgeht all das.

### 3. Strukturierte Fehler helfen Agenten, auf Fehlschläge zu reagieren

Wenn ein API-Aufruf fehlschlägt, erhält der Agent eine Problem-Details-Antwort mit maschinenlesbarem `type` und strukturierten `errors`. Eine fehlgeschlagene SQL-Abfrage liefert dagegen nur eine Fehlermeldung der Datenbank, die der Agent parsen oder ignorieren muss.

### 4. Dieselben Endpunkte dienen allen Clients

Der MCP-Server ruft dieselben Routen auf wie ein Browser, eine Testsuite oder ein curl-Befehl. Das bedeutet:

- OpenAPI-Tests validieren das über MCP erreichbare Verhalten.
- Das Request-Logging erfasst MCP-Operationen neben den Requests von Menschen.
- Für die MCP-Pfade sind keine separaten Datenbanktests nötig.

## Warum gerade MCP?

MCP ist ein offenes Protokoll mit einem wachsenden Ökosystem von Clients (Claude, Cursor, Zed, VS Code, …). Weil NENE2 MCP statt einer proprietären KI-Integration implementiert, funktioniert dieselbe `local-mcp-server.php` unverändert mit verschiedenen Clients.

Der MCP-Server ist außerdem ein stdio-Prozess, kein HTTP-Server. Er öffnet also keinen Port und kann nicht versehentlich von außerhalb des Entwicklungsrechners erreicht werden.

## Tool-Sicherheitsstufen

Jedes MCP-Tool von NENE2 hat eine explizite Sicherheitsstufe:

| Stufe | Beispiele | Anforderungen |
|-------|----------|---------------|
| `read` | `getHealth`, `getExampleNoteById` | Nur API-Schlüssel |
| `write` | `createExampleNote`, `updateExampleNoteById` | Ein Bearer-Token (`NENE2_LOCAL_JWT_SECRET`) |
| `admin` | Hypothetische Rollenänderungen | Expliziter Bestätigungsschritt |
| `destructive` | Batch-Löschungen | Für die lokale Entwicklung nicht vorgesehen |

Mit `read`-Tools zu beginnen und `write`-Tools nur bei ausdrücklich festgelegtem Umfang hinzuzufügen, verringert das Risiko unbeabsichtigter Zustandsänderungen durch einen Agenten.

## Weiterführende Informationen

- `docs/integrations/mcp-tools.md` — Richtlinie zum Tool-Katalog
- `docs/integrations/local-mcp-server.md` — den lokalen Server betreiben
- `docs/mcp/tools.json` — aktuelle Tool-Definitionen
