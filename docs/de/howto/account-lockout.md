# Kontosperrung (Brute-Force-Schutz)

> **FT-Referenz**: FT280 (`NENE2-FT/lockoutlog`) — Kontosperrung: 5 fehlgeschlagene Versuche lösen eine 15-minütige Sperrung aus (423 Locked), korrektes Passwort während der Sperrung blockiert, Erfolg setzt Zähler zurück, Argon2id-Passwortverifizierung, MySQL-Integrationstests, 27 Tests bestanden / 5 übersprungen (MySQL), 44 Assertions PASS.
>
> **ATK-Bewertung**: ATK-01 bis ATK-12 am Ende dieses Dokuments.

Schützen Sie Login-Endpunkte vor Brute-Force-Angriffen, indem Sie ein Konto nach einer konfigurierbaren Anzahl fehlgeschlagener Versuche sperren.

## Übersicht

Die Kontosperrung verfolgt fehlgeschlagene Login-Versuche pro E-Mail-Adresse und setzt einen `locked_until`-Zeitstempel, wenn der Schwellenwert für Fehlversuche erreicht wird. Die Sperre wird bei jedem Login-Versuch durchgesetzt — selbst ein korrektes Passwort wird während der Kontosperrung abgelehnt. Die Sperre läuft nach einer Abkühlphase automatisch ab.

## Schema

```sql
CREATE TABLE users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT    NOT NULL UNIQUE,
    password_hash TEXT    NOT NULL,
    created_at    TEXT    NOT NULL
);

CREATE TABLE account_states (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    email        TEXT    NOT NULL UNIQUE,
    failed_count INTEGER NOT NULL DEFAULT 0,
    locked_until TEXT,
    updated_at   TEXT    NOT NULL
);
```

`account_states` speichert den Verlauf der Fehlversuche pro Konto. `locked_until` ist bei nicht gesperrten Konten null.

## Konstanten

```php
public const int MAX_ATTEMPTS    = 5;   // Fehler vor der Sperrung
public const int LOCKOUT_MINUTES = 15;  // Sperrdauer
```

## Login-Ablauf

```php
// 1. Sperrung vor der Passwortverifizierung prüfen
$state = $this->repo->findOrCreateAccountState($email, $now);
if ($state->isLocked($now)) {
    return 423; // Gesperrt
}

// 2. Anmeldedaten verifizieren
$user = $this->repo->findUserByEmail($email);
if ($user === null || !$user->verifyPassword($pass)) {
    if ($user !== null) {
        $this->repo->recordFailure($email, $now);
    }
    return 401; // Nicht autorisiert
}

// 3. Erfolg — Zähler zurücksetzen
$this->repo->resetState($email, $now);
return 200;
```

Die Sperrprüfung erfolgt **vor** der Passwortverifizierung. Fehlversuche werden nur für **bestehende Benutzer** erfasst — bei unbekannten E-Mail-Adressen wird 401 zurückgegeben, ohne einen Fehlversuchszähler zu erhöhen.

## Sperrprüfung

```php
public function isLocked(string $now): bool
{
    return $this->lockedUntil !== null && $now < $this->lockedUntil;
}
```

`$now` ist ein `Y-m-d H:i:s`-String. Der lexikografische Vergleich funktioniert für Datetime-Strings in diesem Format mit fester Breite korrekt.

## Fehlversuche erfassen

```php
public function recordFailure(string $email, string $now): AccountState
{
    $state    = $this->findOrCreateAccountState($email, $now);
    $newCount = $state->failedCount + 1;

    $lockedUntil = null;
    if ($newCount >= AccountState::MAX_ATTEMPTS) {
        $lockedUntil = date('Y-m-d H:i:s', strtotime($now) + AccountState::LOCKOUT_MINUTES * 60);
    }

    $this->executor->execute(
        'UPDATE account_states SET failed_count = ?, locked_until = ?, updated_at = ? WHERE email = ?',
        [$newCount, $lockedUntil, $now, $email],
    );
    ...
}
```

Wenn `failed_count` `MAX_ATTEMPTS` erreicht, wird `locked_until` auf `now + LOCKOUT_MINUTES * 60` Sekunden gesetzt.

## Zurücksetzen bei Erfolg

```php
$this->executor->execute(
    'UPDATE account_states SET failed_count = 0, locked_until = NULL, updated_at = ? WHERE email = ?',
    [$now, $email],
);
```

Eine erfolgreiche Authentifizierung setzt sowohl `failed_count` als auch `locked_until` zurück. Ein Benutzer, der sich vor einer Sperrung erfolgreich anmeldet, beginnt wieder mit null Fehlversuchen.

## Benutzer-Enumerations-Prävention

Geben Sie bei einem falschen Passwort und bei einer unbekannten E-Mail-Adresse denselben HTTP-Status (401) zurück:

```php
if ($user === null || !$user->verifyPassword($pass)) {
    if ($user !== null) {
        $this->repo->recordFailure($email, $now);
    }
    return 401; // gleicher Status unabhängig vom Grund
}
```

Vor der Sperrung kann ein Angreifer anhand der HTTP-Antwort nicht unterscheiden, ob kein Konto vorhanden ist oder das Passwort falsch ist. Nach fünf Fehlversuchen gibt jedoch nur ein bestehendes Konto 423 zurück.

## MySQL-Schema

Für MySQL `INT AUTO_INCREMENT` und `DATETIME` verwenden:

```sql
CREATE TABLE IF NOT EXISTS users (
    id            INT          NOT NULL AUTO_INCREMENT,
    email         VARCHAR(255) NOT NULL,
    password_hash TEXT         NOT NULL,
    created_at    DATETIME     NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS account_states (
    id           INT          NOT NULL AUTO_INCREMENT,
    email        VARCHAR(255) NOT NULL,
    failed_count INT          NOT NULL DEFAULT 0,
    locked_until DATETIME     NULL,
    updated_at   DATETIME     NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uq_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
```

Das `Y-m-d H:i:s`-Datetime-Format funktioniert für SQLite (TEXT-Vergleich) und MySQL (DATETIME-Spalte).

## MySQL-Integrationstest

Eine `MysqlLockoutTest.php` hinzufügen, die übersprungen wird, wenn `MYSQL_HOST` nicht gesetzt ist:

```php
protected function setUp(): void
{
    $host = (string) (getenv('MYSQL_HOST') ?: '');
    if ($host === '') {
        self::markTestSkipped('MYSQL_HOST not set — skipping MySQL integration tests');
    }
    // Tabellen für Testisolierung löschen und neu erstellen
    $this->pdo->exec('DROP TABLE IF EXISTS account_states');
    $this->pdo->exec('DROP TABLE IF EXISTS users');
    $this->pdo->exec($mysqlSchema);
    ...
}
```

Den gemeinsam genutzten FT-MySQL-Container starten (Port 3308, persistentes Volume):

```bash
docker compose -f ../NENE2-FT/docker-compose.yml up -d mysql
```

Dann die Integrationstests mit Umgebungsvariablen ausführen:

```bash
MYSQL_HOST=127.0.0.1 MYSQL_PORT=3308 MYSQL_DATABASE=ft_test \
  MYSQL_USER=ft_user MYSQL_PASSWORD=ft_pass \
  php8.4 vendor/bin/phpunit --filter Mysql
```

Ohne `MYSQL_HOST` werden die MySQL-Tests automatisch übersprungen.

## Sicherheitseigenschaften

| Eigenschaft | Implementierung |
|---|---|
| Sperrschwellenwert | 5 fehlgeschlagene Versuche |
| Sperrdauer | 15 Minuten |
| Korrektes Passwort während der Sperrung | Blockiert (423) |
| Benutzer-Enumeration | Derselbe Status 401 bei unbekannter E-Mail-Adresse und falschem Passwort |
| Geltungsbereich der Sperrung | Pro E-Mail-Adresse, nicht pro IP |
| Sperre zurücksetzen | Automatisch bei erfolgreichem Login |
| Passwort-Hashing | Argon2id |
| Lange E-Mail-Eingabe | Ab 256 Zeichen abgelehnt (422) |
| SQL-Injection | Parametrisierte Abfragen verhindern Injection |

## Design-Kompromiss: Kontosperrungs-DoS

Da die Sperrung pro E-Mail (nicht pro IP) erfolgt, kann ein Angreifer, der die E-Mail eines Benutzers kennt, diesen durch 5 falsche Passwörter aussperren. Dies ist ein grundsätzlicher Zielkonflikt zwischen Brute-Force-Schutz und Verfügbarkeit.

Gegenmaßnahmen (hier nicht implementiert, aber möglich):
- **Progressive Verzögerungen** statt harter Sperrung
- **CAPTCHA** nach N Fehlversuchen
- **Benachrichtigungs-E-Mail** bei ausgelöster Sperrung
- **Admin-Entsperr-Endpunkt**

Für die meisten Anwendungen fällt die Abwägung zugunsten des Brute-Force-Schutzes aus. Die Sperrung läuft automatisch nach 15 Minuten ab.

## Endpunkte

| Methode | Pfad | Beschreibung |
|---|---|---|
| `POST` | `/users` | Benutzer erstellen (Seed/Registrierung) |
| `POST` | `/auth/login` | Login-Versuch (200/401/423) |
| `GET` | `/auth/status/{email}` | Sperrstatus prüfen |

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest

### ATK-01 — Brute-Force bis zur Sperrung 🚫 BLOCKED

**Angriff**: 5+ fehlgeschlagene Login-Versuche mit falschen Passwörtern für eine bekannte E-Mail senden.
**Ergebnis**: BLOCKED — nach 5 Fehlversuchen ist `failed_count >= MAX_ATTEMPTS` erfüllt, und `locked_until = jetzt + 15 Min` wird gesetzt. Nachfolgende Versuche erhalten 423 `account-locked`, bevor das Passwort geprüft wird.

---

### ATK-02 — Korrektes Passwort nach der Sperrung senden 🚫 BLOCKED

**Angriff**: Konto sperren, dann sofort das korrekte Passwort senden.
**Ergebnis**: BLOCKED — die Sperrprüfung erfolgt vor `findUserByEmail()`. Selbst mit dem korrekten Passwort wird 423 zurückgegeben, solange die Sperre aktiv ist.

---

### ATK-03 — Nicht existierende E-Mail testen, um Sperrung auf echten Konten zu vermeiden 🚫 BLOCKED (by design)

**Angriff**: Eine nicht existierende E-Mail-Adresse zum Testen verwenden, ohne bei echten Konten eine Sperrung auszulösen.
**Ergebnis**: BLOCKED (by design) — für nicht existierende E-Mail-Adressen werden keine Fehlversuche gezählt. Echte Konten sind durch ihren eigenen Sperrstatus geschützt. Das Testen erfundener E-Mail-Adressen wirkt sich nicht auf echte Konten aus.

---

### ATK-04 — Race-Condition: Gleichzeitige Login-Versuche am Fehlerschwellenwert 🚫 BLOCKED

**Angriff**: Zwei Anfragen gleichzeitig senden, wenn `failed_count` bei 4 liegt, um an der Sperrung vorbeizukommen.
**Ergebnis**: BLOCKED — `UPDATE account_states` ist auf DB-Ebene atomar. SQLite WAL serialisiert gleichzeitige Schreibvorgänge; MySQL verwendet Sperren auf Zeilenebene. Beide Updates gelingen; das endgültige `locked_until` wird korrekt gesetzt.

---

### ATK-05 — Status-Endpunkt enthüllt Sperrstatus ⚠️ EXPOSED

**Angriff**: `GET /auth/status/{email}` verwenden, um herauszufinden, ob eine E-Mail-Adresse gesperrt ist.
**Ergebnis**: EXPOSED — der Status-Endpunkt verlangt in diesem FT keine Authentifizierung, sodass jeder herausfinden kann, ob eine E-Mail-Adresse gesperrt ist. Der Status-Endpunkt ist für Client-UX gedacht („in 15 Min. erneut versuchen“). In der Produktion sollte dieser rate-limitiert oder authentifizierungspflichtig sein. Er gibt Zeitangaben zur Sperrung preis, aber keine Passwortinformationen.

---

### ATK-06 — SQL-Injection über E-Mail-Feld 🚫 BLOCKED

**Angriff**: `{"email": "' OR '1'='1' --", "password": "x"}` senden.
**Ergebnis**: BLOCKED — alle Abfragen verwenden parametrisierte Anweisungen (`WHERE email = ?`). Der injizierte String wird als literaler E-Mail-Wert behandelt.

---

### ATK-07 — Übermäßig langer E-Mail-String für einen Denial-of-Service 🚫 BLOCKED

**Angriff**: Ein E-Mail-Feld mit 100.000 Zeichen senden.
**Ergebnis**: BLOCKED — `if (strlen($email) > 255)` → 422 `validation-failed` vor jeder DB-Abfrage.

---

### ATK-08 — Fehlende E-Mail- oder Passwortfelder 🚫 BLOCKED

**Angriff**: `{}` oder `{"email": "x@x.com"}` ohne Passwort senden.
**Ergebnis**: BLOCKED — `if ($email === '' || $pass === '')` → 422 `validation-failed`.

---

### ATK-09 — Zähler durch Login mit anderem Konto zurücksetzen 🚫 BLOCKED

**Angriff**: Konto A sperren, dann als Konto B anmelden, um den Zähler von A zurückzusetzen.
**Ergebnis**: BLOCKED — `resetState()` verwendet die E-Mail-Adresse als Schlüssel. Der erfolgreiche Login eines anderen Kontos hat keinen Einfluss auf den Status von Konto A.

---

### ATK-10 — Nur-Leerzeichen-E-Mail zur Umgehung der Validierung 🚫 BLOCKED

**Angriff**: `{"email": "   ", "password": "x"}` senden.
**Ergebnis**: BLOCKED — `$email = trim($body['email'])` reduziert Leerzeichen auf `''` → 422.

---

### ATK-11 — Nicht-String-E-Mail-Typ zur Umgehung der is_string-Prüfung 🚫 BLOCKED

**Angriff**: `{"email": 12345, "password": "x"}` (Integer als E-Mail) senden.
**Ergebnis**: BLOCKED — `is_string($body['email'])`-Prüfung → false → `$email = ''` → 422.

---

### ATK-12 — Anhaltende Kontosperrung des Opfers (Verfügbarkeitsangriff) ⚠️ MITIGATED

**Angriff**: Ein böswilliger Benutzer lässt wiederholt den Login für die E-Mail des Opfers fehlschlagen, um die Sperrung dauerhaft aufrechtzuerhalten.
**Ergebnis**: MITIGATED — die Sperrung ist zeitbasiert (15 Minuten). Sie läuft automatisch ab; eine dauerhafte Sperre gibt es nicht. Ein anhaltender Angriff kann die 15-minütige Sperrung immer wieder erneuern, kann das Konto aber nicht dauerhaft deaktivieren. Produktionshärtung: CAPTCHA, IP-basiertes Rate-Limiting und E-Mail-Benachrichtigung des Benutzers.

---

### ATK-Zusammenfassung

| ID | Angriff | Ergebnis |
|----|--------|--------|
| ATK-01 | Brute-Force bis zur Sperrung | 🚫 BLOCKED |
| ATK-02 | Korrektes Passwort nach der Sperrung | 🚫 BLOCKED |
| ATK-03 | Test über nicht existierende E-Mail | 🚫 BLOCKED (by design) |
| ATK-04 | Race-Condition beim Fehlerzähler | 🚫 BLOCKED |
| ATK-05 | Status-Endpunkt enthüllt Sperrstatus | ⚠️ EXPOSED |
| ATK-06 | SQL-Injection über E-Mail | 🚫 BLOCKED |
| ATK-07 | DoS durch übermäßig langen E-Mail-String | 🚫 BLOCKED |
| ATK-08 | Fehlende Pflichtfelder | 🚫 BLOCKED |
| ATK-09 | Zähler über anderes Konto zurücksetzen | 🚫 BLOCKED |
| ATK-10 | Nur-Leerzeichen-E-Mail | 🚫 BLOCKED |
| ATK-11 | Nicht-String-E-Mail-Typ | 🚫 BLOCKED |
| ATK-12 | Anhaltende Kontosperrung des Opfers | ⚠️ MITIGATED |

**11 BLOCKED / MITIGATED, 1 EXPOSED**
Sperrprüfung vor der Passwortverifizierung, parametrisierte Abfragen, Eingabelängenvalidierung und zeitbasierter Ablauf stoppen oder entschärfen die übrigen getesteten Angriffsvektoren.

---

## Was man NICHT tun sollte

| Anti-Pattern | Risiko |
|---|---|
| Sperrung nach der Passwortverifizierung prüfen | Verschwendet bei gesperrten Konten CPU-Zeit für Argon2id; öffnet einen Timing-Seitenkanal |
| 429 für Kontosperrung zurückgeben | Falsche Semantik — 429 steht für Rate-Limiting, 423 für eine gesperrte Ressource |
| Dauerhafte Sperrung nach Fehlversuchen implementieren | Angreifer kann jeden Benutzer mit bekannter E-Mail-Adresse dauerhaft aussperren |
| Fehlversuche für nicht existierende E-Mail-Adressen erfassen | Angreifer erstellt vorab Sperrzustände, bevor Benutzer sich registrieren |
| Keine E-Mail-Längenvalidierung | E-Mail-Strings ab 100 KB verursachen langsame Abfragen oder hohe Speicherauslastung |
| Sperrstatus im Arbeitsspeicher/Session speichern | Status geht beim Server-Neustart verloren; wird nicht über mehrere App-Instanzen geteilt |
| Gleiche Fehlermeldung für gesperrtes Konto und falsches Passwort | Benutzer können die beiden Fälle nicht unterscheiden — 423 für gesperrt, 401 für falsche Zugangsdaten verwenden |
