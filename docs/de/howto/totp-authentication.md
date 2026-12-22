# Implementierungsanleitung für die TOTP-Zwei-Faktor-Authentifizierung

## Übersicht

Diese Anleitung erklärt, wie Zwei-Faktor-Authentifizierung per TOTP (Time-based One-Time Password) nach RFC 6238 mit NENE2 implementiert wird. Behandelt werden das Generieren von Geheimnissen (kompatibel mit Google Authenticator und Authy), die Code-Verifizierung, der Schutz vor Replay-Angriffen und der Brute-Force-Lockout.

---

## DB-Schema

```sql
CREATE TABLE totp_secrets (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id         INTEGER NOT NULL UNIQUE,
    secret          TEXT    NOT NULL,
    is_enabled      INTEGER NOT NULL DEFAULT 0,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    locked_until    TEXT,
    created_at      TEXT    NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE used_totp_steps (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    time_step  INTEGER NOT NULL,
    used_at    TEXT    NOT NULL,
    UNIQUE (user_id, time_step),
    FOREIGN KEY (user_id) REFERENCES users(id)
);
```

Die `used_totp_steps`-Tabelle ist der Kern des **Schutzes vor Replay-Angriffen**. Sie zeichnet verwendete Zeitschritte auf.

---

## Endpunkt-Design

| Methode | Pfad | Beschreibung |
|---------|------|--------------|
| POST | `/users/{id}/totp/setup` | TOTP-Geheimnis generieren (nach Rückgabe in App registrieren) |
| POST | `/users/{id}/totp/enable` | Code verifizieren und 2FA aktivieren |
| POST | `/users/{id}/totp/verify` | Code verifizieren (Login-Flow) |
| DELETE | `/users/{id}/totp` | 2FA deaktivieren (gültiger Code erforderlich) |
| GET | `/users/{id}/totp` | 2FA-Status abrufen |

---

## Eingebaute Framework-Primitive (empfohlen)

Ab v1.5 können die sicherheitskritischen kryptografischen Teile direkt über die vom Framework
bereitgestellten `Nene2\Auth\TotpAuthenticator` und `Nene2\Auth\RecoveryCodes` genutzt werden
(stabile öffentliche API nach ADR 0009). Die RFC-6238-Berechnung, Base32 und der zeitkonstante
Vergleich müssen nicht in jeder Anwendung neu implementiert werden.
Wie bei `SecureTokenHelper` gilt die Aufteilung: Die riskante Kryptografie liefert das Framework in
einer einzigen Implementierung, während der HTTP-Flow für Enroll/Challenge, die Enforce-Policy, die
At-Rest-Verschlüsselung des Geheimnisses und die Persistenz zur Replay-Prävention in der
Verantwortung der Anwendung liegen.

```php
use Nene2\Auth\TotpAuthenticator;
use Nene2\Auth\RecoveryCodes;

$totp = new TotpAuthenticator();          // digits=6 / period=30 / sha1 / window=1

// Registrierung: Geheimnis erzeugen → otpauth-URI für den QR-Code
$secret = $totp->generateSecret();
$uri    = $totp->provisioningUri($secret, 'alice@example.com', 'NENE2');

// Verifizierung: liefert den passenden time_step zurück (null = ungültig).
// Für die Replay-Prävention wird der Step persistiert und geprüft.
$step = $totp->verify($secret, $submittedCode);
if ($step === null || $repo->isStepUsed($userId, $step)) {
    // ungültig oder Replay
} else {
    $repo->markStepUsed($userId, $step);  // verbrauchten Step festhalten (nur einmal gültig)
}

// Recovery-Codes: erzeugen, genau einmal anzeigen, nur den Hash speichern,
// beim Einlösen verifizieren → verbrauchen
$codes = RecoveryCodes::generate();       // z. B. ["3f9ac-1b0e7-8d2f4-0a6c1", ...] (Standard 80 Bit)
$repo->storeRecoveryHash($userId, RecoveryCodes::hash($codes[0]));
```

Die folgenden Abschnitte erläutern die Berechnung und das Sicherheitsdesign, die diese Primitive
intern ausführen — als Referenz für eine eigene Implementierung oder zum Verständnis.

---

## RFC 6238 TOTP-Implementierung

```php
class TotpGenerator
{
    private const int DIGITS = 6;
    private const int PERIOD = 30; // Sekunden

    public function computeCode(string $base32Secret, int $timeStep): string
    {
        $secret = $this->base32Decode($base32Secret);

        // Zeitschritt als 8-Byte big-endian verpacken
        $msg = pack('N*', 0) . pack('N*', $timeStep);
        $hash = hash_hmac('sha1', $msg, $secret, true);

        // Dynamisches Trunkieren (RFC 4226 §5.4)
        $offset = ord($hash[19]) & 0x0F;
        $code = ((ord($hash[$offset]) & 0x7F) << 24)
              | ((ord($hash[$offset + 1]) & 0xFF) << 16)
              | ((ord($hash[$offset + 2]) & 0xFF) << 8)
              | (ord($hash[$offset + 3]) & 0xFF);

        return str_pad((string) ($code % (10 ** self::DIGITS)), self::DIGITS, '0', STR_PAD_LEFT);
    }

    public function verify(string $base32Secret, string $code, int $window = 1): ?int
    {
        $t = (int) floor(time() / self::PERIOD);
        for ($offset = -$window; $offset <= $window; $offset++) {
            $step = $t + $offset;
            $expected = $this->computeCode($base32Secret, $step);
            if (hash_equals($expected, $code)) {   // Timing-Angriff-Prävention
                return $step;
            }
        }
        return null;
    }
}
```

---

## Designpunkte

### Replay-Angriff-Prävention

TOTP-Codes sind 30 Sekunden lang gültig. Kann derselbe Code zweimal verwendet werden, kann sich ein Angreifer als der Benutzer ausgeben.
In der `used_totp_steps`-Tabelle werden verwendete time_steps festgehalten; eine Wiederverwendung wird abgelehnt.

```php
$matchedStep = $this->totp->verify($secret, $code);
if ($matchedStep === null) {
    // Code ungültig
    return 401;
}
if ($this->repo->isStepUsed($userId, $matchedStep)) {
    // Code für denselben time_step bereits verwendet → Replay-Angriff
    return 401;
}
// Als verwendet markieren
$this->repo->markStepUsed($userId, $matchedStep, $now);
```

### Timing-Angriff-Prävention

Für den Vergleich von TOTP-Codes `hash_equals()` verwenden. `===` oder `strcmp()` beenden den String-Vergleich vorzeitig, sodass aus der Antwortzeit auf die Anzahl übereinstimmender Stellen geschlossen werden kann.

```php
// Nicht korrekt: anfällig für Timing-Angriffe
if ($expected === $inputCode) { ... }

// Korrekt: Konstantzeit-Vergleich
if (hash_equals($expected, $inputCode)) { ... }
```

### Fenstergröße (Zeitversatz-Toleranz)

`window = 1` erlaubt den aktuellen Schritt ± 1 (= ±30 Sekunden).
Zeitversätze bei Smartphones liegen fast immer in diesem Bereich.
Das Fenster zu vergrößern verringert die Sicherheit; 1 wird empfohlen.

### Brute-Force-Lockout

Nach 3 Fehlversuchen 15 Minuten sperren (423 Locked).
Während der Sperre wird auch ein korrekter Code abgelehnt (Timing-Oracle-Prävention):

```php
if ($this->repo->isLocked($userId, $now)) {
    return 423; // Gesperrt — korrekten Code nicht prüfen
}
```

### Setup-Flow

1. `POST /users/{id}/totp/setup` zum Generieren des Geheimnisses aufrufen
2. Das `secret` (Base32) oder `otpauth_uri` aus der Antwort in der Authenticator-App registrieren
3. `POST /users/{id}/totp/enable` mit dem ersten Code zum Aktivieren aufrufen
4. Vor der Aktivierung ist das Geheimnis in der DB gespeichert, aber `is_enabled = false`

```
otpauth://totp/NENE2:alice?secret=JBSWY3DPEHPK3PXP&issuer=NENE2&algorithm=SHA1&digits=6&period=30
```

### Re-Setup macht altes Geheimnis ungültig

Ein erneuter Aufruf von `POST /users/{id}/totp/setup` überschreibt das alte Geheimnis,
und `used_totp_steps` wird ebenfalls gelöscht. Codes des alten Geheimnisses werden nicht mehr akzeptiert.

---

## Sicherheits-Checkliste (alle 12 Schwachstellenprüfungen bestanden)

| # | Prüfpunkt | Gegenmaßnahme |
|---|-----------|---------------|
| A | Replay-Angriff | Verwendete time_steps in `used_totp_steps` aufzeichnen |
| B | Brute-Force | Nach 3 Fehlversuchen 15 Minuten sperren (423) |
| C | Korrekter Code während Sperre | Zuerst Sperrprüfung durchführen, Code überhaupt nicht verifizieren |
| D | Unbefugte 2FA-Deaktivierung | DELETE erfordert ebenfalls gültigen Code |
| E | Unbefugte 2FA-Aktivierung | Code-Verifizierung bei enable erforderlich |
| F | Missbrauch des alten Geheimnisses | Bei Re-Setup altes Geheimnis und verwendete Schritte löschen |
| G | IDOR | Codes werden pro Benutzer mit einem eigenen Geheimnis verifiziert |
| H | Offenlegung des Geheimnisses | Geheimnis nicht in verify-/enable-Antworten aufnehmen |
| I | Fehlerhaftes Code-Format | Nicht übereinstimmend → 401 (Format-Validierung optional) |
| J | Leerer Code | Pflichtfeldprüfung gibt 422 zurück |
| K | verify ohne Aktivierung | `is_enabled`-Prüfung gibt 409 zurück |
| L | Nicht existierender Benutzer | findUser() → null → 404 |

---

## Hinweise zum Testen

Da TOTP-Codes zeitabhängig sind, wird ein Code desselben time_step bei erneuter Verwendung als Replay behandelt.
In Tests `TotpGenerator::computeCode($secret, $gen->currentTimeStep() + N)` verwenden, um Codes verschiedener Schritte zu generieren:

```php
$enableCode  = $gen->computeCode($secret, $gen->currentTimeStep());     // für enable verwenden
$verifyCode  = $gen->computeCode($secret, $gen->currentTimeStep() + 1); // für verify verwenden
$disableCode = $gen->computeCode($secret, $gen->currentTimeStep() + 2); // für disable verwenden
```

---

## Referenzimplementierung

`../NENE2-FT/totplog/` — FT159 Field Trial (21 Tests + 12 Schwachstellen-Diagnosen = 32 Tests)
