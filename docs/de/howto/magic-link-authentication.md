# How-to: Magic-Link-Authentifizierung

> **FT-Referenz**: FT309 (`NENE2-FT/magiclog`) — Magic-Link-Authentifizierung: Token als SHA-256-Hash gespeichert (niemals im Klartext), 15-Minuten-TTL, used_at verhindert Wiederverwendung, Ablauf vor used_at geprüft, Session-Token mit 64+ Hex-Zeichen als SHA-256-Hash gespeichert, widerrufene/abgelaufene Sessions abgelehnt, immer 202 bei /auth/request (Schutz vor Benutzer-Enumeration), Bearer-Token erforderlich (X-User-Id-Header ignoriert), V-01 bis V-12 alle SAFE, 43 Tests / 91 Assertions PASS.

Diese Anleitung zeigt, wie ein passwortloses Magic-Link-Authentifizierungssystem aufgebaut wird, bei dem die Sicherheit von Token-Entropie, Hash-Speicherung, kurzer TTL und erzwungener Einmalnutzung abhängt.

## Schema

```sql
CREATE TABLE users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    email      TEXT    NOT NULL UNIQUE,
    created_at TEXT    NOT NULL
);

CREATE TABLE magic_links (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    token_hash TEXT    NOT NULL UNIQUE,   -- SHA-256(raw_token)
    expires_at TEXT    NOT NULL,          -- now + 15 Minuten
    used_at    TEXT,                      -- bei erster erfolgreicher Verifizierung gesetzt
    created_at TEXT    NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE auth_sessions (
    id                 INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id            INTEGER NOT NULL,
    session_token_hash TEXT    NOT NULL UNIQUE,   -- SHA-256(raw_token)
    expires_at         TEXT    NOT NULL,
    revoked_at         TEXT,
    created_at         TEXT    NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);
```

Sowohl `magic_links.token_hash` als auch `auth_sessions.session_token_hash` speichern SHA-256-Hashes. Rohe Tokens werden niemals gespeichert.

## Endpunkte

| Methode | Pfad | Auth | Beschreibung |
|--------|------|------|-------------|
| `POST` | `/auth/request` | — | Magic-Link anfordern (immer 202) |
| `POST` | `/auth/verify` | — | Token verifizieren → Session |
| `POST` | `/auth/logout` | `Bearer` | Session widerrufen |
| `GET` | `/me` | `Bearer` | Aktuellen Benutzer abrufen |

## Token-Generierung und Hashing

```php
// 64 Hex-Zeichen generieren (256-Bit-Entropie)
$rawToken   = bin2hex(random_bytes(32));
$tokenHash  = hash('sha256', $rawToken);
$expiresAt  = (new \DateTimeImmutable())->modify('+15 minutes')->format('c');

$this->repo->createMagicLink($userId, $tokenHash, $expiresAt);

// Rohes Token an Aufrufer zurückgeben (wird per E-Mail an Benutzer gesendet)
return ['token' => $rawToken];
```

Das rohe Token wird an den Aufrufer zurückgegeben, der es dem Benutzer als URL-Parameter in der E-Mail sendet. Nur der SHA-256-Hash wird gespeichert. `UNIQUE(token_hash)` stellt sicher, dass keine zwei Zeilen denselben Hash haben.

## Session-Token

```php
$rawSessionToken  = bin2hex(random_bytes(32)); // 64 Hex-Zeichen
$sessionTokenHash = hash('sha256', $rawSessionToken);
$sessionExpiry    = (new \DateTimeImmutable())->modify('+24 hours')->format('c');

$this->repo->createSession($userId, $sessionTokenHash, $sessionExpiry);

return ['session_token' => $rawSessionToken]; // einmal zurückgegeben, dann nur noch Hash
```

Session-Token: 64 Hex-Zeichen = 256 Bit Entropie. Als SHA-256-Hash gespeichert. Die Länge von 64 Zeichen wird durch die Entropiequelle garantiert (`bin2hex(random_bytes(32))`).

## Verifizierung — Reihenfolge der Prüfungen ist wichtig

```php
// 1. Nach Hash suchen
$magicLink = $this->repo->findByTokenHash(hash('sha256', $token));
if ($magicLink === null) {
    return 401; // nicht gefunden
}

// 2. Ablauf ZUERST prüfen
if ($magicLink['expires_at'] < date('c')) {
    return 401; // 'expired' in Fehlermeldung
}

// 3. used_at ZWEITES prüfen
if ($magicLink['used_at'] !== null) {
    return 401; // 'already been used' in Fehlermeldung
}

// 4. Als verwendet markieren
$this->repo->markUsed($magicLink['id'], date('c'));

// 5. Session erstellen
```

Ablauf wird **vor** `used_at` geprüft. Wenn ein Token sowohl abgelaufen als auch verwendet ist, lautet der Fehler "expired" — nicht "already been used". So kann ein Angreifer nicht aus der Fehlermeldung ablesen, ob ein abgelaufenes Token jemals verwendet wurde.

## Benutzer-Enumerations-Prävention — Immer 202

```php
public function handleRequest(ServerRequestInterface $request): ResponseInterface
{
    $email = $body['email'] ?? '';
    
    $user = $this->repo->findUserByEmail($email);
    if ($user !== null) {
        // Magic-Link erstellen und (in Produktion) E-Mail senden
        $rawToken = bin2hex(random_bytes(32));
        $this->repo->createMagicLink($user['id'], hash('sha256', $rawToken), ...);
    }
    // Immer 202 zurückgeben, unabhängig davon, ob die E-Mail existiert
    return $this->json->create(['message' => 'If registered, a magic link has been sent.'], 202);
}
```

Anfragen für nicht registrierte E-Mail-Adressen erhalten dieselbe 202-Antwort wie Anfragen für registrierte. Die Meldung "E-Mail nicht gefunden" wird niemals zurückgegeben.

## Session-Validierung

```php
$token = substr($authHeader, 7); // 'Bearer ' entfernen
$tokenHash = hash('sha256', $token);
$session = $this->repo->findSessionByHash($tokenHash);

if ($session === null) {
    return 401; // Session nicht gefunden
}
if ($session['revoked_at'] !== null) {
    return 401; // 'revoked'
}
if ($session['expires_at'] < date('c')) {
    return 401; // 'expired'
}
```

Drei Session-Prüfungen: Existenz → widerrufen → abgelaufen. Durch Logout widerrufene Sessions geben "revoked" zurück — im Unterschied zu "expired", damit die Fehlermeldungen eindeutig sind.

## X-User-Id-Header für Auth ignoriert

Der `/me`-Endpunkt erfordert ein gültiges `Bearer`-Session-Token. Der `X-User-Id`-Header (der von anderen Endpunkten als bequeme Form der Authentifizierung verwendet wird) wird hier explizit ignoriert:

```php
// Nur Bearer-Token-Authentifizierung — X-User-Id wird nicht akzeptiert
$authHeader = $request->getHeaderLine('Authorization');
if (!str_starts_with($authHeader, 'Bearer ')) {
    return 401;
}
```

---

## Schwachstellenbewertung

### V-01 — Abgelaufenes Token vor used_at-Prüfung abgelehnt ✅ SAFE

**Risiko**: Token ist sowohl abgelaufen als auch verwendet; ein Angreifer, der es ausprobiert, erhält einen "already been used"-Fehler, der enthüllt, dass es verwendet wurde.
**Befund**: SAFE — Ablauf wird zuerst geprüft. Tokens, die sowohl abgelaufen als auch verwendet sind, geben "expired" zurück.

---

### V-02 — Session-Token als Hash gespeichert ✅ SAFE

**Risiko**: DB-Breach enthüllt Session-Tokens.
**Befund**: SAFE — `session_token_hash = SHA-256(raw_token)`. Rohes Token nicht in DB.

---

### V-03 — Verwendeter Magic-Link kann nicht wiederverwendet werden ✅ SAFE

**Risiko**: Angreifer erfasst die Magic-Link-URL und verwendet sie, nachdem der vorgesehene Benutzer sie genutzt hat.
**Befund**: SAFE — `used_at` wird bei erster Verwendung gesetzt; zweiter Versuch gibt 401 "already been used" zurück.

---

### V-04 — Logout macht Session ungültig ✅ SAFE

**Risiko**: Session-Cookie/Token funktioniert nach Logout weiterhin.
**Befund**: SAFE — Logout setzt `revoked_at`; ein nachfolgender Aufruf von `/me` mit dem Token gibt 401 "revoked" zurück.

---

### V-05 — Nicht existierende E-Mail gibt 202 zurück ✅ SAFE

**Risiko**: Angreifer prüft, welche E-Mails registriert sind, indem er verschiedene Fehlerantworten beobachtet.
**Befund**: SAFE — `/auth/request` gibt immer 202 mit demselben Body zurück. Kein "not found"-Leck.

---

### V-06 — Widerrufene Session abgelehnt ✅ SAFE

**Risiko**: Manuell widerrufene Session gewährt weiterhin Zugriff.
**Befund**: SAFE — `revoked_at`-Prüfung verweigert Zugriff; Fehlermeldung lautet "revoked".

---

### V-07 — Abgelaufene Session abgelehnt ✅ SAFE

**Risiko**: Eine vor langer Zeit erstellte Session funktioniert noch.
**Befund**: SAFE — `expires_at`-Prüfung verweigert Zugriff; Fehlermeldung lautet "expired".

---

### V-08 — Magic-Link-Token als Hash gespeichert ✅ SAFE

**Risiko**: DB-Breach enthüllt Magic-Link-Tokens; Angreifer authentifiziert sich als beliebiger Benutzer.
**Befund**: SAFE — `token_hash = SHA-256(raw_token)`. Rohes Token nicht in DB.

---

### V-09 — Magic-Link läuft innerhalb von 15 Minuten ab ✅ SAFE

**Risiko**: Langlebiger Magic-Link ermöglicht verzögertes Abfangen und Replay.
**Befund**: SAFE — TTL ≤ 900 Sekunden (15 Minuten) durch Test bestätigt.

---

### V-10 — Session hat Ablaufzeit ✅ SAFE

**Risiko**: Session läuft nie ab; alte Tokens bleiben unbegrenzt gültig.
**Befund**: SAFE — `expires_at` wird bei der Session-Erstellung auf einen Zeitpunkt in der Zukunft gesetzt; nachweislich nicht null.

---

### V-11 — Session-Token hat ausreichende Entropie ✅ SAFE

**Risiko**: Ein kurzes Session-Token lässt sich per Brute-Force erraten.
**Befund**: SAFE — `bin2hex(random_bytes(32))` = 64 Hex-Zeichen = 256-Bit-Entropie.

---

### V-12 — X-User-Id-Header kann Auth nicht umgehen ✅ SAFE

**Risiko**: `X-User-Id: 1`-Header gewährt Zugriff auf `/me` ohne gültige Session.
**Befund**: SAFE — `/me` erfordert `Authorization: Bearer <token>`. X-User-Id wird ignoriert.

---

### VULN-Zusammenfassung

| ID | Schwachstelle | Befund |
|----|---------------|---------|
| V-01 | Reihenfolge von Ablauf- und used_at-Prüfung | ✅ SAFE |
| V-02 | Session-Token im Klartext in DB | ✅ SAFE |
| V-03 | Wiederverwendung eines bereits verwendeten Magic-Links | ✅ SAFE |
| V-04 | Session gültig nach Logout | ✅ SAFE |
| V-05 | E-Mail-Enumeration | ✅ SAFE |
| V-06 | Zugriff mit widerrufener Session | ✅ SAFE |
| V-07 | Zugriff mit abgelaufener Session | ✅ SAFE |
| V-08 | Magic-Link-Token im Klartext in DB | ✅ SAFE |
| V-09 | Magic-Link-TTL > 15 Min | ✅ SAFE |
| V-10 | Keine Session-Ablaufzeit | ✅ SAFE |
| V-11 | Geringe Entropie beim Session-Token | ✅ SAFE |
| V-12 | X-User-Id-Bypass | ✅ SAFE |

**12 SAFE, 0 EXPOSED**

---

## Was man NICHT tun sollte

| Anti-Pattern | Risiko |
|---|---|
| Rohes Magic-Link-Token in DB speichern | DB-Breach ermöglicht Authentifizierung als beliebiger Benutzer |
| Rohes Session-Token in DB speichern | DB-Breach ermöglicht einem Angreifer die Übernahme aller aktiven Sessions |
| used_at vor expires_at prüfen | Fehlermeldung verrät, ob ein abgelaufenes Token verwendet wurde |
| Fehler für nicht existierende E-Mail zurückgeben | Angreifer enumeriert registrierte E-Mails |
| Keine TTL für Magic-Links | Unbegrenzt gültige Tokens; verzögerter Abfangangriff |
| Keine Session-Ablaufzeit | Sessions bleiben unbegrenzt gültig |
| X-User-Id anstelle eines Bearer-Tokens akzeptieren | Headerbasierter Auth-Bypass ohne Token |
| Token mit geringer Entropie (`rand()` oder nur 8 Zeichen) | Per Brute-Force erratbare Tokens |
| Denselben Magic-Link für mehrere Sessions wiederverwenden | Die Offenlegung eines einzigen Tokens ermöglicht es einem Angreifer, weitere Sessions zu erstellen |
