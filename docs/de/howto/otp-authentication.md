# How-to: OTP-Authentifizierungssystem

> **FT-Referenz**: FT290 (`NENE2-FT/otplog`) — OTP-Authentifizierung: 6-stelliger numerischer Code mit SHA-256-Hash-Speicherung, Brute-Force-Sperrung (3 Versuche → 10 Min), OTP-TTL (5 Min), Replay-Angriffs-Prävention via `used_at`, Session-Token mit SHA-256 + Widerruf, Benutzer-Enumerations-Prävention durch einen Request-Endpunkt, der immer 202 zurückgibt, ATK-01 bis ATK-12 PASS, 35 Tests / 44 Assertions PASS.

Diese Anleitung zeigt, wie ein passwortloses OTP-Authentifizierungssystem (Einmalpasswort) erstellt wird, bei dem Benutzer einen 6-stelligen Code erhalten und ihn gegen ein Session-Token eintauschen.

## Schema

```sql
CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    email TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
);

CREATE TABLE otp_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    code_hash TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE otp_sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    session_token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);
```

Wichtige Designpunkte:
- `code_hash` speichert den SHA-256-Hash des OTP, niemals den Rohcode.
- `attempt_count` + `locked_until` implementieren Brute-Force-Sperrung pro OTP-Zeile.
- `used_at` verhindert Replay-Angriffe (OTP kann nur einmal verwendet werden).
- `session_token_hash` speichert den SHA-256-Hash des Session-Tokens; `UNIQUE` verhindert Kollisionen.
- `revoked_at` ermöglicht expliziten Logout ohne Löschen der Zeile.

## Endpunkte

| Methode | Pfad | Auth | Beschreibung |
|--------|------|------|-------------|
| `POST` | `/otp/request` | keine | OTP anfordern (erstellt Benutzer bei Bedarf) |
| `POST` | `/otp/verify` | keine | OTP verifizieren, Session-Token erhalten |
| `GET` | `/otp/session` | `Bearer <token>` | Session-Informationen abrufen |
| `DELETE` | `/otp/session` | `Bearer <token>` | Logout (Session widerrufen) |

## OTP-Generierung — Rohcode niemals speichern

```php
private const int MAX_ATTEMPTS = 3;
private const int OTP_TTL_MINUTES = 5;
private const int LOCK_MINUTES = 10;
private const int SESSION_TTL_HOURS = 24;

$rawCode = str_pad((string) random_int(0, 999999), 6, '0', STR_PAD_LEFT);
$codeHash = hash('sha256', $rawCode);
$this->repository->createOtp($userId, $codeHash, $now);
```

`str_pad` füllt kurze Zahlen mit führenden Nullen auf (gibt `random_int(0, 999999)` z. B. den Wert `42` zurück, wird daraus `'000042'`). Der Rohcode wird an die E-Mail des Benutzers gesendet; nur der Hash wird gespeichert. `random_int()` ist kryptografisch sicher.

## Benutzer-Enumerations-Prävention — Immer 202

```php
// Immer 202 — verhindert Benutzer-Enumeration
// In Produktion: E-Mail senden. In diesem FT geben wir den Code zum Testen zurück.
return $this->responseFactory->create([
    'message' => 'OTP code sent',
    'code' => $rawCode,  // in Produktion entfernen
], 202);
```

Unabhängig davon, ob die E-Mail existiert oder nicht, ist die Antwort immer `202 Accepted`. Ein Angreifer kann „Konto existiert“ nicht von „Konto existiert nicht“ unterscheiden.

## Benutzer bei erster Anfrage automatisch erstellen

```php
public function findOrCreateUser(string $email, string $now): int
{
    $user = $this->findUserByEmail($email);
    if ($user !== null) {
        return (int) $user['id'];
    }
    return $this->executor->insert(
        'INSERT INTO users (email, created_at) VALUES (?, ?)',
        [$email, $now]
    );
}
```

Benutzer werden implizit bei der ersten OTP-Anfrage erstellt — kein separater Registrierungsschritt erforderlich. Der `UNIQUE(email)`-Constraint verhindert Duplikate bei gleichzeitigen Inserts.

## OTP-Verifizierung — Reihenfolge der Prüfungen

```php
// 1. Sperrprüfung (zuerst — vor jedem Code-Vergleich)
if ($otp['locked_until'] !== null && $now < (string) $otp['locked_until']) {
    return $this->responseFactory->create(['error' => 'too many attempts, try again later'], 429);
}

// 2. Ablaufprüfung
if ($now > (string) $otp['expires_at']) {
    return $this->responseFactory->create(['error' => 'code expired'], 401);
}

// 3. Bereits-verwendet-Prüfung
if ($otp['used_at'] !== null) {
    return $this->responseFactory->create(['error' => 'code already used'], 401);
}

// 4. Code-Prüfung mit hash_equals (timing-sicher)
$codeHash = hash('sha256', $code);
if (!hash_equals((string) $otp['code_hash'], $codeHash)) {
    $this->repository->incrementAttempt((int) $otp['id'], $now);
    return $this->responseFactory->create(['error' => 'invalid code'], 401);
}
```

Die Reihenfolge der Prüfungen ist wichtig: Sperre → Ablauf → verwendet → Code. `attempt_count` nur bei einem falschen Code inkrementieren — nicht bei Sperre oder Ablauf.

## Brute-Force-Sperrung

```php
public function incrementAttempt(int $otpId, string $now): void
{
    $otp = $this->executor->fetchOne('SELECT * FROM otp_codes WHERE id = ?', [$otpId]);
    if ($otp === null) {
        return;
    }
    $newCount = (int) $otp['attempt_count'] + 1;
    $lockedUntil = null;
    if ($newCount >= self::MAX_ATTEMPTS) {
        $lockedUntil = date('c', strtotime($now) + self::LOCK_MINUTES * 60);
    }
    $this->executor->execute(
        'UPDATE otp_codes SET attempt_count = ?, locked_until = ? WHERE id = ?',
        [$newCount, $lockedUntil, $otpId]
    );
}
```

Nach `MAX_ATTEMPTS` (3) falschen Codes wird `locked_until` 10 Minuten in die Zukunft gesetzt. Die Sperrprüfung erfolgt vor jedem Code-Vergleich, daher setzen Versuche während der Sperre den Timer nicht zurück.

## Nur neuestes OTP — Neue Anfrage ersetzt alte

```php
public function findLatestOtpForUser(int $userId): ?array
{
    return $this->executor->fetchOne(
        'SELECT * FROM otp_codes WHERE user_id = ? ORDER BY id DESC LIMIT 1',
        [$userId]
    );
}
```

Mehrere OTP-Anfragen erstellen mehrere Zeilen, aber nur die neueste wird zur Verifizierung verwendet. Alte OTPs sind damit faktisch ungültig — werden sie eingereicht, wird 401 zurückgegeben.

## Session-Token — SHA-256 + Widerruf

```php
// Session-Token ausstellen
$rawToken = bin2hex(random_bytes(32));   // 256-Bit-Entropie, 64 Hex-Zeichen
$tokenHash = hash('sha256', $rawToken);
$this->repository->createSession((int) $user['id'], $tokenHash, $now);

return $this->responseFactory->create([
    'session_token' => $rawToken,
    'user_id' => (int) $user['id'],
], 200);
```

Nur der SHA-256-Hash wird gespeichert. Selbst wenn die DB kompromittiert wird, werden die Roh-Tokens nicht offengelegt.

## Bearer-Token-Extraktion

```php
private function extractBearerToken(ServerRequestInterface $request): string
{
    $header = $request->getHeaderLine('Authorization');
    if (!str_starts_with($header, 'Bearer ')) {
        return '';
    }
    return trim(substr($header, 7));
}
```

Ein leerer String nach `Bearer ` (z. B. `Authorization: Bearer `) wird als fehlendes Token behandelt und führt zu 401.

## Logout — Stiller Erfolg

```php
$session = $this->repository->findSessionByTokenHash($tokenHash);
if ($session !== null && $session['revoked_at'] === null) {
    $this->repository->revokeSession($tokenHash, date('c'));
}

return $this->responseFactory->create(['message' => 'logged out'], 200);
```

Der Logout gibt immer 200 zurück — er verrät nicht, ob das Token gültig war. Dies verhindert, dass Angreifer die Gültigkeit von Tokens über den Logout-Endpunkt ausforschen.

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest

### ATK-01 — OTP-Brute-Force 🚫 BLOCKED

**Angriff**: Alle Kombinationen von `000000` bis `999999` nacheinander ausprobieren.
**Ergebnis**: BLOCKED — nach `MAX_ATTEMPTS` (3) falschen Codes wird `locked_until` 10 Minuten in die Zukunft gesetzt. Nachfolgende Versuche geben 429 zurück, bis die Sperre abläuft.

---

### ATK-02 — Replay-Angriff (verwendetes OTP wiederverwenden) 🚫 BLOCKED

**Angriff**: Ein gültiges OTP abfangen und es ein zweites Mal einreichen, nachdem es bereits verwendet wurde.
**Ergebnis**: BLOCKED — `used_at` wird bei der ersten erfolgreichen Verifizierung gesetzt. Ein zweiter Versuch findet `used_at !== null` → 401.

---

### ATK-03 — Benutzer-Enumeration via /otp/request 🚫 BLOCKED

**Angriff**: `/otp/request` mit bekannten und unbekannten E-Mails sondieren, um herauszufinden, welche Konten existieren.
**Ergebnis**: BLOCKED — Anfragen für registrierte und nicht registrierte E-Mail-Adressen liefern immer `202 Accepted` mit identischen Response-Bodys.

---

### ATK-04 — Verifizierung für nicht existierenden Benutzer 🚫 BLOCKED

**Angriff**: `/otp/verify` mit einer E-Mail aufrufen, die kein Konto hat.
**Ergebnis**: BLOCKED — gibt 401 (`invalid code`) zurück, nicht 404 oder 500. Die Antwort enthält weder einen Stack-Trace noch einen Hinweis darauf, ob das Konto existiert.

---

### ATK-05 — SQL-Injection im E-Mail-Feld 🚫 BLOCKED

**Angriff**: `'; DROP TABLE users; --` als E-Mail einreichen.
**Ergebnis**: BLOCKED — `filter_var($email, FILTER_VALIDATE_EMAIL)` lehnt Injection-Strings als ungültiges E-Mail-Format ab, bevor eine DB-Abfrage erfolgt. Alle Abfragen verwenden parametrisierte Anweisungen.

---

### ATK-06 — 5-stelliger Code (zu kurz) 🚫 BLOCKED

**Angriff**: Einen 5-stelligen Code einreichen, um die OTP-Formatprüfung zu umgehen.
**Ergebnis**: BLOCKED — `/^\d{6}$/` erfordert genau 6 Ziffern. Gibt 422 zurück.

---

### ATK-07 — 7-stelliger Code (zu lang) 🚫 BLOCKED

**Angriff**: Einen 7-stelligen Code einreichen, um die Formatvalidierung zu umgehen.
**Ergebnis**: BLOCKED — Dieselbe Regex lehnt Codes ab, die nicht aus genau 6 Ziffern bestehen. Gibt 422 zurück.

---

### ATK-08 — Session-Token-Wiederverwendung nach Logout 🚫 BLOCKED

**Angriff**: Ein Token nach dem Logout verwenden, um den Zugriff aufrechtzuerhalten.
**Ergebnis**: BLOCKED — `revokeSession()` setzt `revoked_at`. Der GET-Handler prüft `$session['revoked_at'] !== null` → 401.

---

### ATK-09 — Zufälliges Token-Raten 🚫 BLOCKED

**Angriff**: Einen zufälligen Hex-String mit 64 Zeichen als Bearer-Token einreichen.
**Ergebnis**: BLOCKED — SHA-256-Hash des zufälligen Tokens stimmt mit keinem `session_token_hash` überein. Gibt 401 zurück. Der Token-Raum umfasst 2^256 Werte.

---

### ATK-10 — Leeres Bearer-Token 🚫 BLOCKED

**Angriff**: `Authorization: Bearer ` senden (leer nach Bearer-Präfix).
**Ergebnis**: BLOCKED — `trim(substr($header, 7))` gibt einen leeren String zurück → `if ($token === '') return 401`.

---

### ATK-11 — Alphabetischer Code (nicht numerisch) 🚫 BLOCKED

**Angriff**: `abcdef` als OTP-Code einreichen.
**Ergebnis**: BLOCKED — `/^\d{6}$/` lässt nur Dezimalziffern zu. Gibt 422 zurück, noch vor jeder DB-Interaktion.

---

### ATK-12 — Neue OTP-Anfrage macht alten Code ungültig 🚫 BLOCKED (by design)

**Angriff**: Ein gültiges OTP erlangen, das Opfer ein neues anfordern lassen, dann den ursprünglichen Code einreichen.
**Ergebnis**: BLOCKED — `findLatestOtpForUser()` ruft nur die neueste Zeile ab (`ORDER BY id DESC LIMIT 1`). Das alte OTP ist überholt; wird es eingereicht, wird 401 zurückgegeben (falscher Code-Hash für das neueste OTP).

---

### ATK-Zusammenfassung

| ID | Angriff | Ergebnis |
|----|--------|--------|
| ATK-01 | OTP-Brute-Force | 🚫 BLOCKED |
| ATK-02 | Replay-Angriff (verwendetes OTP) | 🚫 BLOCKED |
| ATK-03 | Benutzer-Enumeration via /otp/request | 🚫 BLOCKED |
| ATK-04 | Verifizierung nicht existierender Benutzer | 🚫 BLOCKED |
| ATK-05 | SQL-Injection in E-Mail | 🚫 BLOCKED |
| ATK-06 | 5-stelliger Code (zu kurz) | 🚫 BLOCKED |
| ATK-07 | 7-stelliger Code (zu lang) | 🚫 BLOCKED |
| ATK-08 | Session-Wiederverwendung nach Logout | 🚫 BLOCKED |
| ATK-09 | Zufälliges Token-Raten | 🚫 BLOCKED |
| ATK-10 | Leeres Bearer-Token | 🚫 BLOCKED |
| ATK-11 | Alphabetischer Code | 🚫 BLOCKED |
| ATK-12 | Altes OTP durch neue Anfrage ungültig | 🚫 BLOCKED |

**12 BLOCKED, 0 EXPOSED**
Hashbasierte Speicherung, Brute-Force-Sperrung, `used_at`-Replay-Schutz, Formatvalidierung und Enumerationsprävention durch immer gleiche 202-Antworten decken alle kritischen OTP-Angriffsvektoren ab.

---

## Was man NICHT tun sollte

| Anti-Pattern | Risiko |
|---|---|
| Rohcode des OTP in DB speichern | Eine kompromittierte DB legt alle aktiven OTPs offen; immer nur den SHA-256-Hash speichern |
| Keine Brute-Force-Sperrung | 6-stelliges OTP hat 10^6 Kombinationen — ohne Sperrung in Sekunden knackbar |
| 404 für unbekannte E-Mail bei Verifizierung zurückgeben | Verrät, welche E-Mails Konten haben (Benutzer-Enumeration) |
| Unterschiedlichen Status für bekannte vs. unbekannte E-Mail bei /request zurückgeben | Gleiches Enumerationsrisiko; immer 202 zurückgeben |
| Kein `used_at`-Flag | OTP kann bis zum Ablauf beliebig oft erneut eingereicht werden |
| Alphabetische oder nicht-6-stellige Codes akzeptieren | Umgeht Formatvertrag; `/^\d{6}$/`-Prüfung hinzufügen |
| Rohes Session-Token in DB speichern | Eine kompromittierte DB legt alle Sessions offen; nur SHA-256-Hash speichern |
| Session-Zeile beim Logout löschen | Widerrufene Tokens können nicht erkannt werden; `revoked_at` für Soft-Widerruf verwenden |
| Beim Logout je nach Token-Gültigkeit Erfolg oder Fehler melden | Angreifer sondieren Token-Gültigkeit via Logout; immer 200 zurückgeben |
| `findAllOtpsForUser()` verwenden und gültiges auswählen | Mehrere aktive OTPs machen den Zustand mehrdeutig; `ORDER BY id DESC LIMIT 1` verwenden |
| Keine E-Mail-Längenbegrenzung | Das Maximum laut RFC 5321 beträgt 254 Zeichen; überlange Eingaben verursachen DB- und E-Mail-Probleme |
