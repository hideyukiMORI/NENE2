# How-to: Geräteübergreifende Sitzungsverwaltung

> **Muster erprobt durch FT186 sessionlog** — Sitzungsverfolgung über mehrere Geräte, IDOR-Prävention, Mass-Assignment-Guard, Widerruf ohne Timing-Oracle.

---

## Was behandelt wird

Mit einer Sitzungsverwaltung für mehrere Geräte können Benutzer:

1. **Sitzungen erstellen** beim Login (jedes Gerät erhält sein eigenes Token)
2. **Aktive Sitzungen auflisten**, begrenzt auf ihre Benutzer-ID
3. **Eine einzelne Sitzung widerrufen** (von einem Gerät abmelden)
4. **Alle außer der aktuellen widerrufen** (von allen anderen Geräten abmelden)

Demonstrierte Sicherheitsgarantien:

| Problem | Technik |
|---|---|
| IDOR-Prävention | Alle Mutationen sind beschränkt auf `WHERE token = ? AND user_id = ?` |
| Mass Assignment | `token`, `user_id`, `created_at`, `revoked_at` nur serverseitig gesetzt |
| Eigentümer-Oracle | Generisches 404 für alle Fehler — kein Rückschluss auf den Eigentümer |
| Integer-Überlauf | `V::queryInt()` strlen-Guard mit maximal 18 Ziffern |
| Typverwechslung | `V::str()` lehnt `device_name`/`ip_address` ab, wenn sie keine Strings sind |
| Token-Entropie | `bin2hex(random_bytes(32))` — 256-Bit, 64 Hex-Zeichen |
| SQL-Injection | Parametrisierte PDO-Abfragen + `/^[0-9a-f]{64}$/`-Gate |

---

## Schema

```sql
CREATE TABLE sessions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,
    token       TEXT    NOT NULL UNIQUE,
    device_name TEXT,
    ip_address  TEXT,
    last_active TEXT    NOT NULL,
    created_at  TEXT    NOT NULL,
    revoked_at  TEXT    -- NULL = aktiv
);
```

`revoked_at IS NULL` ist die Bedingung für aktive Sitzungen. Soft Delete bewahrt die Audit-Historie.

---

## API-Design

| Methode | Pfad | Header | Beschreibung |
|---|---|---|---|
| `POST` | `/sessions` | `X-User-Id` | Sitzung erstellen |
| `GET` | `/sessions` | `X-User-Id` | Eigene aktive Sitzungen auflisten |
| `DELETE` | `/sessions/{token}` | `X-User-Id` | Eine Sitzung widerrufen |
| `DELETE` | `/sessions` | `X-User-Id` + `X-Current-Session` | Alle außer der aktuellen widerrufen |

---

## Kernmuster: 256-Bit-Token-Generierung

```php
public function create(int $userId, ?string $deviceName, ?string $ipAddress): Session
{
    $token = bin2hex(random_bytes(32)); // 256-Bit-Entropie, 64 Hex-Zeichen
    $now   = $this->now();

    $stmt = $this->pdo->prepare(
        'INSERT INTO sessions (user_id, token, device_name, ip_address, last_active, created_at)
         VALUES (:user_id, :token, :device_name, :ip_address, :now, :now2)',
    );
    $stmt->execute([...]);
    // ...
}
```

`bin2hex(random_bytes(32))` erzeugt 64 Hex-Zeichen in Kleinschreibung aus einer kryptographisch sicheren Quelle. Für neue Tokens niemals vom Client gelieferte Werte akzeptieren.

---

## Kernmuster: IDOR-Prävention

```php
// FALSCH — lässt jeden authentifizierten Benutzer jede Sitzung widerrufen
UPDATE sessions SET revoked_at = ? WHERE token = ?

// RICHTIG — muss die Sitzung besitzen
public function revokeForUser(string $token, int $userId): bool
{
    $stmt = $this->pdo->prepare(
        'UPDATE sessions SET revoked_at = :now
         WHERE token = :token AND user_id = :user_id AND revoked_at IS NULL',
    );
    $stmt->execute(['now' => $this->now(), 'token' => $token, 'user_id' => $userId]);

    return $stmt->rowCount() > 0;
}
```

`rowCount() > 0` ergibt `false`, wenn das Token existiert, aber einem anderen Benutzer gehört — der Handler antwortet mit einem generischen 404 (siehe Timing-Oracle-Abschnitt).

---

## Kernmuster: Mass-Assignment-Guard

```php
// POST /sessions Handler — Angreifer-Body: {"token": "custom", "user_id": 999, "revoked_at": "now"}
private function handleCreate(ServerRequestInterface $request): ResponseInterface
{
    // userId kommt aus X-User-Id-Header — niemals aus Body
    $userId = V::userId($request->getHeaderLine('X-User-Id'));

    $body = $this->parseBody($request);

    // Nur sichere, validierte Felder werden weitergegeben
    $deviceName = V::str($body['device_name'] ?? null, 200);
    $ipAddress  = V::str($body['ip_address'] ?? null, 45);

    // token, user_id, created_at, revoked_at werden vom Repository gesetzt — nicht aus Body
    $session = $this->repository->create($userId, $deviceName, $ipAddress);

    return $this->responseFactory->create($session->toArray(), 201);
}
```

---

## Kernmuster: Timing-Oracle-Prävention

```php
private function handleRevokeOne(ServerRequestInterface $request): ResponseInterface
{
    $userId   = V::userId($request->getHeaderLine('X-User-Id'));
    $rawToken = Router::param($request, 'token');

    // VULN-I: ungültiges Format → sofort 404 (keine DB-Abfrage)
    if ($rawToken === null || !preg_match('/^[0-9a-f]{64}$/', $rawToken)) {
        return $this->responseFactory->create(['error' => 'Session not found.'], 404);
    }

    // IDOR-Guard: revokeForUser gibt false zurück wenn:
    //   - Token existiert nicht
    //   - Token gehört einem anderen Benutzer
    //   - Token ist bereits widerrufen
    // Alle Fälle geben dasselbe 404 zurück — kein Eigentümerschafts-Oracle
    $revoked = $this->repository->revokeForUser($rawToken, $userId);

    if (!$revoked) {
        return $this->responseFactory->create(['error' => 'Session not found.'], 404);
    }

    return $this->responseFactory->createEmpty(204);
}
```

In der Antwort niemals zwischen "nicht gefunden" und "falscher Benutzer" unterscheiden. Ein Angreifer, der das Token eines Opfers kennt, darf nicht erfahren, ob es aktiv ist oder diesem Benutzer gehört.

---

## Kernmuster: Alle außer der aktuellen widerrufen

```php
public function revokeAllExcept(int $userId, string $currentToken): int
{
    $stmt = $this->pdo->prepare(
        'UPDATE sessions SET revoked_at = :now
         WHERE user_id = :user_id AND token != :current AND revoked_at IS NULL',
    );
    $stmt->execute(['now' => $this->now(), 'user_id' => $userId, 'current' => $currentToken]);

    return $stmt->rowCount();
}
```

Der Aufrufer übergibt das aktuelle Sitzungstoken im `X-Current-Session`-Header. Sowohl `user_id` als auch die Ausschlussbedingung werden in ein und derselben Abfrage durchgesetzt.

---

## Kernmuster: Überlaufsichere Limit-Validierung

```php
// VULN-A: V::queryInt lehnt >18 Ziffern ab — verhindert stillen PHP-Int-Überlauf
// VULN-F: ctype_digit ist O(n) — kein Regex-Backtracking-Risiko
$limit = V::queryInt($params, 'limit', 1, self::MAX_LIMIT, self::DEFAULT_LIMIT);

if ($limit === null) {
    return $this->responseFactory->create(
        ['error' => sprintf('limit must be between 1 and %d.', self::MAX_LIMIT)],
        422,
    );
}
```

`V::queryInt()` lehnt negative Zahlen, Floats, Hex-Strings (`0x10`) und Zahlen mit mehr als 18 Ziffern ab.

---

## Route-Token-Validierung

Das Token-Format immer im Route-Handler validieren, bevor die DB abgefragt wird:

```php
private const TOKEN_PATTERN = '/^[0-9a-f]{64}$/';

// Im Handler:
if ($rawToken === null || !preg_match(self::TOKEN_PATTERN, $rawToken)) {
    return $this->responseFactory->create(['error' => 'Session not found.'], 404);
}
```

Das blockiert SQL-Injection-Strings, Path-Traversal-Versuche und Tokens falscher Länge vor jeder Datenbankinteraktion.

---

## Testergebnisse (FT186)

```
54 Tests / 116 Assertions — alle PASS
PHPStan Level 8 — keine Fehler
PHP CS Fixer — sauber
```

Abdeckung von VULN-A bis VULN-L (G, J und K werden hier nicht abgedeckt):

| Vuln | Muster | Test |
|---|---|---|
| A | Überlauf durch 19-stelliges limit | `testVulnALimitOverflow19Digits` |
| B | Typverwechslung bei device_name | `testVulnBDeviceNameAsInteger` |
| C | SQL-Injection im Token | `testVulnCSqlInjectionToken` |
| D | limit negativ, als Float oder als Hex | `testVulnDNegativeLimitRejected` |
| E | IDOR-Widerruf | `testVulnECannotRevokeOtherUsersSession` |
| F | ReDoS-ähnliches langes limit | `testVulnFVeryLongLimitRejected` |
| H | Timing-Oracle | `testVulnHSameResponseForAlreadyRevokedAndCrossUser` |
| I | leeres/kurzes/Traversal-Token | `testVulnIEmptyTokenSegmentNotMatched` |
| L | Mass Assignment | `testVulnLTokenFromBodyIsIgnored` |

Quelle: [`../NENE2-FT/sessionlog/`](https://github.com/hideyukiMORI/NENE2-examples/tree/main/sessionlog)
