# How-to: Projekt- und Aufgabenverwaltung mit verschachtelten Ressourcen

> **FT-Referenz**: FT241 (`NENE2-FT/projtrack`) — Projekt- und Aufgabenverwaltungs-API

Demonstriert eine zweistufige verschachtelte Ressourcen-API, bei der Aufgaben zu Projekten gehören,
mit Existenzprüfung der übergeordneten Ressource, selektiven PATCH-Aktualisierungen via `array_key_exists()`,
Status-Allowlist via CHECK-Constraint, Priorität als Integer und `204 No Content` für DELETE-Antworten.

---

## Endpunkte

| Methode | Pfad | Beschreibung |
|---|---|---|
| `GET` | `/projects` | Projekte auflisten (paginiert) |
| `POST` | `/projects` | Projekt erstellen |
| `GET` | `/projects/{id}` | Einzelnes Projekt abrufen |
| `DELETE` | `/projects/{id}` | Projekt löschen (löscht kaskadierend auch die Aufgaben) |
| `GET` | `/projects/{projectId}/tasks` | Aufgaben eines Projekts auflisten (paginiert, filterbar) |
| `POST` | `/projects/{projectId}/tasks` | Aufgabe innerhalb eines Projekts erstellen |
| `GET` | `/projects/{projectId}/tasks/{taskId}` | Einzelne Aufgabe abrufen |
| `PATCH` | `/projects/{projectId}/tasks/{taskId}` | Aufgabe selektiv aktualisieren (ausgelassene Felder bleiben erhalten) |
| `DELETE` | `/projects/{projectId}/tasks/{taskId}` | Aufgabe löschen (`204 No Content`) |

---

## Schema

```sql
CREATE TABLE IF NOT EXISTS projects (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT    NOT NULL,
    description TEXT    NOT NULL DEFAULT '',
    created_at  TEXT    NOT NULL,
    updated_at  TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    title       TEXT    NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'in_progress', 'done')),
    priority    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL,
    updated_at  TEXT    NOT NULL
);
```

`status` wird auf DB-Ebene mit `CHECK(status IN (...))` eingeschränkt — ein Sicherheitsnetz gegen ungültige Werte. `ON DELETE CASCADE` bedeutet, dass beim Löschen eines Projekts alle seine Aufgaben automatisch entfernt werden. `priority` ist standardmäßig `0`; höhere Werte stehen in der Sortierung zuerst.

---

## Verschachtelte Ressourcen: Existenzprüfung der übergeordneten Ressource

Jede Aufgabenoperation prüft, ob das übergeordnete Projekt existiert, **bevor** auf die Aufgabe zugegriffen wird. Wenn die Projekt-ID unbekannt ist, wird sofort `ProjectNotFoundException` ausgelöst:

```php
private function listTasks(ServerRequestInterface $request): ResponseInterface
{
    $params    = (array) $request->getAttribute(Router::PARAMETERS_ATTRIBUTE);
    $projectId = (int) ($params['projectId'] ?? 0);

    // Sicherstellen, dass das Projekt existiert (wirft ProjectNotFoundException → 404)
    $this->projects->findById($projectId);

    $items = $this->tasks->findByProject($projectId, $status, $pagination->limit, $pagination->offset);
    // ...
}
```

Ein registrierter Exception-Handler bildet `ProjectNotFoundException` auf `404 Not Found` ab. Das bedeutet, dass `/projects/99/tasks` `404` zurückgibt, wenn Projekt 99 nicht existiert — derselbe Status wie bei einer fehlenden Aufgabe. Aufrufer können "Projekt fehlt" nicht von "Aufgabe fehlt" unterscheiden, ohne das `detail`-Feld der Problem Details zu lesen.

Das Task-Repository setzt das Projekt-Scoping auch auf SQL-Ebene durch:

```php
public function findByProjectAndId(int $projectId, int $taskId): Task
{
    $row = $this->executor->fetchOne(
        'SELECT * FROM tasks WHERE id = ? AND project_id = ?',
        [$taskId, $projectId],
    );
    if ($row === null) {
        throw new TaskNotFoundException($projectId, $taskId);
    }
    return $this->hydrate($row);
}
```

`WHERE id = ? AND project_id = ?` verhindert projektübergreifenden Zugriff — Aufgabe 5 unter Projekt 1 kann nicht über `/projects/2/tasks/5` abgerufen werden, auch wenn Aufgabe 5 existiert.

---

## PATCH: Selektive Feldaktualisierung mit `array_key_exists()`

`PATCH /projects/{projectId}/tasks/{taskId}` akzeptiert beliebige Teilmengen von `title`, `status` und `priority`. Felder, die im Request-Body fehlen, bleiben erhalten.

`isset()` kann nicht zwischen "Schlüssel fehlt" und "Schlüssel vorhanden mit null" unterscheiden. Für PATCH-Semantik ist `array_key_exists()` das richtige Werkzeug:

```php
$title    = null;
$status   = null;
$priority = null;

if (array_key_exists('title', $body)) {
    if (!is_string($body['title']) || trim($body['title']) === '') {
        $errors[] = new ValidationError('title', 'title muss ein nicht-leerer String sein.', 'invalid_value');
    } else {
        $title = trim($body['title']);
    }
}

if (array_key_exists('status', $body)) {
    $validStatuses = ['open', 'in_progress', 'done'];
    if (!is_string($body['status']) || !in_array($body['status'], $validStatuses, true)) {
        $errors[] = new ValidationError('status', 'status muss eines sein von: open, in_progress, done.', 'invalid_value');
    } else {
        $status = $body['status'];
    }
}

if (array_key_exists('priority', $body)) {
    if (!is_int($body['priority'])) {
        $errors[] = new ValidationError('priority', 'priority muss eine Ganzzahl sein.', 'invalid_type');
    } else {
        $priority = $body['priority'];
    }
}
```

`$title`, `$status` und `$priority` bleiben `null`, wenn der Schlüssel fehlt. Das Repository interpretiert `null` als "nicht ändern":

```php
public function update(int $projectId, int $taskId, ?string $title, ?string $status, ?int $priority, string $now): Task
{
    $existing    = $this->findByProjectAndId($projectId, $taskId);
    $newTitle    = $title    ?? $existing->title;
    $newStatus   = $status   ?? $existing->status;
    $newPriority = $priority ?? $existing->priority;

    $this->executor->execute(
        'UPDATE tasks SET title = ?, status = ?, priority = ?, updated_at = ? WHERE id = ? AND project_id = ?',
        [$newTitle, $newStatus, $newPriority, $now, $taskId, $projectId],
    );

    return $this->findByProjectAndId($projectId, $taskId);
}
```

Der Null-Coalescing-Operator `??` führt bereitgestellte Werte mit dem vorhandenen Datensatz zusammen. Es wird immer genau ein `UPDATE` ausgeführt (keine dynamische Spaltenliste erforderlich) — der vorhandene Wert ersetzt sich einfach selbst, wenn ein Feld fehlt.

---

## `is_int()` für priority: Ablehnung von Floats und Strings aus JSON

JSON `1` wird als PHP `int` dekodiert, aber `1.0` als `float` und `"1"` als `string`. `is_int()` akzeptiert nur die Integer-Form:

```php
if (isset($body['priority'])) {
    if (!is_int($body['priority'])) {
        $errors[] = new ValidationError('priority', 'priority muss eine Ganzzahl sein.', 'invalid_type');
    } else {
        $priority = $body['priority'];
    }
}
```

`is_numeric()` würde `"1"` und `1.0` zulassen — für strenge Nur-Integer-Validierung `is_int()` verwenden. Hinweis: `priority` ist bei der Erstellung optional (Standardwert `0`); bei PATCH gilt dieselbe Prüfung innerhalb des `array_key_exists('priority', $body)`-Blocks.

---

## Status-Allowlist-Validierung

Der Status wird gegen eine explizite Allowlist validiert, bevor er die DB erreicht:

```php
$validStatuses = ['open', 'in_progress', 'done'];
if (!is_string($body['status']) || !in_array($body['status'], $validStatuses, true)) {
    $errors[] = new ValidationError('status', 'status muss eines sein von: open, in_progress, done.', 'invalid_value');
}
```

`in_array(..., true)` — strikter Vergleich — stellt sicher, dass der Wert ein String ist, der einem der erlaubten Zustände entspricht. Der DB-`CHECK`-Constraint bietet eine zweite Verteidigungsebene, aber die Prüfung auf Anwendungsebene liefert ein strukturiertes `422` mit einer aussagekräftigen Fehlermeldung anstelle eines rohen DB-Fehlers.

---

## Statusfilter für Aufgabenauflistung

`GET /projects/{projectId}/tasks?status=open` filtert Aufgaben nach Status. Der Query-String wird mit `QueryStringParser::string()` gelesen:

```php
$status = QueryStringParser::string($request, 'status');

$validStatuses = ['open', 'in_progress', 'done'];
if ($status !== null && !in_array($status, $validStatuses, true)) {
    throw new ValidationException([
        new ValidationError('status', 'status muss eines sein von: open, in_progress, done.', 'invalid_value'),
    ]);
}
```

`QueryStringParser::string()` gibt `null` zurück, wenn der Parameter fehlt — dann wird kein Filter angewendet. Ein ungültiger Wert gibt `422 Unprocessable Entity` zurück, anstatt stillschweigend eine leere Liste zurückzugeben.

Das Repository baut die WHERE-Klausel dynamisch auf:

```php
public function findByProject(int $projectId, ?string $status = null, int $limit = 20, int $offset = 0): array
{
    $where  = ['project_id = ?'];
    $params = [$projectId];

    if ($status !== null) {
        $where[]  = 'status = ?';
        $params[] = $status;
    }

    $sql = 'SELECT * FROM tasks WHERE ' . implode(' AND ', $where)
        . ' ORDER BY priority DESC, created_at ASC LIMIT ? OFFSET ?';
    $params[] = $limit;
    $params[] = $offset;

    return array_map($this->hydrate(...), $this->executor->fetchAll($sql, $params));
}
```

Aufgaben werden nach `priority DESC` (höhere Priorität zuerst) sortiert, dann nach `created_at ASC` (ältere Aufgaben zuerst bei gleicher Priorität).

---

## `204 No Content` für DELETE

DELETE-Antworten haben keinen Body. `JsonResponseFactory::createEmpty(204)` erzeugt eine `204 No Content`-Antwort:

```php
private function deleteTask(ServerRequestInterface $request): ResponseInterface
{
    $params    = (array) $request->getAttribute(Router::PARAMETERS_ATTRIBUTE);
    $projectId = (int) ($params['projectId'] ?? 0);
    $taskId    = (int) ($params['taskId'] ?? 0);

    $this->projects->findById($projectId);
    $this->tasks->delete($projectId, $taskId);

    return $this->json->createEmpty(204);
}
```

Das Task-Repository prüft die Existenz vor dem Löschen:

```php
public function delete(int $projectId, int $taskId): void
{
    $this->findByProjectAndId($projectId, $taskId);  // wirft TaskNotFoundException wenn nicht vorhanden
    $this->executor->execute('DELETE FROM tasks WHERE id = ? AND project_id = ?', [$taskId, $projectId]);
}
```

Wenn die Aufgabe nicht existiert (oder einem anderen Projekt gehört), wird `TaskNotFoundException` ausgelöst, bevor ein DELETE ausgeführt wird, und der Client erhält `404 Not Found`.

---

## Verwendete integrierte NENE2-Komponenten

| Komponente | Zweck |
|---|---|
| `PaginationQueryParser::parse()` | Liest `?limit=` und `?offset=` mit sicheren Standardwerten |
| `PaginationResponse` | Erzeugt den Envelope `{ items, total, limit, offset }` |
| `ValidationException` / `ValidationError` | Strukturiertes `422` mit `errors`-Array |
| `QueryStringParser::string()` | Liest einen benannten Query-String-Parameter, gibt `null` zurück, wenn er fehlt |
| `JsonRequestBodyParser::parse()` | Dekodiert JSON-Body |
| `JsonResponseFactory::create()` | Kodiert JSON-Antwort |
| `JsonResponseFactory::createEmpty()` | Erzeugt eine Antwort ohne Body (z. B. `204`) |
| `Router::PARAMETERS_ATTRIBUTE` | Schlüssel des Request-Attributs, über das die Pfadparameter gelesen werden |

---

## Verwandte Anleitungen

- [`note-management-ownership.md`](note-management-ownership.md) — IDOR-Prävention mit `WHERE id = ? AND owner_id = ?`
- [`contact-management.md`](contact-management.md) — Viele-zu-viele-Beziehungen, Suchfilterung
- [`document-versioning.md`](document-versioning.md) — Append-only-Versionierung mit `is_current`-Flag
- [`scheduled-reminders.md`](scheduled-reminders.md) — V::userId()-Header-Validierungsmuster
