# Lokale MCP-Client-Konfiguration

Diese Anleitung erklärt, wie ein lokaler MCP-Client mit dem stdio-MCP-Server von NENE2 verbunden wird.

Nur für lokale Entwicklung. Diese Konfiguration nicht für Produktions-MCP-Deployments wiederverwenden.

## Voraussetzungen

PHP-Image erstellen und lokale API starten:

```bash
docker compose build app
docker compose up -d app
```

Prüfen, ob die API erreichbar ist:

```bash
curl -i http://localhost:8200/health
```

Der MCP-Server ist ein stdio-Prozess. Er ist kein HTTP-Server und sollte von einem MCP-Client gestartet werden.

## Generische stdio-Konfiguration

Für MCP-Clients, die Befehl, Argumente und Umgebungsvariablen akzeptieren, dieses Format verwenden:

```json
{
  "mcpServers": {
    "nene2-local": {
      "command": "docker",
      "args": [
        "compose",
        "run",
        "--rm",
        "-e",
        "NENE2_LOCAL_API_BASE_URL=http://app",
        "app",
        "php",
        "tools/local-mcp-server.php"
      ]
    }
  }
}
```

Warum `http://app` verwendet wird:

- Der MCP-Server-Prozess läuft innerhalb eines `app`-Containers von Docker Compose
- Der Ziel-Web-Service ist über den Compose-Service-Namen erreichbar
- `localhost` in diesem Container verweist auf den kurzlebigen MCP-Container, nicht auf den laufenden Web-Service

Keine Secrets in committeten MCP-Client-Konfigurationen ablegen. Benötigt ein künftiges lokales Tool Zugangsdaten, in der Dokumentation nur den Namen der Umgebungsvariable angeben und den Wert außerhalb des Repositorys setzen.

## Lokaler Smoke-Check

Das Smoke-Hilfsskript verwenden, um eine vollständige JSON-RPC-Sequenz ohne Boilerplate auszuführen.

Der App-Service muss zuerst gestartet sein:

```bash
docker compose up -d app
```

Dann das Hilfsskript ausführen:

```bash
# nur initialize + tools/list
bash tools/mcp-smoke.sh

# Ein spezifisches Tool aufrufen
bash tools/mcp-smoke.sh getHealth '{}'

# Ein Tool mit Pfadparametern aufrufen (JSON-Zahlen für Integer-Felder verwenden)
bash tools/mcp-smoke.sh getExhibitionWorkByYearAndId '{"year":2026,"workId":20260101}'
```

Das Skript leitet die Nachrichten an den stdio-MCP-Server weiter, der den laufenden `app`-Service unter `http://app` im Compose-Netzwerk aufruft. Die API-Basis-URL bei Bedarf überschreiben:

```bash
NENE2_LOCAL_API_BASE_URL=http://my-api bash tools/mcp-smoke.sh getHealth '{}'
```

**Manuelle Alternative** — für mehr Kontrolle rohe JSON-RPC-Zeilen pipen (die Antwort sollte strukturierte Inhalte der dokumentierten lokalen HTTP-API enthalten und kann Metadaten zur Request-ID umfassen):

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"local-smoke","version":"0.0.0"}}}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}' \
  '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"getHealth","arguments":{}}}' \
  | docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://app app php tools/local-mcp-server.php
```

## Verfügbare Tools

Der lokale Server lädt Lese- und Schreib-Tools aus `docs/mcp/tools.json`.

Aktuelle Beispiele:

- `getFrameworkSmoke`
- `getHealth`

Zum Validieren des Katalogs:

```bash
docker compose run --rm app composer mcp
```

### Pfadparameter-Typen

Tools, die auf OpenAPI-Pfade mit ganzzahligen Parametern (z. B. `{year}`, `{id}`) abgebildet werden, erfordern JSON-Zahlen in `tools/call`-Argumenten, keine Strings.

Korrekt:

```json
{"name": "getItemsByYear", "arguments": {"year": 2026}}
```

Falsch (wird abgelehnt, wenn das Schema `integer` vorgibt):

```json
{"name": "getItemsByYear", "arguments": {"year": "2026"}}
```

Den erwarteten Typ jedes Parameters im `inputSchema` des Tools in `docs/mcp/tools.json` nachschlagen.

## Sicherheitsregeln

Erlaubte Operationen für den lokalen MCP-Client:

- Dokumentierte lokale HTTP-API aufrufen
- Committete MCP-Metadaten über den Server lesen
- Schreibgeschützte Tools verwenden, die OpenAPI-Operationen entsprechen

Verbotene Operationen für den lokalen MCP-Client:

- `.env`-Secrets lesen
- Produktions-APIs aufrufen
- Direkten Datenbank- oder Dateisystemzugriff bereitstellen
- Schreib-, Admin- oder destruktive Tools ohne fokussiertes Issue und Design hinzufügen
- Benutzerspezifische MCP-Client-Konfigurationen committen

## Verwandte Dokumentation

- Lokale MCP-Server-Anleitung: `docs/integrations/local-mcp-server.md`
- MCP-Tool-Richtlinie: `docs/integrations/mcp-tools.md`
- MCP-Katalog: `docs/mcp/tools.json`
- Leitfaden zum Start von Kundenprojekten: `docs/development/client-project-start.md`
- Authentifizierungsgrenze: `docs/development/authentication-boundary.md`
- GitHub-Issue: `#152`
