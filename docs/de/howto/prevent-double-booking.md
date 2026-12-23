# Wie man Doppelbuchungen verhindert (Reservierungs- und Kapazitätsdurchsetzung)

Reservierungssysteme haben zwei unterschiedliche Fehlermodi, die separat behandelt werden müssen:

1. **Doppelte Reservierung** — derselbe Benutzer versucht, denselben Slot zweimal zu buchen
2. **Überkapazität** — die Anzahl der Reservierungen würde das Limit des Slots überschreiten

Beide Anfragen müssen abgelehnt werden, erfordern aber unterschiedliche Fehlerantworten.
Diese Anleitung zeigt, wie man sie unterscheidet und sich gegen gleichzeitige Konflikte absichert.

---

## 1. Schema: UNIQUE-Constraint + Kapazitätsspalte

```sql
CREATE TABLE slots (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    date     TEXT    NOT NULL,
    time     TEXT    NOT NULL,
    capacity INTEGER NOT NULL DEFAULT 1,
    UNIQUE(date, time)
);

CREATE TABLE reservations (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    slot_id    INTEGER NOT NULL REFERENCES slots(id),
    user_id    TEXT    NOT NULL,
    created_at TEXT    NOT NULL,
    UNIQUE(slot_id, user_id)  -- Letztes-Mittel-Schutz gegen Doppelreservierungen
);
CREATE INDEX idx_reservations_slot ON reservations (slot_id);
```

Der `UNIQUE(slot_id, user_id)`-Constraint ist das Sicherheitsnetz — er verhindert Doppelreservierungen,
selbst wenn die Anwendungslogik einen Fehler hat. Aber er kann nicht sagen, *warum* das INSERT fehlschlug.

---

## 2. Duplikat und Kapazitätsüberschreitung durch explizite Prüfung unterscheiden

`DatabaseConstraintException` enthält keine Informationen auf Spaltenebene darüber, welcher Constraint
ausgelöst hat. Um unterschiedliche 409-Antworten zurückzugeben, vor dem INSERT jede Bedingung einzeln prüfen:

```php
public function reserve(int $slotId, string $userId): ?Reservation
{
    // 1. Zuerst auf Doppelreservierung prüfen
    $existing = $this->db->fetchOne(
        'SELECT id FROM reservations WHERE slot_id = ? AND user_id = ?',
        [$slotId, $userId],
    );
    if ($existing !== null) {
        throw new AlreadyReservedException('User already has a reservation.');
    }

    // 2. Verbleibende Kapazität prüfen
    $slot = $this->findSlot($slotId);
    if ($slot === null || $slot->available() === 0) {
        return null; // Aufrufer mappt null → 409 slot-full
    }

    // 3. INSERT — UNIQUE-Constraint als letzter Schutz
    $id = $this->db->insert(
        'INSERT INTO reservations (slot_id, user_id, created_at) VALUES (?, ?, ?)',
        [$slotId, $userId, $now],
    );

    return new Reservation((int) $id, $slotId, $userId, $now);
}
```

Eine **Domänen-Exception** (`AlreadyReservedException`) für die nach außen sichtbare Geschäftsregel verwenden,
nicht `DatabaseConstraintException` — die ein Datenbankschicht-Ereignis signalisiert, keine Geschäftsbedingung.

---

## 3. Handler: auf unterschiedliche 409-Antworten mappen

```php
try {
    $reservation = $this->repo->reserve($slotId, $userId);
} catch (AlreadyReservedException) {
    return $this->problems->create(
        $request, 'already-reserved', 'Already Reserved', 409,
        'You already have a reservation for this slot.',
    );
}

if ($reservation === null) {
    return $this->problems->create(
        $request, 'slot-full', 'Slot Full', 409,
        'No capacity remaining for this slot.',
    );
}
```

---

## 4. Verfügbarkeit in SQL berechnen (N+1 vermeiden)

Reservierungen in derselben Abfrage wie den Slot-Abruf zählen:

```sql
SELECT s.*, COUNT(r.id) AS reserved
FROM slots s
LEFT JOIN reservations r ON r.slot_id = s.id
WHERE s.id = ?
GROUP BY s.id
```

Dann `available = capacity - reserved`. Niemals alle Reservierungen abrufen, um sie in PHP zu zählen.

---

## 5. Nebenläufigkeit: TOCTOU und wann es wichtig ist

Das explizite Prüfen-dann-Einfügen-Muster hat ein **TOCTOU (Time-of-Check / Time-of-Use)-Fenster**:
Zwei gleichzeitige Anfragen können beide die Kapazitätsprüfung bestehen und dann beide versuchen, ein INSERT auszuführen.

| Datenbank | Verhalten |
|---|---|
| **SQLite** | Schreibvorgänge werden pro Datenbank serialisiert: Es läuft immer nur ein Schreibvorgang. Beim selben Benutzer trifft das zweite INSERT den UNIQUE-Constraint und wirft `DatabaseConstraintException`. Bei verschiedenen Benutzern greift der Constraint nicht, daher benötigt die Kapazität weiterhin die unten gezeigte Transaktion. |
| **PostgreSQL** unter hoher Nebenläufigkeit | Zwei Anfragen mit unterschiedlichen `user_id` können beide die `available > 0`-Prüfung bestehen und beide ein INSERT ausführen, wodurch die Kapazität um 1 überschritten wird. Der UNIQUE-Constraint löst nicht aus (verschiedene Benutzer). |

**Fix für PostgreSQL**: Prüfung und INSERT in einer `SERIALIZABLE`-Transaktion kapseln, oder
`SELECT ... FOR UPDATE` auf der Slot-Zeile verwenden, um sie vor dem Lesen zu sperren:

```php
$this->txManager->transactional(function (DatabaseQueryExecutorInterface $tx) use ($slotId, $userId): ?Reservation {
    $db = new SqliteBookingRepository($tx);
    // Alle Abfragen in diesem Closure teilen dasselbe serialisierbare Snapshot
    return $db->reserveWithinTransaction($slotId, $userId);
});
```

Für SQLite verhindert der UNIQUE-Constraint allein nur doppelte Reservierungen desselben Benutzers; auch dort Kapazitätsprüfung und INSERT in einer Transaktion ausführen.

---

## 6. Quasi-gleichzeitige Szenarien testen

Sequentielle Tests können echte Nebenläufigkeit nicht reproduzieren, aber sie können das beabsichtigte Ergebnis verifizieren:

```php
public function testLostUpdateSimulation(): void
{
    $slotId = $this->decode($this->createSlot(capacity: 1))['id'];

    $alice = $this->reserve($slotId, 'alice');
    $bob   = $this->reserve($slotId, 'bob');  // kommt „gleichzeitig" an

    self::assertSame(201, $alice->getStatusCode());
    self::assertSame(409, $bob->getStatusCode());  // Slot voll

    $slot = $this->decode($this->req('GET', '/slots/' . $slotId));
    self::assertSame(0, $slot['available']);
}

public function testCancelFreesCapacity(): void
{
    $slotId = $this->decode($this->createSlot(capacity: 1))['id'];
    $this->reserve($slotId, 'alice');

    $this->req('DELETE', '/slots/' . $slotId . '/reservations/alice');

    // Nach Stornierung kann Bob buchen
    self::assertSame(201, $this->reserve($slotId, 'bob')->getStatusCode());
}
```

---

## Hinweise

- Der UNIQUE-Constraint ist die **letzte Schutzinstanz** — er fängt Fehler in der Anwendungslogik auf.
  Nie als primäre Kapazitätskontrolle darauf verlassen, da er nicht zwischen doppelter Reservierung
  und Überkapazität unterscheiden kann.
- **Stornieren und neu reservieren**: Wenn ein Benutzer storniert, die Zeile aus `reservations` löschen. Die Anzahl der Reservierungen
  verringert sich automatisch über die `COUNT(r.id)`-Abfrage. Ein explizites Update zum Freigeben des Slots ist nicht nötig.
- **Idempotente Stornierung**: `DELETE WHERE slot_id = ? AND user_id = ?` betrifft 0 Zeilen, wenn
  die Reservierung nicht existiert — auf 404 mappen, nicht auf 500.
