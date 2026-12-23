# MCP-Tool-Integrationsrichtlinie

Die MCP-Tools von NENE2 sollten Anwendungsfunktionen über dokumentierte Grenzen bereitstellen, nicht über versteckte Abkürzungen zur Datenbank oder zum Dateisystem.

## Grundsatz

MCP ist eine auf die API ausgerichtete Integrationsschicht.

Die Ausrichtung von NENE2 auf die LLM-gestützte Entwicklung ist in `docs/integrations/llm-delivery-starter.md` dokumentiert.

Standardrichtung:

- Tool-Form aus OpenAPI ableiten, soweit praktikabel
- Mit rein lesenden Inspektions-Tools beginnen, dann Schreib-Tools mit expliziter Auth-Absicherung ergänzen
- Lokale Entwicklungs-Tools von Produktions-Tools trennen
- Eine explizite Autorisierungs- und Audit-Richtlinie verlangen, bevor verändernde Tools hinzukommen
- Direkten Datenbankzugriff durch MCP-Tools standardmäßig vermeiden

## Tool-Quellen

Empfohlene Quellen für Tool-Definitionen:

- OpenAPI-Operationen öffentlicher JSON-APIs
- Dokumentierte Anwendungs-Services für interne Tools ohne HTTP
- Explizite Wartungskommandos für rein lokale Workflows

Vermeiden Sie Verhalten, das nur über MCP existiert und nicht über normale Anwendungsgrenzen ausgeführt oder verifiziert werden kann.

## Katalog

Der erste maschinenlesbare MCP-Tool-Katalog befindet sich in `docs/mcp/tools.json`.

Er enthält Tool-Metadaten, die auf die ausgelieferten OpenAPI-Operationen abgestimmt sind: **9 Lese-Tools** (Note und Tag auflisten/abrufen sowie Health-, Smoke-, Ping-, Protected- und Datenbank-Preflight-Prüfungen) und **6 Schreib-Tools** (Note und Tag erstellen/aktualisieren/löschen). Schreib-Tools erfordern ein gültiges Bearer-JWT und sind nur verfügbar, wenn `NENE2_LOCAL_JWT_SECRET` gesetzt ist. Der Katalog wird validiert durch:

```bash
docker compose run --rm app composer mcp
```

`composer check` enthält diese Validierung.

Die Ausrichtung für generierte Kataloge ist in `docs/integrations/openapi-to-mcp-catalog.md` dokumentiert.

## Sicherheitsstufen

Jedes MCP-Tool sollte vor der Implementierung klassifiziert werden:

- `read`: gibt den Anwendungszustand zurück, ohne ihn zu ändern
- `write`: ändert den Anwendungszustand
- `admin`: ändert Konfiguration, Berechtigungen, Datenaufbewahrung oder Betriebszustand
- `destructive`: löscht Daten oder führt irreversible Operationen durch

Die ersten MCP-Tools sollten `read`-Tools sein.

Der ausgelieferte lokale MCP-Katalog enthält bereits durch JWT geschützte `write`-Tools; neue Tools sollten dennoch standardmäßig `read` sein, sofern es kein explizites Auth- und Audit-Design gibt.

`write`-, `admin`- und `destructive`-Tools erfordern:

- Dokumentiertes Authentifizierungs- und Autorisierungsverhalten
- Audit-/Logging-Felder
- Request-ID-Weitergabe
- Explizites Bestätigungsverhalten für destruktive Aktionen
- Tests, die Fehler und Berechtigungsgrenzen abdecken

API-Schlüssel- und Token-Grenzen sind in `docs/development/authentication-boundary.md` definiert.

## Lokale Entwicklungs-Tools

Rein lokale MCP-Tools können Agenten dabei helfen, die Entwicklungsanwendung zu inspizieren, ihr Geltungsbereich muss aber klar begrenzt bleiben.

Hinweise zur Integration des lokalen MCP-Servers finden Sie in `docs/integrations/local-mcp-server.md`.
Sichere lokale Kommandos sind in `docs/integrations/local-ai-commands.md` dokumentiert.

Erlaubte Operationen für lokale Tools:

- Lokale HTTP-API aufrufen
- Committete Dokumentation lesen
- Dokumentierte sichere Validierungskommandos ausführen

Verbotene Operationen für lokale Tools:

- `.env`-Secrets lesen
- Anwendungsautorisierung auf eine Weise umgehen, die mit Produktionsverhalten verwechselt werden könnte
- Datenbanken außerhalb dokumentierter Test- oder Migrationskommandos verändern
- Vom privaten Dateisystem-Layout des Entwicklers abhängen

## Produktions-Tools

Produktions-MCP-Tools müssen als Produktfunktionen gestaltet werden, nicht als Debug-Abkürzungen.

Vor dem Aktivieren eines Produktions-Tools dokumentieren:

- Eigentümer und Zweck
- Erforderliche Zugangsdaten oder Scopes
- Erlaubte Umgebungen
- Rate-Limits oder Maßnahmen gegen Missbrauch
- Audit-Felder
- Rollback- oder Reparaturpfad für fehlgeschlagene Mutationen

## Ausrichtung auf OpenAPI

Wenn ein Tool auf eine HTTP-API-Operation abgebildet wird:

- Summary und Schema der OpenAPI-Operation als Ausgangspunkt verwenden
- Parameternamen mit dem API-Vertrag abgleichen
- Problem-Details-Fehlerverhalten beibehalten
- Request-ID in Logs und zurückgegebene Metadaten aufnehmen, wo dies sinnvoll ist

Hinweise zum KI-gestützten Debugging mit Request-IDs finden Sie in `docs/integrations/ai-debugging.md`.

Wenn ein Tool eine Form benötigt, die nicht zur aktuellen API passt, zuerst den API-Vertrag aktualisieren oder dokumentieren, warum eine interne Service-Grenze besser ist.

### Pfadparameter-Typen

Wenn ein OpenAPI-Pfadparameter vom Typ `integer` ist (z. B. `{year}`, `{id}`), muss das `inputSchema` des Tools diesen Typ widerspiegeln:

```json
"inputSchema": {
  "type": "object",
  "properties": {
    "year": { "type": "integer" }
  },
  "required": ["year"]
}
```

LLM-Clients müssen ganzzahlige Pfadparameter als JSON-Zahlen senden, nicht als Strings:

```json
{"name": "getItemsByYear", "arguments": {"year": 2026}}
```

Ein gesendeter String (`"2026"`) wird von der Adapter-Validierung abgelehnt, wenn das Schema `"type": "integer"` angibt. Das gilt für jeden Pfadparameter, dessen OpenAPI-Schema `type: integer` oder `type: number` verwendet.

## Nicht-Ziele

- Direkte Produktionsdatenbank-Tools als ersten MCP-Meilenstein bereitstellen.
- Geschäftslogik nur über MCP bereitstellen und damit HTTP-/API-Tests umgehen.
- MCP-Zugangsdaten im Repository speichern.
- Destruktive Tools bereitstellen, bevor Authentifizierungs-, Autorisierungs- und Audit-Richtlinien existieren.
