# MCP-Tools hinzufügen

Diese Anleitung zeigt, wie Sie die API-Endpunkte Ihrer NENE2-Anwendung als MCP-Tools bereitstellen, damit KI-Assistenten (Claude, Cursor usw.) Ihre API über das Model Context Protocol aufrufen können.

**Voraussetzung**: Eine funktionierende NENE2-Anwendung mit mindestens einer Route und einer `docs/openapi/openapi.yaml`-Datei. Falls nicht, beginnen Sie mit [Eine Route hinzufügen](./add-custom-route.md).

---

## Übersicht

NENE2 liefert einen lokalen MCP-Server (`LocalMcpServer`), der JSON-RPC-MCP-Nachrichten in HTTP-Aufrufe an Ihre API übersetzt. Der Tool-Katalog (`docs/mcp/tools.json`) deklariert, welche Endpunkte als MCP-Tools verfügbar sind und wie sicher ihr Aufruf jeweils ist.

```
KI-Assistent → JSON-RPC (stdio) → LocalMcpServer → HTTP → Ihre NENE2-App
```

Der Katalog wird mit `composer mcp` gegen Ihre OpenAPI-Spezifikation validiert.

---

## 1. Validator-Skript hinzufügen

Ergänzen Sie in `composer.json`:

```json
{
  "require-dev": {
    "symfony/yaml": "^7.0"
  },
  "scripts": {
    "mcp": "php vendor/hideyukimori/nene2/tools/validate-mcp-tools.php --root=."
  }
}
```

Installieren Sie anschließend die Entwicklungsabhängigkeit:

```bash
composer require --dev symfony/yaml
```

---

## 2. Tool-Katalog erstellen

Erstellen Sie `docs/mcp/tools.json`. Jeder Eintrag in `tools` entspricht einem API-Endpunkt.

```json
{
  "version": 1,
  "source": "docs/openapi/openapi.yaml",
  "tools": [
    {
      "name": "listNotes",
      "title": "List Notes",
      "description": "Return all notes from the database.",
      "safety": "read",
      "source": {
        "type": "openapi",
        "operationId": "listNotes",
        "method": "GET",
        "path": "/notes"
      },
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "limit":  { "type": "integer", "description": "Maximum results to return." },
          "offset": { "type": "integer", "description": "Number of results to skip." }
        }
      },
      "responseSchemaRef": "#/components/schemas/NoteListResponse"
    },
    {
      "name": "getNoteById",
      "title": "Get Note",
      "description": "Return a single note by ID.",
      "safety": "read",
      "source": {
        "type": "openapi",
        "operationId": "getNoteById",
        "method": "GET",
        "path": "/notes/{id}"
      },
      "inputSchema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["id"],
        "properties": {
          "id": { "type": "integer", "description": "Note ID." }
        }
      },
      "responseSchemaRef": "#/components/schemas/NoteResponse"
    }
  ]
}
```

### Tool-Felder

| Feld | Erforderlich | Beschreibung |
|---|---|---|
| `name` | Ja | Eindeutiger Bezeichner in camelCase |
| `title` | Ja | Menschenlesbare Bezeichnung |
| `description` | Ja | Wird KI-Assistenten angezeigt, um den Zweck des Tools zu erklären |
| `safety` | Ja | `read` / `write` / `admin` / `destructive` |
| `source.operationId` | Ja | Muss mit einer `operationId` in Ihrer OpenAPI-Spezifikation übereinstimmen |
| `source.method` | Ja | HTTP-Methode (Groß-/Kleinschreibung egal, wird in Großbuchstaben gespeichert) |
| `source.path` | Ja | URL-Pfad, mit `{param}` für Pfadparameter |
| `inputSchema` | Ja | JSON Schema für die Argumente des Tools |
| `responseSchemaRef` | Nein | `$ref` auf ein OpenAPI-Komponentenschema oder `null` |

### Sicherheitsstufen

| Stufe | Bedeutung |
|---|---|
| `read` | Gefahrlos aufrufbar, ohne Nebenwirkungen (GET-Anfragen) |
| `write` | Erstellt oder modifiziert Daten (POST / PUT / PATCH) |
| `admin` | Verwaltungsvorgang — mit Vorsicht verwenden |
| `destructive` | Löscht Daten dauerhaft — erfordert explizite Bestätigung |

Beginnen Sie mit reinen `read`-Tools und fügen Sie `write`-Tools schrittweise hinzu, sobald die Authentifizierung eingerichtet ist.

---

## 3. Katalog validieren

```bash
composer mcp
```

Der Validator prüft:

- Die `operationId` jedes Tools existiert in Ihrer OpenAPI-Spezifikation.
- Der Pfad jedes Tools stimmt mit der OpenAPI-Pfaddefinition überein.
- Das Feld `safety` enthält einen der vier zulässigen Werte.
- `responseSchemaRef` (sofern nicht null) verweist auf ein tatsächlich vorhandenes Komponentenschema.

Beheben Sie alle gemeldeten Fehler, bevor Sie den MCP-Server starten.

---

## 4. Schreib-Tools hinzufügen

Schreib-Tools rufen `POST`-, `PUT`- oder `PATCH`-Endpunkte auf (für `DELETE` verwenden Sie `destructive`). Fügen Sie sie auf dieselbe Weise zum Katalog hinzu — die wesentlichen Unterschiede sind die `safety`-Stufe, die HTTP-Methode und das `inputSchema`:

```json
{
  "name": "createNote",
  "title": "Create Note",
  "description": "Create a new note.",
  "safety": "write",
  "source": {
    "type": "openapi",
    "operationId": "createNote",
    "method": "POST",
    "path": "/notes"
  },
  "inputSchema": {
    "type": "object",
    "additionalProperties": false,
    "required": ["title", "content"],
    "properties": {
      "title":   { "type": "string", "description": "Note title." },
      "content": { "type": "string", "description": "Note body text." }
    }
  },
  "responseSchemaRef": null
}
```

`LocalMcpServer` setzt Argumente, die im Pfad vorkommen (z. B. `{id}`), in die URL ein und sendet die übrigen Argumente als Felder des JSON-Request-Bodys.

---

## 5. Schreib-Tools mit JWT schützen

`LocalMcpServer` verlangt für jeden Aufruf eines `write`-, `admin`- oder `destructive`-Tools eine Bearer-Authentifizierung. Setzen Sie `NENE2_LOCAL_JWT_SECRET` in der Umgebung des Servers:

```dotenv
NENE2_LOCAL_JWT_SECRET=your-local-secret
```

Ohne diese Variable geben Aufrufe von Schreib-Tools einen MCP-Fehler zurück, statt an Ihre API weitergeleitet zu werden.

Schützen Sie in Ihrer Anwendung die entsprechenden Endpunkte mit `BearerTokenMiddleware`:

```php
use Nene2\Auth\BearerTokenMiddleware;
use Nene2\Auth\LocalBearerTokenVerifier;

$secret = getenv('NENE2_LOCAL_JWT_SECRET') ?: null;

$authMiddleware = $secret !== null
    ? new BearerTokenMiddleware(
        $problemDetails,
        new LocalBearerTokenVerifier($secret),
        protectedPathPrefixes: ['/notes'],  // jede Methode auf /notes und /notes/{id} benötigt ein Token
    )
    : null;

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    authMiddleware: $authMiddleware,
    routeRegistrars: [$registerRoutes],
))->create();
```

Der MCP-Server stellt sein eigenes Token mit demselben Secret aus; übergeben Sie ihm daher dieses Secret beim Start (siehe Schritt 6).

---

## 6. MCP-Server starten

```bash
NENE2_LOCAL_API_BASE_URL=http://localhost:8200 \
NENE2_LOCAL_JWT_SECRET=your-local-secret \
php vendor/hideyukimori/nene2/tools/local-mcp-server.php
```

Der Server liest von `stdin` und schreibt nach `stdout`; er verwendet dabei den stdio-Transport von MCP.

> Wenn Sie Docker verwenden, führen Sie den Server im Container aus und stellen Sie ihn über ein Wrapper-Skript bereit:
>
> ```bash
> #!/bin/bash
> docker compose run --rm -e NENE2_LOCAL_API_BASE_URL=http://app \
>   -e NENE2_LOCAL_JWT_SECRET=your-local-secret \
>   app php vendor/hideyukimori/nene2/tools/local-mcp-server.php
> ```

---

## 7. Claude Code oder Claude Desktop konfigurieren

### Claude Code (`.mcp.json` im Projektstamm)

```json
{
  "mcpServers": {
    "my-app": {
      "command": "/path/to/my-app/mcp-server.sh"
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "my-app": {
      "command": "bash",
      "args": ["/path/to/my-app/mcp-server.sh"]
    }
  }
}
```

Nach einem Neustart von Claude erscheinen die in Ihrem Katalog deklarierten Tools als aufrufbare Aktionen.

---

## 8. MCP-Schicht testen

Testen Sie `LocalMcpToolCatalog` direkt — ein HTTP-Server ist nicht erforderlich:

```php
use Nene2\Mcp\LocalMcpToolCatalog;

public function testListNotesToolIsPresent(): void
{
    $catalog = new LocalMcpToolCatalog(dirname(__DIR__) . '/docs/mcp/tools.json');

    $tool = $catalog->find('listNotes');

    self::assertNotNull($tool);
    self::assertSame('read', $tool['safety']);
    self::assertSame('GET', $tool['source']['method']);
    self::assertSame('/notes', $tool['source']['path']);
}

public function testCreateNoteToolIsWrite(): void
{
    $catalog = new LocalMcpToolCatalog(dirname(__DIR__) . '/docs/mcp/tools.json');

    $tool = $catalog->find('createNote');

    self::assertNotNull($tool);
    self::assertSame('write', $tool['safety']);
}
```

---

## Einsetzen von Pfadparametern

`LocalMcpServer` setzt Eigenschaften des Eingabeschemas ein, deren Namen im Pfad als `{name}`-Platzhalter vorkommen. Eigenschaften, die nicht im Pfad vorkommen, werden als Query-Parameter (GET) oder als Felder des JSON-Bodys (POST / PUT / PATCH) gesendet.

Beispiel: Beim Pfad `/notes/{id}` mit der `inputSchema`-Eigenschaft `"id": { "type": "integer" }` wird ein Aufruf mit `{ "id": 42 }` zu `GET /notes/42`.

---

## Designhinweise

- `LocalMcpServer` und `LocalMcpToolCatalog` folgen der MCP-Spezifikation. Führt das MCP-Protokoll eine inkompatible Änderung ein, passt sich NENE2 an und dokumentiert dies als Ausnahme von der API-Stabilitätsregel (siehe ADR 0009, Abschnitt 5).
- Der Katalog ist bewusst von der OpenAPI-Spezifikation getrennt, damit standardmäßig kein API-Endpunkt für KI-Tools freigegeben ist — die Freigabe erfolgt ausdrücklich durch Sie.
- Tools mit `safety: "read"` erfordern keine Authentifizierung. Stellen Sie sicher, dass öffentliche GET-Endpunkte keine sensiblen Daten preisgeben, bevor Sie sie als MCP-Tools eintragen.

---

## Nächste Schritte

- [JWT-Authentifizierung hinzufügen](./add-jwt-authentication.md) — Endpunkte von Schreib-Tools schützen
- [Rate-Limiting hinzufügen](./add-rate-limiting.md) — verhindern, dass KI-Assistenten Ihre API überlasten
- [Health Check hinzufügen](./add-health-check.md) — das Tool `getHealth` ist das übliche erste MCP-Tool
