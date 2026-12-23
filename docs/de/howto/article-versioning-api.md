# How-to: Artikel-Versionierungs-API

> **FT-Referenz**: FT249 (`NENE2-FT/contentvlog`) — Artikel-Versionierungs-API
> **VULN**: FT249 — Schwachstellenbewertung (V-01 bis V-10)

Demonstriert ein Artikel-Versionierungssystem, bei dem eine `current_version`-Integer-Spalte
in der `articles`-Tabelle die neueste Version festhält, jede Aktualisierung einen Eintrag an
`article_versions` anfügt und ein Rollback eine neue Version aus historischem Inhalt erstellt.
Enthält eine Schwachstellenbewertung des Designs ohne Authentifizierung.

---

## Endpunkte

| Methode | Pfad | Beschreibung |
|--------|-----------------------------------|------------------------------------------------------|
| `POST` | `/articles` | Artikel erstellen (Version 1) |
| `GET` | `/articles/{id}` | Artikel abrufen (aktueller Inhalt) |
| `PUT` | `/articles/{id}` | Artikel aktualisieren (erstellt neue Version) |
| `GET` | `/articles/{id}/versions` | Versionsverlauf auflisten (nur Metadaten) |
| `GET` | `/articles/{id}/versions/{version}` | Bestimmte Version abrufen |
| `POST` | `/articles/{id}/rollback` | Auf eine Version zurücksetzen (erstellt neue Version) |

---

## Schema: `current_version`-Integer-Spalte

```sql
CREATE TABLE articles (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    title           TEXT    NOT NULL,
    body            TEXT    NOT NULL,
    current_version INTEGER NOT NULL DEFAULT 1,
    created_at      TEXT    NOT NULL,
    updated_at      TEXT    NOT NULL
);

CREATE TABLE article_versions (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    article_id INTEGER NOT NULL,
    version    INTEGER NOT NULL,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL,
    created_at TEXT    NOT NULL,
    UNIQUE (article_id, version),
    FOREIGN KEY (article_id) REFERENCES articles(id)
);
```

Die `current_version`-Spalte speichert die Versionsnummer des aktuellen Inhalts.
`UNIQUE(article_id, version)` verhindert doppelte Versionsnummern für denselben Artikel.

**Vergleich mit dem `is_current`-Flag-Ansatz** (siehe `document-versioning.md`):

| Ansatz | `current_version`-Integer | `is_current`-Flag |
|---|---|---|
| Schema | Spalte in `articles`-Tabelle | Spalte in `versions`-Tabelle |
| Aktuelle Version nachschlagen | `SELECT * FROM articles WHERE id = ?` (kein JOIN) | `LEFT JOIN ... ON dv.is_current = 1` |
| Versionsnummern-Verfolgung | Expliziter Integer in der übergeordneten Zeile | Implizit aus Zeilenanzahl oder MAX |
| Atomarität | Artikel aktualisieren + Version einfügen (2 Schreibvorgänge) | Flag aktualisieren + INSERT (2 Schreibvorgänge) |

---

## Erstellen: Initialisierung mit zwei Schreibvorgängen

Das Erstellen eines Artikels schreibt in beide Tabellen:

```php
$id = $this->db->insert(
    'INSERT INTO articles (title, body, current_version, created_at, updated_at) VALUES (?, ?, 1, ?, ?)',
    [$title, $body, $now, $now],
);
$this->db->insert(
    'INSERT INTO article_versions (article_id, version, title, body, created_at) VALUES (?, 1, ?, ?, ?)',
    [$id, $title, $body, $now],
);
```

Beide Schreibvorgänge erfolgen ohne umschließende Transaktion. Wenn der zweite Insert fehlschlägt,
existiert die `articles`-Zeile, aber `article_versions` hat keinen entsprechenden Eintrag — der Artikel
steht ohne Verlaufseintrag auf Version 1. Für den Produktionseinsatz beide in `$txManager->transactional()` einschließen.

---

## Aktualisieren: Lesen-dann-Inkrementieren-Muster

```php
public function update(int $id, string $title, string $body, string $now): bool
{
    $article = $this->find($id);
    if ($article === null) {
        return false;
    }
    $nextVersion = (int) $article['current_version'] + 1;

    $this->db->insert(
        'UPDATE articles SET title = ?, body = ?, current_version = ?, updated_at = ? WHERE id = ?',
        [$title, $body, $nextVersion, $now, $id],
    );
    $this->db->insert(
        'INSERT INTO article_versions (article_id, version, title, body, created_at) VALUES (?, ?, ?, ?, ?)',
        [$id, $nextVersion, $title, $body, $now],
    );
    return true;
}
```

Die Versionsnummer wird gelesen, in PHP inkrementiert und dann zurückgeschrieben. Ohne eine
Transaktion können gleichzeitige Aktualisierungen doppelte Versionsnummern erzeugen — der
`UNIQUE(article_id, version)`-Constraint fängt dies ab, aber das `UPDATE` in `articles` könnte
bereits erfolgreich sein, bevor das `INSERT` in `article_versions` fehlschlägt, wodurch der
Inhalt des Artikels nicht mehr zu seinem Verlauf passen würde.

---

## Rollback: nicht destruktiv (als neue Version kopieren)

```php
public function rollback(int $id, int $version, string $now): bool
{
    $target = $this->findVersion($id, $version);
    if ($target === null) {
        return false;
    }
    $article     = $this->find($id);
    $nextVersion = (int) $article['current_version'] + 1;
    $title       = (string) $target['title'];
    $body        = (string) $target['body'];

    $this->db->insert(
        'UPDATE articles SET title = ?, body = ?, current_version = ?, updated_at = ? WHERE id = ?',
        [$title, $body, $nextVersion, $now, $id],
    );
    $this->db->insert(
        'INSERT INTO article_versions (article_id, version, title, body, created_at) VALUES (?, ?, ?, ?, ?)',
        [$id, $nextVersion, $title, $body, $now],
    );
    return true;
}
```

Ein Rollback löscht keine Versionen — er kopiert den Inhalt der Zielversion als neue (aktuelle) Version.
Der Verlauf bleibt immer erhalten. Wenn ein Artikel auf Version 5 steht und auf Version 2 zurückgesetzt wird:

```
v1 → v2 → v3 → v4 → v5 → v6 (Kopie von v2-Inhalt)
```

---

## Versionsliste: nur Metadaten (kein Body)

`GET /articles/{id}/versions` gibt Versionsmetadaten ohne den vollständigen Body zurück:

```php
$this->db->fetchAll(
    'SELECT id, article_id, version, title, created_at FROM article_versions
     WHERE article_id = ? ORDER BY version ASC',
    [$articleId],
);
```

`body` ist in der Liste nicht enthalten — Aufrufer müssen einzelne Versionen mit
`GET /articles/{id}/versions/{version}` abrufen, um den Inhalt zu erhalten. Dies vermeidet
das Senden potenziell großer Inhalte in der Listenantwort.

---

## Schwachstellenbewertung (FT249)

### V-01 — Keine Authentifizierung: beliebiger Aufrufer kann beliebige Artikel aktualisieren oder zurücksetzen

**Risiko**: Alle Endpunkte sind nicht authentifiziert.

**Auswirkung**: Ein Angreifer kann jeden Artikel überschreiben, seinen Inhalt auf eine frühere Version zurücksetzen oder den gesamten Versionsverlauf aufzählen.

**Urteil**: **EXPOSED** — Authentifizierung hinzufügen (API-Schlüssel, JWT oder Session). Aktualisierung und Rollback sollten voraussetzen, dass der Aufrufer als Eigentümer des Artikels authentifiziert ist.

---

### V-02 — Keine Eigentümerprüfung: Jeder authentifizierte Benutzer kann jeden Artikel ändern

**Risiko**: Selbst mit Authentifizierung gibt es keine Abfrage, die auf den Eigentümer eingeschränkt ist. Jeder authentifizierte Benutzer kann den Artikel eines anderen Benutzers aktualisieren.

**Auswirkung**: Ohne `WHERE id = ? AND owner_id = ?` sind Artikel enumerierbar und von jedem mit einem gültigen Token änderbar.

**Urteil**: **EXPOSED** — eine `owner_id`-Spalte zu `articles` hinzufügen. Eigentümerschaft mit `WHERE id = ? AND owner_id = ?` in allen Schreiboperationen durchsetzen.

---

### V-03 — IDOR: Versionsverlauf eines anderen Benutzers lesen

**Risiko**: `GET /articles/{id}/versions` gibt den gesamten Versionsverlauf für jede Artikel-ID zurück.

**Auswirkung**: Ein Angreifer kann den Verlauf von Entwurfsinhalten auslesen, den der Autor möglicherweise nicht veröffentlichen wollte.

**Urteil**: **EXPOSED** — alle Lesevorgänge auf den Eigentümer beschränken: Nur der Eigentümer des Artikels (oder Rollen mit expliziter Leseberechtigung) sollte den Versionsverlauf sehen.

---

### V-04 — Race-Condition beim Versionsnummern-Inkrement

**Risiko**: `update()` liest `current_version`, inkrementiert den Wert in PHP und schreibt ihn dann zurück.
Keine Transaktion oder Zeilensperre umschließt die Lese-Schreib-Sequenz.

**Angriff**: Zwei gleichzeitige `PUT /articles/1`-Anfragen lesen beide `current_version = 3`.
Beide berechnen `nextVersion = 4`. Eine gelingt (fügt Version 4 ein); die andere schlägt beim
`UNIQUE(article_id, version)`-Constraint fehl — aber das `UPDATE articles` könnte bereits erfolgreich
gewesen sein und bei beiden Anfragen `current_version = 4` gesetzt haben, mit nur einem Versionseintrag im Verlauf.

**Urteil**: **EXPOSED** — `find` + `UPDATE` + `INSERT` in eine DB-Transaktion einschließen.
`UPDATE articles SET current_version = current_version + 1` für atomares Inkrement verwenden.

---

### V-05 — SQL-Injection über title oder body

**Angriff**: SQL-Metazeichen einbetten.

```json
{"title": "'; DROP TABLE articles; --", "body": "x"}
```

**Beobachtet**: Werte werden an `?`-Platzhalter gebunden. Der Injection-Payload wird als wörtlicher Text gespeichert.

**Urteil**: **BLOCKED** — parametrisierte Abfragen verhindern SQL-Injection.

---

### V-06 — Versionsaufzählung: unbegrenzter Verlaufszugriff

**Risiko**: `GET /articles/{id}/versions` gibt den vollständigen Versionsverlauf ohne Paginierung oder Limit zurück.

**Auswirkung**: Bei einem Artikel mit Tausenden von Versionen gibt der Endpunkt alle Zeilen in einer einzigen Antwort zurück, was hohen Speicherverbrauch und langsame Abfragen verursacht.

**Urteil**: **EXPOSED** — Paginierung (`LIMIT ? OFFSET ?`) zum Endpunkt für die Versionsliste hinzufügen. Eine Obergrenze für die Anzahl der Versionen pro Artikel erwägen.

---

### V-07 — Nicht transaktionale Operationen mit zwei Schreibvorgängen

**Risiko**: Sowohl `create()` als auch `update()` führen zwei sequenzielle Schreibvorgänge ohne umschließende DB-Transaktion durch.

**Auswirkung**: Wenn der zweite Schreibvorgang fehlschlägt (z. B. Constraint-Verletzung, Verbindungsfehler), befindet sich das System in einem inkonsistenten Zustand: `articles.current_version` kann von der Anzahl der `article_versions`-Zeilen abweichen, oder ein Artikel könnte ohne Versionseintrag existieren.

**Urteil**: **EXPOSED** — gepaarte Schreibvorgänge in `DatabaseTransactionManagerInterface::transactional()` einschließen.

---

### V-08 — Rollback auf eine Version eines anderen Artikels

**Angriff**: Einen Rollback mit einer `version`-Nummer einreichen, die nur für einen anderen Artikel existiert.

```bash
# Artikel 1 hat Versionen 1-3; Artikel 2 hat Versionen 1-5
POST /articles/1/rollback  {"version": 5}
```

**Beobachtet**: `findVersion(articleId=1, version=5)` verwendet `WHERE article_id = ? AND version = ?`
— es findet nur Versionen, die zu Artikel 1 gehören. Eine Version, die für Artikel 2 existiert, wird nicht zurückgegeben.

**Urteil**: **BLOCKED** — die Versionssuche ist auf `article_id` beschränkt.

---

### V-09 — Großer Body: keine Größenbeschränkung für Artikelinhalt

**Risiko**: `body` akzeptiert Strings beliebiger Länge ohne Validierung.

**Auswirkung**: Mehrere Megabyte große Bodys verbrauchen bei jedem Lesen Speicherplatz und Arbeitsspeicher.

**Urteil**: **EXPOSED** — eine Body-Längenprüfung hinzufügen (z. B. `strlen($body) > 1_000_000 → 422`).
Request-Größen-Middleware als äußere Grenze verwenden.

---

### V-10 — Rollback auf `version = 0` oder negative Version

**Angriff**: Einen Rollback mit Version 0 oder -1 einreichen.

```json
{"version": 0}
{"version": -1}
```

**Beobachtet**: `(int) $body['version']` akzeptiert jeden Integer. `findVersion($id, 0)` und `findVersion($id, -1)` geben `null` zurück (keine solche Version) → `404 Not Found`. Eine Version 0 wird nie gespeichert (Versionen beginnen bei 1).

**Urteil**: **BLOCKED** — `findVersion` gibt `null` für nicht existierende Versionen zurück; eine Sonderbehandlung ist nicht erforderlich.

---

## VULN-Zusammenfassung

| # | Schwachstelle | Urteil |
|---|---------------|---------|
| V-01 | Fehlende Authentifizierung an allen Endpunkten | EXPOSED |
| V-02 | Keine Eigentümerprüfung (jeder Benutzer kann jeden Artikel ändern) | EXPOSED |
| V-03 | IDOR beim Versionsverlauf | EXPOSED |
| V-04 | Race-Condition beim Versionsnummern-Inkrement | EXPOSED |
| V-05 | SQL-Injection über title/body | BLOCKED |
| V-06 | Unbegrenzte Versionsliste (keine Paginierung) | EXPOSED |
| V-07 | Nicht transaktionale gepaarte Schreibvorgänge | EXPOSED |
| V-08 | Rollback auf Version eines anderen Artikels | BLOCKED |
| V-09 | Keine Body-Größenbeschränkung | EXPOSED |
| V-10 | Rollback auf Version 0 / negativ | BLOCKED |

**Kritische Korrekturen vor dem Produktionseinsatz**:
1. **V-01 / V-02 / V-03** — Authentifizierung und Eigentümerprüfung über `owner_id` hinzufügen
2. **V-04 / V-07** — Alle Operationen mit mehreren Schreibvorgängen in `transactional()` einschließen; atomares Inkrement der Version verwenden
3. **V-06** — `LIMIT ? OFFSET ?`-Paginierung zur Versionsliste hinzufügen
4. **V-09** — Body-Größenvalidierung hinzufügen

---

## Verwandte Anleitungen

- [`document-versioning.md`](document-versioning.md) — `is_current`-Flag-Ansatz mit `DatabaseTransactionManagerInterface`
- [`content-versioning.md`](content-versioning.md) — Content-Versionierung mit linearen Versionsnummern
- [`transactions.md`](transactions.md) — `DatabaseTransactionManagerInterface`-Muster
- [`optimistic-locking.md`](optimistic-locking.md) — Vermeidung von Race-Conditions mit Versionsspalte + bedingtem UPDATE
