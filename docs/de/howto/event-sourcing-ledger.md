# How-to: Event-Sourcing-Hauptbuch

> **FT-Referenz**: FT310 (`NENE2-FT/eventsourcelog`) — Event-Sourcing-Kontobuch: unveränderliches Event-Log (Append-Only), `replayBalance()` gibt alle Events wieder, um den aktuellen Kontostand zu berechnen, Einzahlungs-/Abhebungs-Events werden niemals gelöscht, strenge Betragsvalidierung mit `is_int()`, max. Betrag 1.000.000.000, separate Konten teilen keinen Saldo, 17 Tests / 24 Assertions PASS.

Diese Anleitung zeigt, wie ein Kontobuch mit Event Sourcing implementiert wird: Der aktuelle Kontostand wird nicht direkt gespeichert — er wird durch Wiedergabe aller vergangenen Events abgeleitet.

## Schema

```sql
CREATE TABLE accounts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    owner      TEXT    NOT NULL,
    created_at TEXT    NOT NULL
);

CREATE TABLE events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    aggregate_id INTEGER NOT NULL,
    event_type   TEXT    NOT NULL,
    payload      TEXT    NOT NULL,  -- JSON: { "amount": 100 }
    occurred_at  TEXT    NOT NULL,
    FOREIGN KEY (aggregate_id) REFERENCES accounts(id)
);
```

`events` ist Append-Only. Es gibt kein `UPDATE` oder `DELETE` für Events. Jede Einzahlung oder Abhebung hängt eine neue Zeile an.

## Endpunkte

| Methode | Pfad | Beschreibung |
|--------|------|-------------|
| `POST` | `/accounts` | Konto erstellen |
| `GET` | `/accounts/{id}/balance` | Aktuellen Kontostand abrufen (durch Wiedergabe berechnet) |
| `POST` | `/accounts/{id}/deposit` | Einzahlungs-Event anhängen |
| `POST` | `/accounts/{id}/withdraw` | Abhebungs-Event anhängen |
| `GET` | `/accounts/{id}/events` | Alle Events auflisten |

## Kontostand — Aus Events wiedergeben

```php
public function replayBalance(int $aggregateId): int
{
    $events  = $this->findEventsByAggregateId($aggregateId);
    $balance = 0;

    foreach ($events as $event) {
        $amount = isset($event->payload['amount']) ? (int) $event->payload['amount'] : 0;

        if ($event->eventType === DomainEvent::TYPE_DEPOSITED) {
            $balance += $amount;
        } elseif ($event->eventType === DomainEvent::TYPE_WITHDRAWN) {
            $balance -= $amount;
        }
    }

    return $balance;
}
```

Der Kontostand wird nirgends gespeichert — er wird durch Wiedergabe aller Events frisch berechnet. Neue Konten starten bei 0 (keine Events). Das Event-Log ist die Quelle der Wahrheit.

## Betragsvalidierung — `is_int()` ist zwingend erforderlich

```php
$amount = isset($body['amount']) && is_int($body['amount']) ? $body['amount'] : 0;
if ($amount <= 0 || $amount > 1_000_000_000) {
    return $this->problems->create($request, 'validation-failed',
        'amount must be a positive integer not exceeding 1000000000.', 422, '');
}
// Event anhängen
$this->repo->appendEvent($id, 'AccountDeposited', ['amount' => $amount], date('c'));
```

- `is_int()` lehnt Floats, Strings und `null` ab
- `> 0` lehnt 0 und negative Werte ab
- `<= 1_000_000_000` begrenzt den Betrag einer einzelnen Transaktion

## Abhebung — Kontostandprüfung vor dem Event

```php
$balance = $this->repo->replayBalance($id);
if ($amount > $balance) {
    return $this->problems->create($request, 'validation-failed',
        'insufficient funds.', 422, '');
}
$this->repo->appendEvent($id, 'AccountWithdrawn', ['amount' => $amount], date('c'));
```

Den Kontostand vor dem Annehmen einer Abhebung durch Wiedergabe berechnen. Die Überziehungsprüfung erfolgt auf Anwendungsebene — nicht über DB-Constraints (die Event-Zeile kennt keinen „Kontostand danach“).

## Separate Konten teilen keinen Saldo

Jedes Konto hat seine eigene `aggregate_id`. `replayBalance()` filtert nach `aggregate_id`, daher gilt:
- Einzahlungen auf Konto 1 beeinflussen den Kontostand von Konto 2 nicht
- Event-Listen gelten jeweils nur für ein Konto (keine Vermischung)

---

## Was NICHT zu tun ist

| Anti-Muster | Risiko |
|---|---|
| Spalte `balance` speichern, statt die Events wiederzugeben | Veränderlicher Zustand kann vom Event-Log abweichen; die Events sind die Wahrheit |
| Löschen von Events erlauben | Gelöschte Events verfälschen die Berechnung des Kontostands rückwirkend |
| Float-Werte für `amount` akzeptieren | Gebrochene Beträge im Event-Payload verfälschen die Integer-Wiedergabe |
| Keine Überziehungsprüfung auf Anwendungsebene | Negativer Kontostand möglich, da Events keinen Kontostand-Constraint haben |
| Gemeinsame Event-Tabelle ohne `aggregate_id`-Filter | Alle Konten teilen sich denselben Event-Stream |
| Events aller Konten für einen einzigen Kontostand wiedergeben | Vollständiger Tabellenscan statt einer nach Konto gefilterten Abfrage |
