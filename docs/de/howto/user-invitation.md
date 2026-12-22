# Benutzer-Einladungssystem

Neue Benutzer per E-Mail einladen, Ablauf durchsetzen und Missbrauch mit tokenbasierten Einladungen verhindern.

## Überblick

Ein Einladungssystem ermöglicht es bestehenden Benutzern, die Erstellung neuer Konten zu veranlassen. Die wichtigsten Invarianten sind:

- Tokens sind kryptografisch zufällig und nicht erratbar.
- Der Ablauf wird sowohl beim Lesen als auch beim Schreiben geprüft.
- Nur der ursprüngliche Einlader kann eine Einladung stornieren.
- Angenommene und stornierte Tokens können nicht wiederverwendet werden.

## Datenbankschema

```sql
CREATE TABLE users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    email      TEXT    NOT NULL UNIQUE,
    name       TEXT    NOT NULL,
    created_at TEXT    NOT NULL
);

CREATE TABLE invitations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    inviter_id  INTEGER NOT NULL,
    email       TEXT    NOT NULL,
    token       TEXT    NOT NULL UNIQUE,
    status      TEXT    NOT NULL DEFAULT 'pending',
    expires_at  TEXT    NOT NULL,
    accepted_at TEXT,
    created_at  TEXT    NOT NULL,
    FOREIGN KEY (inviter_id) REFERENCES users(id)
);
```

## Token-Generierung

Immer `bin2hex(random_bytes(32))` verwenden — 64 Hex-Zeichen, 256 Bit Entropie:

```php
$token = bin2hex(random_bytes(32));
```

Niemals sequenzielle IDs, UUIDs oder kurze Strings als Einladungstoken verwenden. Ein erratbares Token lässt einen Angreifer jede ausstehende Einladung annehmen.

## Einladung senden

Vor dem Erstellen der Einladung sicherstellen, dass die Ziel-E-Mail noch nicht registriert ist:

```php
// Einladung bereits registrierter Benutzer verhindern
if ($this->repo->findUserByEmail($email) !== null) {
    return $this->problems->create($request, 'conflict', 'Email already registered.', 409, '');
}

$expiresAt = (new \DateTimeImmutable())->modify('+24 hours')->format('Y-m-d H:i:s');
$token     = bin2hex(random_bytes(32));
$invite    = $this->repo->createInvitation($inviterId, $email, $token, $expiresAt, $now);
```

Die Rückgabe von 409 beim Einladen einer registrierten E-Mail verrät dem Einlader den Registrierungsstatus. Das ist in Systemen akzeptabel, die nur auf Einladung zugänglich sind und in denen die Einlader vertrauenswürdige Benutzer sind. In vollständig öffentlichen Systemen sollte in beiden Fällen dieselbe 202-Antwort zurückgegeben werden.

## Einladung annehmen

Ablauf **vor** der Statusprüfung prüfen — eine abgelaufene Einladung muss unabhängig von ihrem Status 410 zurückgeben, nicht 409:

```php
$invite = $this->repo->findByTokenOrNull($token);

if ($invite === null) {
    return $this->problems->create($request, 'not-found', 'Invitation not found.', 404, '');
}

$now = (new \DateTimeImmutable())->format('Y-m-d H:i:s');

if ($invite->isExpired($now)) {
    return $this->problems->create($request, 'gone', 'Invitation has expired.', 410, '');
}

if (!$invite->isPending()) {
    return $this->problems->create($request, 'conflict', 'Invitation is no longer valid.', 409, '');
}
```

`isExpired` vergleicht die Timestamp-Strings direkt — bei Datetime-Strings im Format `Y-m-d H:i:s` entspricht die lexikografische der chronologischen Reihenfolge:

```php
public function isExpired(string $now): bool
{
    return $now >= $this->expiresAt;
}

public function isPending(): bool
{
    return $this->status === 'pending';
}
```

## Einladung stornieren

Die Eigentümerschaft wird über die `inviter_id` aus dem Request-Body durchgesetzt (da in diesem minimalen Beispiel keine Session-/JWT-Middleware vorhanden ist). In der Produktion den Akteur stattdessen aus einem authentifizierten Token ableiten:

```php
if ($invite->inviterId !== $inviterId) {
    return $this->problems->create($request, 'forbidden', 'Only the inviter may cancel this invitation.', 403, '');
}

if (!$invite->isPending()) {
    return $this->problems->create($request, 'conflict', 'Invitation is already ' . $invite->status . '.', 409, '');
}
```

403 (nicht 404) zurückgeben, wenn die Eigentümerschaftsprüfung fehlschlägt — 404 würde zwar verbergen, dass der Angreifer ein echtes Token gefunden hat, aber 403 ist hier semantisch korrekt, da die Ressource existiert, die Aktion aber verboten ist.

## Zustandsmaschine

```
pending ──accept──► accepted
pending ──cancel──► cancelled
```

Sobald eine Einladung `pending` verlässt, sind keine weiteren Übergänge erlaubt. Der Versuch, eine `accepted`- oder `cancelled`-Einladung anzunehmen, gibt 409 zurück, oder 410, wenn sie zusätzlich abgelaufen ist.

## Sicherheitseigenschaften

| Eigenschaft | Implementierung |
|-------------|-----------------|
| Token-Entropie | `bin2hex(random_bytes(32))` — 256 Bit |
| Token-Eindeutigkeit | UNIQUE-Constraint auf `invitations.token` |
| Ablauf beim Lesen | Im Handler vor jedem Schreibvorgang geprüft |
| Wiederverwendungsschutz | `isPending()`-Guard vor Accept/Cancel |
| Durchsetzung der Eigentümerschaft | `inviter_id`-Gleichheitsprüfung → 403 |
| Kein E-Mail-PII-Leak | 409-Body enthüllt die eingeladene E-Mail nicht |
| SQL-Injection | Durchgehend parametrisierte PDO-Abfragen |

## Routenübersicht

| Methode | Pfad | Beschreibung |
|---------|------|--------------|
| `POST` | `/users` | Benutzerkonto erstellen |
| `POST` | `/users/{id}/invitations` | Einladung senden |
| `GET` | `/invitations/{token}` | Einladung anzeigen |
| `POST` | `/invitations/{token}/accept` | Einladung annehmen |
| `DELETE` | `/invitations/{token}` | Einladung stornieren |
