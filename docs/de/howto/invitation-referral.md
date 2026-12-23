# How-to: Einladungs-/Empfehlungs-API

Diese Anleitung zeigt, wie mit NENE2 ein tokenbasiertes Einladungssystem mit Ablaufdatum und Einmalnutzung aufgebaut wird.
Das Muster wird im **invitelog**-Field-Trial (FT221) demonstriert.

## Funktionen

- Einladungs-Token generieren (`bin2hex(random_bytes(16))` = 32 Hex-Zeichen in Kleinschreibung)
- Ablaufdatum pro Einladung festlegen (ISO 8601)
- Einladung annehmen/nutzen (einmalig, speichert den Eingeladenen)
- Benutzerbezogene Einladungsliste (IDOR-Prävention: Benutzer können nur ihre eigene Liste einsehen)
- Status-Lebenszyklus: `pending → used` (Ablauf wird bei der Nutzung erkannt)

## Schema

```sql
CREATE TABLE IF NOT EXISTS invitations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    token       TEXT    NOT NULL UNIQUE,
    inviter_id  INTEGER NOT NULL,
    invitee_id  INTEGER,
    status      TEXT    NOT NULL DEFAULT 'pending',
    expires_at  TEXT    NOT NULL,
    used_at     TEXT,
    created_at  TEXT    NOT NULL
);
```

## Endpunkte

| Methode | Pfad | Auth | Beschreibung |
|--------|------|------|-------------|
| `POST` | `/invitations` | Benutzer | Einladung erstellen (gibt Token zurück) |
| `GET` | `/invitations/{token}` | Öffentlich (Token = Secret) | Einladungsstatus abrufen |
| `POST` | `/invitations/{token}/use` | Benutzer | Einladung annehmen |
| `GET` | `/users/{userId}/invitations` | Benutzer (nur für sich selbst) | Eigene Einladungen auflisten |

## Token-Generierung

```php
$token = bin2hex(random_bytes(16)); // 32 Kleinbuchstaben-Hex-Zeichen, kryptografisch sicher
```

Das Token im Pfad wird gegen dieses Muster validiert:

```php
/** Token: 32 Kleinbuchstaben-Hex-Zeichen (16 zufällige Bytes) */
public const string TOKEN_PATTERN = '/\A[0-9a-f]{32}\z/';
```

## Einmalnutzungs-Logik

```php
/** @return 'ok'|'not_found'|'already_used'|'expired' */
public function use(string $token, int $inviteeId): string
{
    $inv = $this->findByToken($token);
    if ($inv === null) return 'not_found';
    if ($inv['status'] === 'used') return 'already_used'; // → 409
    if ($inv['expires_at'] < $this->now()) return 'expired'; // → 409

    // Als genutzt markieren + Eingeladenen aufzeichnen
    $this->pdo->prepare(
        "UPDATE invitations SET status = 'used', invitee_id = :iid, used_at = :now WHERE token = :token"
    )->execute([...]);

    return 'ok';
}
```

## IDOR-Prävention

Der Einladungslisten-Endpunkt erlaubt Benutzern nur den Zugriff auf die eigene Liste:

```php
$callerUid = $this->uid($req);
if ($callerUid !== $targetUid) {
    return $this->problem(404, 'not-found', 'User not found.');
}
```

Der `GET /invitations/{token}`-Endpunkt verwendet das Token selbst als Secret — das Wissen um das Token gewährt Zugriff. Dies ist das "Token = Capability"-Muster.

## Sicherheitsmuster

- **`bin2hex(random_bytes(16))`**: Kryptografisch sicheres Token mit 128-Bit-Entropie
- **Token-Mustervalidierung**: `/\A[0-9a-f]{32}\z/` — blockiert SQL-Injection und überlange Token
- **`ctype_digit()`**: ReDoS-sichere Integer-Validierung für Benutzer-ID-Pfadparameter
- **ISO 8601-Ablaufvalidierung**: Regex-Muster + lexikografischer Vergleich (UTC)
- **Ablauf bei Nutzung geprüft**: Die Token-Suche filtert abgelaufene Einladungen nicht heraus; der Ablauf wird erst geprüft, nachdem die Einladung gefunden wurde
