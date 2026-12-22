# How-to: Kommentar-Thread-API

Diese Anleitung demonstriert ressourcenbezogene Kommentar-Threads mit Paginierung, Löschen nur durch den Autor und Admin-Override.

## Musterübersicht

- Kommentare gehören zu einer Ressource (identifiziert durch eine ganzzahlige ID).
- Jeder authentifizierte Benutzer kann einen Kommentar zu einer beliebigen Ressource posten.
- Kommentare sind öffentlich lesbar (zum Auflisten ist keine Authentifizierung erforderlich).
- Autoren können ihre eigenen Kommentare löschen; Admins können alle Kommentare löschen.
- Paginierung über `limit`- und `offset`-Query-Parameter.

## Schema

```sql
CREATE TABLE IF NOT EXISTS comments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    resource_id INTEGER NOT NULL,
    user_id     INTEGER NOT NULL,
    body        TEXT    NOT NULL,
    created_at  TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_comments_resource ON comments (resource_id, id ASC);
```

## Paginierungs-Muster

```php
$stmt = $this->pdo->prepare(
    'SELECT * FROM comments WHERE resource_id = :rid ORDER BY id ASC LIMIT :lim OFFSET :off'
);
$stmt->bindValue(':rid', $resourceId, PDO::PARAM_INT);
$stmt->bindValue(':lim', $limit, PDO::PARAM_INT);
$stmt->bindValue(':off', $offset, PDO::PARAM_INT);
```

Die Antwort enthält `total` (Anzahl aller Kommentare für die Ressource), `limit` und `offset`, sodass Clients Paginierungssteuerelemente aufbauen können:

```json
{
  "comments": [...],
  "total": 42,
  "limit": 20,
  "offset": 0
}
```

## Begrenzung von limit und offset

Ungültige limit/offset-Werte fallen stillschweigend auf die Standardwerte zurück, und Werte außerhalb des zulässigen Bereichs werden auf den jeweiligen Grenzwert gesetzt:

```php
private function clampInt(string $raw, int $default, int $min, int $max): int
{
    if (!ctype_digit($raw) && $raw !== '') {
        return $default;
    }
    $val = $raw !== '' ? (int) $raw : $default;
    return min(max($val, $min), $max);
}
```

`ctype_digit()` wird anstelle eines regulären Ausdrucks verwendet, um ReDoS über den Query-String zu vermeiden.

## IDOR: Löschen nur durch den Autor

Nicht-Admin-Benutzer können nur ihre eigenen Kommentare löschen. Der Versuch, den Kommentar eines anderen Benutzers zu löschen, wird mit 404 beantwortet (nicht mit 403):

```php
if (!$isAdmin && (int) $comment['user_id'] !== $userId) {
    return false;  // → 404
}
```

## Ressourcenisolation

Alle Listenabfragen enthalten `WHERE resource_id = :rid`, damit Kommentare zu Ressource 1 nie mit denen zu Ressource 2 vermischt werden.

## Validierungsregeln

| Feld | Regel |
|------|-------|
| `X-User-Id` | Erforderlich für POST/DELETE; `ctype_digit`, >0 |
| `body` | Nicht leer, max. 2000 Zeichen |
| `{resourceId}`-Pfad | `ctype_digit`, max. 18 Zeichen, >0; sonst 404 |
| `limit`-Query | Ganzzahl 1–100; Standard 20 |
| `offset`-Query | Nicht negative Ganzzahl; Standard 0 |

## Routen

```
POST   /resources/{resourceId}/comments  Kommentar posten (X-User-Id erforderlich)
GET    /resources/{resourceId}/comments  Kommentare auflisten (paginiert, öffentlich)
DELETE /comments/{id}                   Kommentar löschen (Autor oder Admin)
```

## Siehe auch

- FT211-Quelle: `../NENE2-FT/commentlog/`
- Verwandt: `docs/howto/note-taking.md` (FT202, Notiz-CRUD)
- Verwandt: `docs/howto/leaderboard-ranking.md` (FT206, ressourcenbezogene Daten)
