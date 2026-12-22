# How-to: SQLite-Fensterfunktionen verwenden

Fensterfunktionen berechnen einen Wert über eine Menge von Zeilen, *die mit der aktuellen Zeile in Beziehung stehen*, ohne sie zu einer einzigen Gruppe zusammenzufassen (wie es `GROUP BY` tut). Sie sind das richtige Werkzeug für **Rangbildung**, **laufende Summen** und **Periodenvergleich** — drei Muster, die sich nachträglich in PHP nur umständlich und langsam umsetzen lassen.

SQLite unterstützt Fensterfunktionen seit **3.25.0** (2018). NENE2 nutzt die mit PHP gebündelte SQLite-Bibliothek, die deutlich neuer ist; MySQL 8.0+ und PostgreSQL unterstützen ebenfalls dieselbe Syntax, sodass sich diese Abfragen zwischen den drei Adaptern portieren lassen, die NENE2 unterstützt.

Sie führen sie über `DatabaseQueryExecutorInterface::fetchAll()` aus wie jede andere Leseabfrage — eine spezielle Framework-Unterstützung muss nicht eingerichtet werden.

**Voraussetzung**: Sie haben ein Repository, das auf `DatabaseQueryExecutorInterface` basiert. Siehe [Datenbankgestützten Endpunkt hinzufügen](add-database-endpoint.md).

---

## 1. Die Anatomie eines Fensters

```sql
ROW_NUMBER() OVER (PARTITION BY game ORDER BY points DESC)
```

- `PARTITION BY game` — das Fenster für jedes Spiel neu starten (weglassen, um alle Zeilen als ein Fenster zu behandeln).
- `ORDER BY points DESC` — Sortierung *innerhalb* der Partition; dies definiert, was „erste“ und „vorherige“ bedeuten.

Wenn mehrere Spalten dasselbe Fenster wiederverwenden, benennen Sie es einmal mit einer `WINDOW`-Klausel:

```sql
SELECT player, game, points,
       ROW_NUMBER()  OVER w AS rn,
       RANK()        OVER w AS rnk,
       DENSE_RANK()  OVER w AS drnk
FROM scores
WINDOW w AS (PARTITION BY game ORDER BY points DESC)
ORDER BY game, points DESC;
```

---

## 2. Rangbildung: `ROW_NUMBER` vs. `RANK` vs. `DENSE_RANK`

Die drei unterscheiden sich nur darin, wie sie Gleichstände behandeln. Angenommen, zwei Spieler liegen in `chess` mit 150 Punkten gleichauf:

| player | game  | points | `ROW_NUMBER` | `RANK` | `DENSE_RANK` |
|--------|-------|--------|--------------|--------|--------------|
| b      | chess | 150    | 1            | 1      | 1            |
| c      | chess | 150    | 2            | 1      | 1            |
| a      | chess | 100    | 3            | 3      | 2            |

- **`ROW_NUMBER`** — immer eindeutig (1, 2, 3). Verwenden Sie es für stabile Paginierungs-Cursor oder „genau einen pro Gruppe auswählen“.
- **`RANK`** — Gleichplatzierte teilen sich einen Rang, die folgenden Ränge werden übersprungen (1, 1, 3). Verwenden Sie es für Bestenlisten, bei denen „gemeinsamer 1. Platz“ sinnvoll ist.
- **`DENSE_RANK`** — Gleichplatzierte teilen sich einen Rang, ohne Lücke (1, 1, 2). Verwenden Sie es zur Einteilung in Stufen oder Noten.

> Wählen Sie die Rang-Funktion bewusst. Gibt eine Bestenliste gleichplatzierten Spielern unterschiedliche Ränge, wurden fast immer `RANK` und `ROW_NUMBER` verwechselt.

In einer Repository-Methode:

```php
/**
 * @return list<array{player: string, game: string, points: int, rank: int}>
 */
public function topRankedByGame(string $game): array
{
    return $this->executor->fetchAll(
        'SELECT player, game, points,
                RANK() OVER (PARTITION BY game ORDER BY points DESC) AS rank
         FROM scores
         WHERE game = :game
         ORDER BY points DESC',
        ['game' => $game],
    );
}
```

---

## 3. Laufende Summe: ein Aggregat als Fenster

Jedes Aggregat (`SUM`, `AVG`, `COUNT`, …) wird zu einem *laufenden* Aggregat, wenn es mit einer `OVER (...)`-Klausel und einem Rahmen versehen wird:

```sql
SELECT created_at, points,
       SUM(points) OVER (ORDER BY created_at ROWS UNBOUNDED PRECEDING) AS running_total
FROM scores
ORDER BY created_at;
```

| created_at | points | running_total |
|------------|--------|---------------|
| 2026-01-01 | 100    | 100           |
| 2026-01-02 | 150    | 250           |
| 2026-01-03 | 150    | 400           |
| 2026-01-04 | 90     | 490           |

`ROWS UNBOUNDED PRECEDING` bedeutet „jede Zeile vom Beginn der Partition bis zur aktuellen Zeile“. Ohne einen expliziten Rahmen summiert der Standard (`RANGE UNBOUNDED PRECEDING`) **alle Zeilen, die beim `ORDER BY`-Wert gleichauf liegen**, in denselben Schritt — eine subtile Quelle falscher Summen, wenn Zeitstempel kollidieren. Geben Sie `ROWS` explizit an, wenn Sie eine echte zeilenweise laufende Summe benötigen.

---

## 4. Periodenvergleich: `LAG` und `LEAD`

`LAG` liest eine Spalte aus der *vorherigen* Zeile im Fenster; `LEAD` liest die *nächste*. So lässt sich ein Delta ohne Self-Join berechnen:

```sql
SELECT created_at, points,
       points - LAG(points) OVER (ORDER BY created_at) AS delta
FROM scores
ORDER BY created_at;
```

| created_at | points | delta |
|------------|--------|-------|
| 2026-01-01 | 100    | *null* |
| 2026-01-02 | 150    | 50    |
| 2026-01-03 | 150    | 0     |
| 2026-01-04 | 90     | −60   |

Das `delta` der ersten Zeile ist `NULL`, weil es keine vorherige Zeile gibt. Geben Sie einen Standardwert an, um eine nachgelagerte NULL-Behandlung zu vermeiden: `LAG(points, 1, 0)` gibt `0` statt `NULL` für die erste Zeile zurück. Bilden Sie andernfalls `NULL` in Ihrem DTO auf einen typisierten Wert ab, anstatt es in die JSON-Antwort durchsickern zu lassen.

---

## 5. Nach einem Fensterergebnis filtern

Sie können eine Fensterfunktion **nicht** in einer `WHERE`-Klausel verwenden — Fenster werden *nach* `WHERE` ausgewertet. Kapseln Sie die Abfrage in einer Unterabfrage (oder CTE) und filtern Sie nach dem Alias:

```sql
WITH ranked AS (
    SELECT player, game, points,
           ROW_NUMBER() OVER (PARTITION BY game ORDER BY points DESC) AS rn
    FROM scores
)
SELECT player, game, points
FROM ranked
WHERE rn <= 3            -- top 3 per game
ORDER BY game, points DESC;
```

Diese „Top-N-pro-Gruppe“-Form ist der häufigste Anwendungsfall in der Praxis; verwenden Sie sie anstelle von `N` separaten `LIMIT`-Abfragen.

---

## 6. Als typisierte Antwort zurückgeben

Halten Sie das SQL im Repository und bilden Sie das Ergebnis auf ein readonly-DTO ab, bevor es den Controller erreicht — übergeben Sie nicht das rohe `array` über die Grenze:

```php
final readonly class GameRanking
{
    public function __construct(
        public int $rank,
        public string $player,
        public int $points,
    ) {}
}
```

```php
/** @return list<GameRanking> */
public function topRankedByGame(string $game): array
{
    $rows = $this->executor->fetchAll(
        'SELECT player, points,
                RANK() OVER (PARTITION BY game ORDER BY points DESC) AS rank
         FROM scores WHERE game = :game ORDER BY points DESC',
        ['game' => $game],
    );

    return array_map(
        static fn (array $r): GameRanking => new GameRanking(
            rank: (int) $r['rank'],
            player: (string) $r['player'],
            points: (int) $r['points'],
        ),
        $rows,
    );
}
```

PDO kann Spaltenwerte je nach Treiber und Spaltentyp als Zeichenketten zurückgeben; casten Sie sie daher innerhalb des Mappers (`(int)`, `(float)`) — das Fensterfunktions-Ergebnis (`rank`, `running_total`) ist keine Ausnahme.

---

## Tücken

- **`WHERE` kann Fenster-Aliase nicht sehen** — in einer äußeren Abfrage/CTE filtern (§5).
- **Standardrahmen ist `RANGE`, nicht `ROWS`** — bei laufenden Summen explizit `ROWS UNBOUNDED PRECEDING` verwenden (§3).
- **`LAG`/`LEAD` geben `NULL` an den Rändern zurück** — einen Standardwert übergeben oder auf einen typisierten Wert abbilden (§4).
- **Portabilität** — die obige Syntax ist Standard und läuft auf SQLite 3.25+, MySQL 8.0+ und PostgreSQL. Wenn Sie ein älteres MySQL (5.7) unterstützen müssen, sind Fensterfunktionen nicht verfügbar; greifen Sie auf einen Self-Join zurück oder berechnen Sie in PHP.
- **Die `ORDER BY`-Spalten indexieren** — `PARTITION BY` / `ORDER BY` eines Fensters profitieren von denselben Indizes wie eine normale Sortierung.

---

## Verwandte Anleitungen

- [Datenbanktransaktionen verwenden](use-transactions.md) — atomare mehrstufige Schreibvorgänge
- [Bestenlisten-Rangbildung](leaderboard-ranking.md) — ein Produktrezept, das auf Rangbildung aufbaut
- [Datenbankgestützten Endpunkt hinzufügen](add-database-endpoint.md) — Verdrahtung von Repository und Executor
