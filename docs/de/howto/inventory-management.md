# How-to: Inventarverwaltungs-API

Diese Anleitung zeigt, wie mit NENE2 eine Inventar-/Lagerverwaltungs-API mit Bestandsanpassungen und Verlaufsverfolgung aufgebaut wird.
Das Muster wird im **inventorylog**-Field-Trial (FT220, ATK-Cracker-Angriffstest) demonstriert.

## Funktionen

- Artikel mit SKU, Name, Preis und Anfangsmenge erstellen (nur Admin)
- Artikeldetails abrufen (öffentlich)
- Lagerbestand mit vorzeichenbehaftetem Delta anpassen (positiv = Auffüllen, negativ = Verbrauch)
- Unzureichender Lagerbestand → 409 Conflict
- Vollständiges Protokoll aller Bestandsanpassungen

## Schema

```sql
CREATE TABLE IF NOT EXISTS items (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    sku          TEXT    NOT NULL UNIQUE,
    name         TEXT    NOT NULL,
    quantity     INTEGER NOT NULL DEFAULT 0,
    price_cents  INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT    NOT NULL,
    updated_at   TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS stock_logs (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id        INTEGER NOT NULL,
    delta          INTEGER NOT NULL,
    reason         TEXT    NOT NULL DEFAULT '',
    quantity_after INTEGER NOT NULL,
    created_at     TEXT    NOT NULL,
    FOREIGN KEY (item_id) REFERENCES items(id) ON DELETE CASCADE
);
```

## Endpunkte

| Methode | Pfad | Auth | Beschreibung |
|--------|------|------|-------------|
| `POST` | `/items` | Admin | Artikel erstellen |
| `GET` | `/items/{id}` | Öffentlich | Artikel mit aktuellem Lagerbestand abrufen |
| `POST` | `/items/{id}/adjust` | Admin | Lagerbestand anpassen (Delta ± N) |
| `GET` | `/items/{id}/history` | Öffentlich | Anpassungsverlauf abrufen |

## Lagerbestandsanpassungs-Muster

```php
/** @return 'ok'|'not_found'|'insufficient_stock' */
public function adjust(int $id, int $delta, string $reason): string
{
    $item = $this->findById($id);
    if ($item === null) return 'not_found';

    $newQty = (int) $item['quantity'] + $delta;
    if ($newQty < 0) return 'insufficient_stock'; // → 409

    // Update + Protokolleintrag (in Produktion beides in eine Transaktion einschließen)
    $this->pdo->prepare(
        'UPDATE items SET quantity = :qty, updated_at = :now WHERE id = :id'
    )->execute([':qty' => $newQty, ':now' => $now, ':id' => $id]);

    $this->pdo->prepare(
        'INSERT INTO stock_logs (item_id, delta, reason, quantity_after, created_at) VALUES ...'
    )->execute([...]);

    return 'ok';
}
```

## Delta-Validierung

```php
$delta = $body['delta'] ?? null;
if (!is_int($delta) || $delta === 0 || abs($delta) > self::MAX_QUANTITY) {
    return $this->problem(422, 'validation-failed', 'delta must be a non-zero integer with |delta| ≤ 1000000.');
}
```

## Ergebnisse der Cracker-Angriffstests (FT220)

- **ATK-01**: SQL-Injection in SKU → blockiert durch `/\A[A-Z0-9\-]{1,32}\z/`-Muster (422)
- **ATK-01**: SQL-Injection in Pfad-ID → blockiert durch `ctype_digit()` (404)
- **ATK-02**: Integer-Überlauf in `price_cents` → Float durch `is_int()` abgelehnt (422)
- **ATK-03**: Überlange Pfad-ID → `strlen > 18`-Schutz (404)
- **ATK-04**: Grenzfall: Bestand wird auf 0 reduziert → erlaubt (Menge = 0 ist gültig)
- **ATK-05**: Zu große `quantity` (> 1.000.000) → abgelehnt (422)
- **ATK-06**: Falscher/leerer Admin-Schlüssel → 403 (fail-closed)
- **ATK-09**: Versuch, mehr als den Bestand zu entnehmen → `insufficient_stock` → 409, Lagerbestand unverändert
- **ATK-10**: Float `delta` → durch `is_int()` abgelehnt (422)
- **ATK-11**: Anfrage ohne Body → 400 (JSON-Body erforderlich)
- **ATK-12**: Fehlerantworten enthalten keine SQLSTATE/Stack-Traces/internen Pfade

## Sicherheitsmuster

- **Admin fail-closed**: `if ($this->adminKey === '') return false;` vor `hash_equals()`
- **Strenge `is_int()`-Prüfungen**: price_cents, quantity, delta — lehnt Floats aus JSON ab
- **`ctype_digit()`**: ReDoS-sichere Integer-Validierung für Pfad-IDs
- **SKU-Muster**: `/\A[A-Z0-9\-]{1,32}\z/` blockiert SQL-Injection-Versuche
- **Sequenzielle Schreibvorgänge**: Update, dann Einfügen des Protokolleintrags, über eine einzige Verbindung (beides in eine Transaktion einschließen, um es atomar zu machen)
