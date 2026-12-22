# How-to: File Sharing API

> **FT-Referenz**: FT303 (`NENE2-FT/filelog`) — File Sharing API: Private Dateien geben 404 (nicht 403) an Nicht-Eigentümer zurück, Löschen/Sichtbarkeitsänderung nur für Eigentümer, Berechtigungsstufen View-Share und Edit-Share, `user_id` im Body ignoriert (Eigentümerschaft aus Header), Name-Längenlimit 255, `size` strikt per `is_int()` geprüft, V-01 bis V-12 alle SAFE, 59 Tests / 82 Assertions bestanden.

Diese Anleitung zeigt, wie eine Datei-Metadaten-API aufgebaut wird, bei der Benutzer Dateien besitzen, die Sichtbarkeit steuern und anderen Benutzern view- oder edit-Zugriff gewähren können.

## Schema

```sql
CREATE TABLE users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE TABLE files (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,
    name        TEXT    NOT NULL,
    size        INTEGER NOT NULL DEFAULT 0 CHECK (size >= 0),
    mime_type   TEXT    NOT NULL,
    description TEXT,
    visibility  TEXT    NOT NULL DEFAULT 'private'
                        CHECK (visibility IN ('private', 'public')),
    created_at  TEXT    NOT NULL,
    updated_at  TEXT    NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE file_shares (
    id                  INTEGER PRIMARY KEY AUTOINCREMENT,
    file_id             INTEGER NOT NULL,
    shared_with_user_id INTEGER NOT NULL,
    can_edit            INTEGER NOT NULL DEFAULT 0 CHECK (can_edit IN (0, 1)),
    created_at          TEXT    NOT NULL,
    UNIQUE (file_id, shared_with_user_id),
    FOREIGN KEY (file_id) REFERENCES files(id),
    FOREIGN KEY (shared_with_user_id) REFERENCES users(id)
);
```

Zweistufige Freigabe: `can_edit = 0` (nur Lesen) und `can_edit = 1` (Bearbeiten). `UNIQUE(file_id, shared_with_user_id)` verhindert doppelte Freigabe-Einträge.

## Endpunkte

| Methode | Pfad | Auth | Beschreibung |
|---------|------|------|--------------|
| `POST` | `/files` | `X-User-Id` | Datei-Metadaten hochladen |
| `GET` | `/files` | `X-User-Id` | Eigene Dateien auflisten |
| `GET` | `/files/{fileId}` | `X-User-Id` | Datei abrufen (Sichtbarkeitsprüfung) |
| `PUT` | `/files/{fileId}` | `X-User-Id` | Datei aktualisieren (Eigentümer oder edit-share) |
| `DELETE` | `/files/{fileId}` | `X-User-Id` | Datei löschen (nur Eigentümer) |
| `POST` | `/files/{fileId}/shares` | `X-User-Id` (Eigentümer) | Freigabe hinzufügen |
| `DELETE` | `/files/{fileId}/shares/{userId}` | `X-User-Id` (Eigentümer) | Freigabe entfernen |

## Private Datei → 404 (nicht 403)

```php
// Nicht-Eigentümer kann private Dateien nicht sehen — 404 verbirgt Existenz
if ($file['visibility'] === 'private') {
    $share = $this->repo->findShare($fileId, $userId);
    if ($share === null) {
        return $this->problems->create($request, 'not-found', 'File not found', 404);
    }
}
```

Bei privaten Dateien erhalten Benutzer, die weder Eigentümer noch Freigabe-Empfänger sind, 404. 403 würde verraten, dass die Datei existiert. Öffentliche Dateien geben allen authentifizierten Benutzern 200 zurück.

## Eigentümerschaft aus Header — Body-`user_id` ignorieren

```php
$userId = $this->requireUserId($request);
// ... Validierung ...
$id = $this->repo->create($userId, $name, $size, $mimeType, $description, $visibility, $now);
```

Die `user_id` der Datei wird immer aus dem `X-User-Id`-Header übernommen. Jede `user_id` im Request-Body wird stillschweigend ignoriert. Dies verhindert Eigentümerschafts-Injection-Angriffe (V-05).

## View-Share vs. Edit-Share — Zwei Stufen

```php
// Eigentümer kann immer bearbeiten
$isOwner = ((int) $file['user_id']) === $userId;

if (!$isOwner) {
    $share = $this->repo->findShare($fileId, $userId);
    if ($share === null || !(bool) $share['can_edit']) {
        return $this->problems->create($request, 'forbidden', 'Edit access required', 403);
    }
}
```

- **Eigentümer**: alle Operationen (Lesen, Schreiben, Löschen, Freigabe-Verwaltung, Sichtbarkeit)
- **Edit-Share** (`can_edit=1`): kann Name/Größe/MIME/Beschreibung aktualisieren — aber NICHT die Sichtbarkeit
- **View-Share** (`can_edit=0`): nur Lesen — jeder Schreibversuch → 403

Nur Eigentümer können `visibility` ändern:

```php
// Nur Eigentümer kann Sichtbarkeit ändern
if (!$isOwner && isset($body['visibility'])) {
    $visibility = (string) $file['visibility']; // Anfrage stillschweigend ignorieren
}
```

## Strikte Eingabevalidierung

```php
$size = $body['size'] ?? null;
if (!is_int($size) || $size < 0) {
    $errors[] = ['field' => 'size', 'code' => 'invalid', 'message' => 'size must be a non-negative integer'];
}

if (!is_string($name) || strlen($name) > 255 || $name === '') {
    $errors[] = ['field' => 'name', 'code' => 'invalid', 'message' => 'name required, max 255 chars'];
}
```

- `size`: `is_int()` lehnt Floats wie `1.5` ab (V-09)
- `name`: max. 255 Zeichen — verhindert Abstürze durch übergroße Eingaben (V-08)
- `visibility`: `in_array($value, ['private', 'public'], true)` strikte Allowlist

## Freigabe-Entfernung — Nur Eigentümer

```php
// Nur der Datei-Eigentümer kann Freigaben entfernen
if ((int) $file['user_id'] !== $userId) {
    return $this->problems->create($request, 'not-found', 'File not found', 404);
}
```

Der Benutzer, für den die Datei freigegeben ist, kann sich nicht selbst aus einer Freigabe entfernen — nur der Eigentümer kann Freigaben verwalten. Nicht-Eigentümer erhalten 404 (nicht 403), um die Existenz der Datei zu verbergen (V-06).

## User-ID-Validierung — Null und Negative ablehnen

```php
$raw = $request->getHeaderLine('X-User-Id');
$userId = ctype_digit($raw) ? (int) $raw : 0;
if ($userId <= 0) {
    return $this->problems->create($request, 'unauthorized', 'Authentication required', 401);
}
```

`X-User-Id: 0` und `X-User-Id: -1` geben 401 zurück (V-12). Nur positive Ganzzahlen sind gültige User-IDs.

---

## Vulnerability Assessment

### V-01 — IDOR: Private Datei durch anderen Benutzer zugänglich ✅ SAFE

**Risiko**: Benutzer B liest die private Datei von Benutzer A.
**Befund**: SAFE — Private Dateien geben 404 an Nicht-Eigentümer ohne Freigabe-Eintrag zurück.

---

### V-02 — IDOR: Datei eines anderen Benutzers löschen ✅ SAFE

**Risiko**: Benutzer B löscht die Datei von Benutzer A.
**Befund**: SAFE — Löschen prüft Eigentümerschaft; Nicht-Eigentümer erhält 404. Datei existiert nach fehlgeschlagenem Versuch noch.

---

### V-03 — IDOR: Datei eines anderen Benutzers aktualisieren ✅ SAFE

**Risiko**: Benutzer B aktualisiert Name/Metadaten der Datei von Benutzer A.
**Befund**: SAFE — Aktualisierung prüft Eigentümerschaft; Nicht-Eigentümer ohne edit-share erhält 404.

---

### V-04 — Privilegienerweiterung: View-Share versucht Bearbeitung ✅ SAFE

**Risiko**: Benutzer mit View-only-Freigabe ruft PUT auf, um die Datei zu ändern.
**Befund**: SAFE — Bearbeitungsprüfung erfordert `can_edit = 1`; ein Benutzer mit View-Share erhält 403.

---

### V-05 — Eigentümerschafts-Injection: `user_id` im Request-Body ✅ SAFE

**Risiko**: `{ "user_id": 99, "name": "..." }` weist Datei Benutzer 99 zu.
**Befund**: SAFE — `user_id` aus dem Body wird stillschweigend ignoriert; Eigentümerschaft kommt immer aus `X-User-Id`-Header.

---

### V-06 — Freigabe-Entfernung durch Nicht-Eigentümer ✅ SAFE

**Risiko**: Benutzer mit Freigabe entfernt sich selbst aus der Freigabeliste.
**Befund**: SAFE — Freigabe-Lösch-Endpunkt prüft Datei-Eigentümerschaft; ein Nicht-Eigentümer erhält 404.

---

### V-07 — SQL-Injection im Namensfeld ✅ SAFE

**Risiko**: `"name": "test'; DROP TABLE files; --"` zerstört Daten.
**Befund**: SAFE — Parametrisierte Abfragen speichern den Injection-String als Literaldaten. Die files-Tabelle bleibt intakt.

---

### V-08 — Übergroßer Name verursacht Absturz ✅ SAFE

**Risiko**: 300-Zeichen-Name verursacht DB-Fehler oder Speichererschöpfung.
**Befund**: SAFE — `strlen($name) > 255`-Validierung gibt 422 zurück, bevor eingefügt wird.

---

### V-09 — Float-Größen-Typverwechslung ✅ SAFE

**Risiko**: `"size": 1.5` besteht die Validierung und verfälscht die Größenerfassung.
**Befund**: SAFE — `is_int($size)` lehnt Floats ab → 422.

---

### V-10 — Edit-Share eskaliert Sichtbarkeit auf public ✅ SAFE

**Risiko**: Edit-Share-Benutzer setzt `"visibility": "public"`, um eine private Datei öffentlich zugänglich zu machen.
**Befund**: SAFE — Sichtbarkeitsänderungen sind Eigentümern vorbehalten; das Visibility-Feld im PUT-Body eines Edit-Share-Benutzers wird stillschweigend ignoriert.

---

### V-11 — Existenzoffenlegung privater Dateien via 403 ✅ SAFE

**Risiko**: 403-Antwort verrät selbst nicht autorisierten Benutzern, dass die Datei existiert.
**Befund**: SAFE — Nicht-Eigentümer erhalten 404, nicht 403. Datei-Existenz wird nicht preisgegeben.

---

### V-12 — Auth-Bypass via X-User-Id: 0 oder negativ ✅ SAFE

**Risiko**: `X-User-Id: 0` oder `X-User-Id: -1` umgeht die Benutzerprüfung.
**Befund**: SAFE — `ctype_digit()` + `$userId <= 0`-Prüfung gibt 401 für Null- und Negativwerte zurück.

---

### VULN-Zusammenfassung

| ID | Schwachstelle | Befund |
|----|---------------|--------|
| V-01 | IDOR: Private Datei zugänglich | ✅ SAFE |
| V-02 | IDOR: Datei eines anderen Benutzers löschen | ✅ SAFE |
| V-03 | IDOR: Datei eines anderen Benutzers aktualisieren | ✅ SAFE |
| V-04 | Privilegienerweiterung durch View-Share | ✅ SAFE |
| V-05 | Eigentümerschafts-Injection via Body | ✅ SAFE |
| V-06 | Freigabe-Entfernung durch Nicht-Eigentümer | ✅ SAFE |
| V-07 | SQL-Injection im Namen | ✅ SAFE |
| V-08 | Absturz durch übergroßen Namen | ✅ SAFE |
| V-09 | Typverwechslung bei Float-Größe | ✅ SAFE |
| V-10 | Sichtbarkeits-Eskalation durch Edit-Share | ✅ SAFE |
| V-11 | Existenzoffenlegung privater Dateien | ✅ SAFE |
| V-12 | Auth-Bypass via ungültige User-ID | ✅ SAFE |

**12 SAFE, 0 EXPOSED**
Das 404-Muster für private Dateien, die nur aus dem Header abgeleitete Eigentümerschaft, zweistufige Freigabeberechtigungen, strikte Typvalidierung und die dem Eigentümer vorbehaltene Sichtbarkeitsänderung verhindern alle IDOR- und Privilegienerweiterungs-Vektoren.

---

## Was man NICHT tun sollte

| Anti-Muster | Risiko |
|---|---|
| 403 für private Datei an Nicht-Eigentümer zurückgeben | Verrät nicht autorisierten Benutzern, dass die Datei existiert |
| `user_id` aus Request-Body für Eigentümerschaft akzeptieren | Jeder authentifizierte Benutzer kann die Eigentümerschaft an jeder Datei beanspruchen |
| View-Share PUT aufrufen lassen | Benutzer mit View-Share können Datei-Metadaten ändern |
| Edit-Share Sichtbarkeit ändern lassen | Benutzer mit Edit-Share können private Dateien öffentlich zugänglich machen |
| Freigabe-Empfänger die eigene Freigabe entfernen lassen | Benutzer können dem Eigentümer die Zugriffsverwaltung entziehen |
| `size: 1.5` (Float) akzeptieren | Typverwechslung; nicht ganzzahlige Dateigrößen verfälschen die Größenerfassung |
| Kein `name`-Längenlimit | Lange Dateinamen können DB-Spaltenüberlauf oder Speicherprobleme verursachen |
| `X-User-Id: 0` als gültig akzeptieren | User-ID 0 kann auf nicht initialisierte Zeilen passen oder Eigentümerschaftsprüfungen umgehen |
| `ctype_digit()` ohne `> 0`-Prüfung | `"0"` besteht `ctype_digit`, ist aber keine gültige User-ID |
