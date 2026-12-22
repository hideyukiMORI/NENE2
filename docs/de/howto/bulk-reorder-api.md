# How-to: Bulk-Reorder-API (Drag-and-Drop-Sortierung)

Eine Drag-and-Drop-Oberfläche sendet die *gesamte* neue Reihenfolge einer Liste in einer Anfrage: `[itemC, itemA, itemD, itemB]`. Ein naiver Server führt ein `UPDATE` pro Element aus. Das kostet N Roundtrips und hinterlässt eine nur halb angewendete Reihenfolge, wenn eines davon fehlschlägt.

Der richtige Ansatz ist **eine Transaktion**, die jede Position mit vom Server vergebenen Werten neu schreibt, eingeschränkt auf das Board des Eigentümers. Wie sie geschrieben wird, hängt von einer Sache ab: **ob `position` eine `UNIQUE (board_id, position)`-Beschränkung hat.**

> **Verifizierte Tücke (FT352).** SQLite prüft `UNIQUE` **pro Zeile**, während ein `UPDATE` angewendet wird. Daher setzt *jede* Anweisung, die Positionen vertauscht — selbst ein einzelnes `CASE WHEN` über alle Zeilen — vorübergehend zwei Zeilen auf dieselbe Position und schlägt mit `UNIQUE constraint failed: items.board_id, items.position` fehl. Eine einzelne Anweisung reicht **nur aus, wenn `position` keine `UNIQUE`-Beschränkung hat** (§1). Mit der Beschränkung benötigen Sie einen zweiphasigen Schreibvorgang innerhalb einer Transaktion (§1.1). Der lauffähige Beweis befindet sich in [`NENE2-examples/reorderlog`](https://github.com/hideyukiMORI/NENE2-examples/tree/main/reorderlog).

**Voraussetzung**: Eine Tabelle mit einer Integer-Spalte `position`, deren Werte jeweils innerhalb eines übergeordneten Elements (`board_id`, `list_id`, …) gelten. Siehe [Content-Pinning](content-pinning.md) für den Einzelelement-Fall.

---

## 1. Eine Anweisung (keine `UNIQUE`-Beschränkung auf `position`)

Der Client sendet nur die *geordnete Liste der IDs*. Der Server leitet die Positionen aus dem Array-Index ab — er vertraut niemals vom Client gelieferten Positionsnummern. Wenn `position` nur eine indexierte Spalte ist (kein `UNIQUE`), reicht eine einzelne Anweisung aus:

```php
/**
 * @param list<int> $orderedIds  ids in their new display order
 * @return int  number of rows actually updated
 */
public function reorder(int $boardId, array $orderedIds): int
{
    $cases  = '';
    $params = [];
    foreach (array_values($orderedIds) as $position => $id) {
        $cases   .= ' WHEN id = ? THEN ?';
        $params[] = $id;
        $params[] = $position;          // position = array index, not client input
    }

    $placeholders = implode(',', array_fill(0, count($orderedIds), '?'));
    $sql = "UPDATE items
            SET position = CASE{$cases} END
            WHERE board_id = ? AND id IN ({$placeholders})";

    return $this->executor->execute(
        $sql,
        [...$params, $boardId, ...$orderedIds],
    );
}
```

Gegen SQLite verifiziert — Neusortierung der IDs `[1,2,3,4]` zu `[3,1,4,2]` in einer Anweisung:

```
affected = 4
position 0 -> item 3
position 1 -> item 1
position 2 -> item 4
position 3 -> item 2
```

Die Positionen werden aus dem Array-Index als `0..n-1` neu zugewiesen, sodass das Ergebnis stets zusammenhängend ist, unabhängig davon, was der Client gesendet hat.

---

## 1.1. Zweiphasiger Schreibvorgang, wenn `position` `UNIQUE` ist

Wenn `UNIQUE (board_id, position)` Ihre Sortierung absichert (empfohlen — das verhindert doppelte Positionen auf Datenbankebene), schlägt die obige einzelne Anweisung in dem Moment fehl, in dem sie zwei Zeilen vertauscht. Verschieben Sie zuerst jede Position in einen kollisionsfreien Bereich und weisen Sie dann die endgültigen Werte zu — beide Schritte in **einer Transaktion**, sodass der Zwischenzustand nie beobachtbar ist:

```php
public function reorder(int $boardId, array $orderedIds): void
{
    $this->tx->transactional(function ($executor) use ($boardId, $orderedIds): void {
        // Phase 1: move every position to a unique negative value (no collisions).
        $executor->execute(
            'UPDATE items SET position = -1 - position WHERE board_id = ?',
            [$boardId],
        );

        // Phase 2: assign final positions from the array index.
        $cases = '';
        $params = [];
        foreach ($orderedIds as $position => $id) {
            $cases   .= ' WHEN id = ? THEN ?';
            $params[] = $id;
            $params[] = $position;
        }
        $placeholders = implode(',', array_fill(0, count($orderedIds), '?'));
        $executor->execute(
            "UPDATE items SET position = CASE{$cases} END WHERE board_id = ? AND id IN ({$placeholders})",
            [...$params, $boardId, ...$orderedIds],
        );
    });
}
```

`-1 - position` bildet `0,1,2,…` auf `-1,-2,-3,…` ab — verschiedene Werte, die nicht mit den endgültigen `0..n-1` kollidieren können. Siehe [Transaktionen verwenden](use-transactions.md) für die `transactional()`-Regel (Repositories *innerhalb* des Callbacks instanziieren). Der Test `testReorderAdjacentSwapDoesNotCollide` von `reorderlog` prüft genau den Tausch, der eine einzelne Anweisung zum Scheitern bringt.

---

## 2. Die Anzahl betroffener Zeilen ist Ihre Integritätsprüfung

`execute()` gibt die Anzahl der Zeilen zurück, auf die `WHERE board_id = ? AND id IN (...)` zutrifft. Vergleichen Sie diese Zahl mit der Anzahl der angeforderten IDs:

```php
$updated = $this->reorder($boardId, $orderedIds);
if ($updated !== count($orderedIds)) {
    // The client referenced ids that are not in this board (or do not exist).
    throw new ValidationException(/* 'ids' => 'contains items not in this board' */);
}
```

Diese einzelne Prüfung wehrt den größten Teil der unten beschriebenen Angriffe ab: Jede ID, die zu einem anderen Board gehört oder nicht existiert, erfüllt die `WHERE`-Bedingung einfach nicht, sodass die Anzahl zu niedrig ausfällt und die gesamte Neusortierung abgelehnt wird.

> Führen Sie das `UPDATE` und die Anzahlprüfung innerhalb von `transactional()` aus, damit eine fehlgeschlagene Prüfung das `UPDATE` zurückrollt; das einzelne `UPDATE` ist atomar, aber zum Zeitpunkt der Prüfung bereits angewendet. Siehe [Transaktionen verwenden](use-transactions.md).

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest

Ziel: `PUT /boards/{boardId}/order` mit dem Body `{ "ids": [...] }`, authentifiziert, `board_id` auf den Aufrufer eingeschränkt.

### ATK-01 — Ein Board neu sortieren, das Ihnen nicht gehört (IDOR) 🚫 BLOCKED

**Angriff**: Ein gültiges `ids`-Array senden, aber eine `boardId`, die einem anderen Benutzer gehört.
**Ergebnis**: BLOCKED — die Eigentümerschaft wird vor der Abfrage geprüft (`board.owner_id === caller`), andernfalls wird `404` zurückgegeben; selbst wenn diese Prüfung übersprungen würde, träfe `WHERE board_id = ?` keine der Zeilen, auf die sich die IDs des Aufrufers beziehen, sodass die Anzahl betroffener Zeilen 0 wäre und die Anfrage abgelehnt würde.

---

### ATK-02 — Ein fremdes Element in die Reihenfolge einschmuggeln 🚫 BLOCKED

**Angriff**: Eine `id` aus einem anderen Board mitsenden, um das zugehörige Element zu verschieben oder offenzulegen.
**Ergebnis**: BLOCKED — `WHERE board_id = ? AND id IN (...)` schließt die fremde ID aus; Anzahl betroffener Zeilen < Anzahl angeforderter IDs → `422`, kein partielles Schreiben.

---

### ATK-03 — Teilreihenfolge (IDs weglassen, um Lücken zu erzeugen) 🚫 BLOCKED

**Angriff**: Nur die Hälfte der Board-IDs senden, um den Rest auf veralteten Positionen zu belassen.
**Ergebnis**: BLOCKED — der Handler verlangt, dass die übermittelte Menge der aktuellen ID-Menge des Boards entspricht (Anzahl + Zugehörigkeit), und lehnt unvollständige Payloads ab.

---

### ATK-04 — Explizite Positionsnummern einschleusen 🚫 BLOCKED

**Angriff**: `{ "ids": [...], "positions": [99, -1, ...] }` senden, in der Hoffnung, dass der Server sie berücksichtigt.
**Ergebnis**: BLOCKED — der Server ignoriert jede vom Client gelieferte Position; `position` ist der Array-Index. Zusätzliche Body-Felder werden vom readonly DTO verworfen.

---

### ATK-05 — SQL-Injection via id / position 🚫 BLOCKED

**Angriff**: `ids: ["1); DROP TABLE items;--", ...]`.
**Ergebnis**: BLOCKED — jede ID und Position ist ein gebundener Parameter; die `CASE`/`IN`-Platzhalter werden anhand der Anzahl der IDs generiert, und Client-Werte werden nie per Konkatenation in das SQL eingefügt.

---

### ATK-06 — Doppelte IDs, um Positionen zu beschädigen 🚫 BLOCKED

**Angriff**: `ids: [5, 5, 5]`, sodass eine Zeile mehrere `CASE`-Zweige erhält.
**Ergebnis**: BLOCKED — das DTO validiert die ID-Eindeutigkeit; SQLite würde ohnehin nur das erste passende `WHEN` anwenden, und die Anzahlprüfung würde fehlschlagen (eine betroffene Zeile bei drei übermittelten IDs).

---

### ATK-07 — Überdimensionierte Payload (DoS) 🚫 BLOCKED

**Angriff**: 1.000.000 IDs posten, um ein riesiges `CASE` aufzubauen.
**Ergebnis**: BLOCKED — `RequestSizeLimitMiddleware` begrenzt die Größe des Bodys, und der Handler lehnt Arrays ab, die größer sind als die Zeilenanzahl des Boards.

---

### ATK-08 — Nicht-ganzzahlige / negative IDs 🚫 BLOCKED

**Angriff**: `ids: ["abc", -1, 1.5]`.
**Ergebnis**: BLOCKED — die DTO-Validierung wandelt jeden Eintrag um und prüft, ob er eine positive Ganzzahl ist (`422` bei Fehlschlag), bevor SQL ausgeführt wird.

---

### ATK-09 — Race Condition bei gleichzeitiger Neusortierung 🚫 BLOCKED

**Angriff**: Zwei Neusortierungen gleichzeitig auslösen, um Positionen zu vermischen.
**Ergebnis**: BLOCKED — jede Neusortierung läuft in einer Transaktion; der letzte Schreiber gewinnt mit einer vollständig konsistenten `0..n-1`-Reihenfolge, niemals mit einer Mischung aus beiden. Der zweiphasige Schreibvorgang (§1.1) hält den Zwischenzustand innerhalb der Transaktion, sodass ein gleichzeitiger Leser nie eine partielle oder kollidierende Reihenfolge sieht.

---

### ATK-10 — Positionsüberlauf / nicht zusammenhängendes Ergebnis 🚫 BLOCKED

**Angriff**: Hoffen, dass wiederholte Neusortierungen die Positionen zu riesigen oder lückenhaften Werten driften lassen.
**Ergebnis**: BLOCKED — jede Neusortierung schreibt Positionen ab `0` neu, sodass die Werte der Spalte stets lückenlos und durch die Zeilenanzahl begrenzt sind.

---

### ATK-11 — Leere Reihenfolge, um Positionen zu löschen 🚫 BLOCKED

**Angriff**: `ids: []`.
**Ergebnis**: BLOCKED — leere Arrays scheitern an der Validierung (`min 1`), und eine leere ID-Liste würde `CASE END` ergeben, einen Syntaxfehler, der nie ausgeführt wird.

---

### ATK-12 — Mandantenübergreifende Board-ID-Enumeration 🚫 BLOCKED

**Angriff**: `boardId`-Werte durchprobieren, um anhand unterschiedlicher Antworten herauszufinden, welche Boards existieren.
**Ergebnis**: BLOCKED — für unbekannte und für fremde Boards wird dasselbe `404` zurückgegeben; weder Anzahl noch Antwortzeit lassen einen Unterschied erkennen.

---

### ATK-Zusammenfassung

| ID | Angriff | Ergebnis |
|----|--------|--------|
| ATK-01 | Fremdes Board neu sortieren (IDOR) | 🚫 BLOCKED |
| ATK-02 | Fremdes Element einschmuggeln | 🚫 BLOCKED |
| ATK-03 | Teilreihenfolge / Lücken | 🚫 BLOCKED |
| ATK-04 | Explizite Positionen einschleusen | 🚫 BLOCKED |
| ATK-05 | SQL-Injection | 🚫 BLOCKED |
| ATK-06 | Doppelte IDs | 🚫 BLOCKED |
| ATK-07 | Überdimensionierte Payload | 🚫 BLOCKED |
| ATK-08 | Nicht-ganzzahlige / negative IDs | 🚫 BLOCKED |
| ATK-09 | Race Condition bei gleichzeitiger Neusortierung | 🚫 BLOCKED |
| ATK-10 | Positionsüberlauf / Lücken | 🚫 BLOCKED |
| ATK-11 | Leere Reihenfolge | 🚫 BLOCKED |
| ATK-12 | Board-ID-Enumeration | 🚫 BLOCKED |

**12 BLOCKED, 0 EXPOSED.** Keine kritischen Befunde. Die Kombination aus *vom Server vergebenen Positionen* (Array-Index, niemals Client-Eingabe) und der *Integritätsprüfung über die Anzahl betroffener Zeilen und die ID-Menge* mit einem auf das Board beschränkten `WHERE` schließt die Angriffsfläche beim Neusortieren. Die eine *Korrektheits*-Falle (kein Sicherheitsbefund) ist die `UNIQUE (board_id, position)`-Beschränkung: Sie lässt eine einzelne `CASE`-Anweisung bei jedem Tausch fehlschlagen, verwenden Sie daher den zweiphasigen transaktionalen Schreibvorgang aus §1.1 — verifiziert in [`NENE2-examples/reorderlog`](https://github.com/hideyukiMORI/NENE2-examples/tree/main/reorderlog).

---

## Verwandte Anleitungen

- [Content-Pinning](content-pinning.md) — Positionsverwaltung für Einzelelemente
- [Pin- / Bookmark-Sortierung](pin-bookmark-ordering.md) — Sortierung pro Benutzer
- [Transaktionen verwenden](use-transactions.md) — Neusortierungen über mehrere Tabellen atomar ausführen
