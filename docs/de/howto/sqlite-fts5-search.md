# How-to: SQLite-FTS5-Volltextsuche

> **FT-Referenz**: FT254 (`NENE2-FT/ftslog`) — Volltextsuche mit SQLite FTS5

Diese Anleitung demonstriert die Volltextsuche (FTS) mit der eingebauten FTS5-Erweiterung von SQLite. Eine virtuelle
`posts_fts`-Tabelle spiegelt die `posts`-Tabelle und wird über Trigger synchron gehalten.
Die Suche verwendet `MATCH`; die Ergebnisse werden über `fts.rank` nach Relevanz sortiert.

---

## Endpunkte

| Methode | Pfad             | Beschreibung                            |
|---------|------------------|-----------------------------------------|
| `POST`  | `/posts`         | Beitrag erstellen (automatisch indiziert) |
| `GET`   | `/posts`         | Alle Beiträge auflisten                 |
| `GET`   | `/posts/search`  | Volltextsuche (`?q=`)                   |

> **Routenreihenfolge**: `/posts/search` und `/posts/{id}` können in beliebiger Reihenfolge
> registriert werden. Der Router prüft Routen mit weniger Pfadparametern zuerst, daher erreicht
> `GET /posts/search` immer den eigenen Handler.

---

## Schema: Virtuelle FTS5-Tabelle + Trigger

```sql
CREATE TABLE IF NOT EXISTS posts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL DEFAULT '',
    tags       TEXT    NOT NULL DEFAULT '',  -- leerzeichen-getrennte Tag-Zeichenkette
    created_at TEXT    NOT NULL
);

-- Virtuelle FTS5-Tabelle: spiegelt posts für die Volltextsuche
CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(
    title,
    body,
    tags,
    content='posts',      -- externe Content-Tabelle
    content_rowid='id'    -- rowid-Spalte in der Content-Tabelle
);

-- FTS-Index mit posts synchron halten
CREATE TRIGGER IF NOT EXISTS posts_ai AFTER INSERT ON posts BEGIN
    INSERT INTO posts_fts(rowid, title, body, tags)
    VALUES (new.id, new.title, new.body, new.tags);
END;

CREATE TRIGGER IF NOT EXISTS posts_ad AFTER DELETE ON posts BEGIN
    INSERT INTO posts_fts(posts_fts, rowid, title, body, tags)
    VALUES ('delete', old.id, old.title, old.body, old.tags);
END;

CREATE TRIGGER IF NOT EXISTS posts_au AFTER UPDATE ON posts BEGIN
    INSERT INTO posts_fts(posts_fts, rowid, title, body, tags)
    VALUES ('delete', old.id, old.title, old.body, old.tags);
    INSERT INTO posts_fts(rowid, title, body, tags)
    VALUES (new.id, new.title, new.body, new.tags);
END;
```

**`content='posts'`** deklariert `posts_fts` als External-Content-Tabelle — sie speichert FTS-Tokens,
delegiert aber die eigentliche Textspeicherung an `posts`. Dadurch wird eine Verdoppelung des
vollen Texts vermieden.

**`content_rowid='id'`** teilt FTS5 mit, welche Spalte in `posts` als rowid für den Join verwendet wird.

**Trigger** halten den FTS-Index synchron. Ohne sie würden Inserts, Updates und Deletes in `posts`
nicht in `posts_fts` übernommen. Der Delete-Trigger verwendet die spezielle `'delete'`-Befehlssyntax,
um eine Zeile aus dem FTS-Index zu entfernen.

---

## Tags als leerzeichengetrennter String

```php
$tags = isset($body['tags']) && is_string($body['tags']) ? trim($body['tags']) : '';
// z. B. "php api backend"
$post = $this->repo->create($title, $postBody, $tags, $now);
```

Tags werden als leerzeichengetrennter String gespeichert (z. B. `"php api backend"`) statt
als JSON-Array oder M:N-Join-Tabelle. Dadurch kann FTS5 die Tags ohne JOIN durchsuchen —
eine Suche nach `kubernetes` trifft einen Beitrag mit dem Tag `"docker kubernetes devops"`.

**Kompromiss**:

| Ansatz | Per FTS durchsuchbar | Exakter Tag-Filter | Kanonische Tag-Entität |
|---|---|---|---|
| Leerzeichengetrennter String | ✅ | ❌ (LIKE nötig) | ❌ |
| M:N-Join-Tabelle | ❌ (JOIN erforderlich) | ✅ (IN-Klausel) | ✅ |
| JSON-Array-Spalte | Begrenzt (`json_each`) | Begrenzt | ❌ |

Den M:N-Join-Tabellen-Ansatz verwenden (siehe [`multi-value-tag-filter.md`](multi-value-tag-filter.md)),
wenn das exakte Filtern nach Tags der primäre Anwendungsfall ist.

---

## Volltextsuche: `MATCH` + `rank`

```php
public function search(string $query): array
{
    if (trim($query) === '') {
        return [];
    }

    $rows = $this->executor->fetchAll(
        'SELECT p.*, fts.rank
         FROM posts_fts fts
         JOIN posts p ON p.id = fts.rowid
         WHERE posts_fts MATCH ?
         ORDER BY fts.rank',
        [$query],
    );

    return array_map(
        static fn (array $row): SearchResult => new SearchResult(
            new Post(...),
            (float) $row['rank'],
        ),
        $rows,
    );
}
```

`WHERE posts_fts MATCH ?` sucht über alle indizierten Spalten (`title`, `body`, `tags`).
Der `?`-Platzhalter ist ein parametrisierter Wert — der Query-String wird nicht in SQL
interpoliert und kann daher die Abfragestruktur nicht ändern.

`fts.rank` ist ein negativer Float — niedrigere (negativere) Werte bedeuten höhere Relevanz.
`ORDER BY fts.rank` sortiert aufsteigend, sodass die besten Treffer zuerst erscheinen.

---

## FTS5-Abfragesyntax

FTS5 unterstützt eine umfangreiche Abfragesprache, die als MATCH-Wert übergeben wird:

| Abfrage | Trifft |
|---------|--------|
| `php` | Jeden Beitrag, der „php“ enthält |
| `php api` | Beiträge, die **sowohl** „php“ als auch „api“ enthalten (Standard: implizites AND) |
| `php AND api` | Beiträge, die sowohl „php“ als auch „api“ enthalten (explizit, wie oben) |
| `php OR api` | Beiträge, die „php“ oder „api“ enthalten |
| `"quick brown"` | Beiträge, die die exakte Phrase „quick brown“ enthalten |
| `php*` | Beiträge, bei denen ein Token mit „php“ beginnt (Präfixsuche) |
| `title:php` | Beiträge, bei denen die Titelspalte „php“ enthält |
| `php NOT python` | Beiträge mit „php“, aber ohne „python“ |

Phrasensuche (`"..."`) trifft exakte Token-Sequenzen.
Spaltenbeschränkte Suche (`title:php`) begrenzt den Treffer auf eine Spalte.

> **Stolperfalle**: Der Standardoperator von FTS5 zwischen einzelnen Begriffen ist **AND**, nicht OR — `php api`
> verlangt *beide* Begriffe. Für OR-Semantik den expliziten Operator `OR` verwenden (`php OR api`).

---

## Behandlung ungültiger Abfragen: try-catch → 400

Bei ungültiger Abfragesyntax wird eine `PDOException` geworfen (oder eine Exception, die sie kapselt):

```php
private function searchPosts(ServerRequestInterface $request): ResponseInterface
{
    $query = isset($params['q']) && is_string($params['q']) ? trim($params['q']) : '';

    if ($query === '') {
        return $this->json->create(['error' => 'q query parameter is required'], 422);
    }

    try {
        $results = $this->repo->search($query);
    } catch (\Exception $e) {
        // FTS5 wirft bei Syntaxfehlern (z. B. nicht geschlossene Anführungszeichen: '"unclosed')
        return $this->json->create(['error' => 'invalid search query'], 400);
    }

    return $this->json->create([...]);
}
```

Ungültige FTS-Abfragen (nicht geschlossene Anführungszeichen, fehlerhafte Operatoren) führen zu
einer DB-Exception. Das Abfangen und Zurückgeben von `400 Bad Request` verhindert, dass ein `500`
zum Client durchsickert.

---

## Ignorieren der Groß-/Kleinschreibung

FTS5 unterscheidet standardmäßig nicht zwischen Groß- und Kleinschreibung. Eine Suche nach `php`
trifft Beiträge, die `PHP`, `Php` oder `php` enthalten. Der Standard-Tokenizer `unicode61` gleicht
die Groß-/Kleinschreibung auch bei Nicht-ASCII-Zeichen an. Stemming für englische Wörter erfordert den optionalen
`porter`-Tokenizer (`tokenize='porter'`).

---

## Suchantwort

```json
GET /posts/search?q=php

{
    "query": "php",
    "total": 2,
    "items": [
        {
            "id": 1,
            "title": "PHP Framework",
            "body": "Building APIs with PHP",
            "tags": "php backend",
            "created_at": "2026-05-27T10:00:00Z",
            "rank": -1.234
        }
    ]
}
```

`rank` ist in jedem Ergebnis zur clientseitigen Anzeige oder Sortierung enthalten.
Niedrigerer (negativerer) `rank` = höhere Relevanz.

---

## Vergleich: FTS5 vs. LIKE-Suche

| Funktion | FTS5 MATCH | LIKE `%term%` |
|---|---|---|
| Indiziert | ✅ | ❌ (vollständiger Scan) |
| Relevanzranking | ✅ (`rank`) | ❌ |
| Mehrwort-Suche | ✅ (natürlich) | ❌ (mehrere LIKE erforderlich) |
| Phrasensuche | ✅ (`"..."`) | Teilweise (`%quick brown%`) |
| Ignoriert Groß-/Kleinschreibung | ✅ (Unicode) | ✅ (nur ASCII) |
| Präfixsuche | ✅ (`php*`) | ✅ (`php%`) |
| Spaltenbeschränkt | ✅ (`title:php`) | ❌ |
| Einrichtungsaufwand | Virtuelle FTS-Tabelle + Trigger | Keiner |

FTS5 wird für große Datensätze bevorzugt, bei denen die Suche eine Hauptfunktion ist. LIKE ist
ausreichend für kleine Tabellen oder einfache Präfix-Autovervollständigung.

---

## Verwandte Anleitungen

- [`use-fts5-search.md`](use-fts5-search.md) — FTS5 zu einer bestehenden Tabelle hinzufügen
- [`search-autocomplete.md`](search-autocomplete.md) — LIKE-basierte Präfix-Autovervollständigung (searchlog FT157)
- [`multi-value-tag-filter.md`](multi-value-tag-filter.md) — M:N-Tag-Filterung mit AND/OR-Semantik
- [`event-analytics-api.md`](event-analytics-api.md) — `json_extract()` für JSON-Eigenschaftssuche
