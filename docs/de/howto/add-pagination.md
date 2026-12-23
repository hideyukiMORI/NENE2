# Paginierung hinzufügen

Diese Anleitung zeigt, wie Sie einem Collection-Endpunkt mit dem `PaginationQueryParser`-Helper aus `Nene2\Http` eine Paginierung per `?limit=` / `?offset=` hinzufügen.

## Voraussetzungen

- Ein funktionierender Collection-Handler (z. B. `ListNotesHandler`).
- Der Handler gibt einen JSON-Envelope mit `items`, `limit` und `offset` zurück.

## Schritt 1 — `PaginationQueryParser::parse()` aufrufen

Ersetzen Sie die manuelle Query-Parameter-Extraktion durch den Parser. Er validiert die Werte und wirft `ValidationException` (→ 422), wenn sie außerhalb des zulässigen Bereichs liegen.

```php
use Nene2\Http\PaginationQueryParser;

public function handle(ServerRequestInterface $request): ResponseInterface
{
    $pagination = PaginationQueryParser::parse($request); // Standard: limit=20, max=100

    $output = $this->useCase->execute(
        new ListWidgetsInput($pagination->limit, $pagination->offset),
    );

    return $this->response->create([
        'items'  => /* $output->items mappen */,
        'limit'  => $output->limit,
        'offset' => $output->offset,
    ]);
}
```

`PaginationQuery` ist ein Readonly-DTO mit zwei Eigenschaften: `limit: int` und `offset: int`.

## Schritt 2 — Limits anpassen (optional)

Übergeben Sie `$defaultLimit` und `$maxLimit`, um die Standardwerte (20 und 100) zu überschreiben:

```php
$pagination = PaginationQueryParser::parse($request, defaultLimit: 10, maxLimit: 50);
```

| Parameter | Standard | Bedeutung |
|---|---|---|
| `$defaultLimit` | `20` | Wird verwendet, wenn `?limit=` fehlt |
| `$maxLimit` | `100` | Maximal erlaubter Wert; bei Überschreitung wird 422 zurückgegeben |

## Schritt 3 — Den 422-Fehler behandeln

`PaginationQueryParser::parse()` wirft `ValidationException`, wenn:

- `limit < 1` oder `limit > $maxLimit`
- `offset < 0`

`ErrorHandlerMiddleware` mappt `ValidationException` automatisch auf `422 validation-failed`.
Im Handler ist keine zusätzliche Fehlerbehandlung erforderlich.

**Beispiel für eine 422-Antwort:**

```json
{
  "type": "https://nene2.dev/problems/validation-failed",
  "title": "Validation Failed",
  "status": 422,
  "detail": "The request body contains invalid values.",
  "errors": [
    { "field": "limit", "message": "limit must be between 1 and 100.", "code": "out_of_range" }
  ]
}
```

## Funktionsweise

`PaginationQueryParser::parse()` liest `getQueryParams()` aus der PSR-7-Anfrage, castet Werte zu `int`, validiert sie und gibt ein `PaginationQuery`-DTO zurück. Nicht numerische Werte werden dabei zu `0` (so verhält sich der `(int)`-Cast in PHP); ein nicht numerisches `limit` wird dann durch die Prüfung `limit < 1` abgefangen.

## Schritt 4 — `PaginationResponse` zur Standardisierung des Envelopes verwenden

`PaginationResponse` ist ein Readonly-DTO, das den Standard-Envelope für Listenantworten aufbaut. Verwenden Sie es, statt das Array manuell zusammenzusetzen:

```php
use Nene2\Http\PaginationResponse;

return $this->response->create(
    (new PaginationResponse(
        items:  array_map(fn ($item) => ['id' => $item->id, 'name' => $item->name], $output->items),
        limit:  $output->limit,
        offset: $output->offset,
    ))->toArray(),
);
```

`toArray()` gibt `['items' => ..., 'limit' => ..., 'offset' => ...]` zurück.

## Schritt 5 — Gesamtanzahl einschließen (optional)

Übergeben Sie `total` an `PaginationResponse`, wenn das Repository eine Zählabfrage unterstützt. Clients ermitteln damit ohne zusätzliche Anfrage die letzte Seite:

```php
// Im Repository:
public function countAll(): int
{
    $rows = $this->query->select('SELECT COUNT(*) AS n FROM widgets', []);
    return (int) ($rows[0]['n'] ?? 0);
}

// Im Handler:
$total = $this->repository->countAll();

return $this->response->create(
    (new PaginationResponse(
        items:  /* ... */,
        limit:  $output->limit,
        offset: $output->offset,
        total:  $total,
    ))->toArray(),
);
```

Die resultierende Antwort:

```json
{
    "items":  [ /* ... */ ],
    "limit":  20,
    "offset": 0,
    "total":  42
}
```

Wenn `total` `null` ist (der Standardwert), wird der Schlüssel in der Antwort weggelassen.

> **Abwägung**: `COUNT(*)` kostet eine zusätzliche Abfrage pro Anfrage. Lassen Sie `total` weg,
> wenn die Collection groß und der Overhead nicht akzeptabel ist, und weisen Sie die Clients an, die letzte Seite über `items.length < limit` zu erkennen.

## Schritt 6 — Weitere Query-Parameter mit `QueryStringParser` parsen

Verwenden Sie `QueryStringParser` für zusätzliche Filterparameter über `limit`/`offset` hinaus.

```php
use Nene2\Http\QueryStringParser;

$search = QueryStringParser::string($request, 'search');   // ?string
$page   = QueryStringParser::int($request, 'page');        // ?int
$active = QueryStringParser::bool($request, 'is_active');  // ?bool

// Kommagetrennte Mehrfachwerte: ?tags=php,lang → ['php', 'lang']
$tags = QueryStringParser::commaSeparated($request, 'tags'); // list<string>|null

// PHP-Stil wiederholter Schlüssel: ?tags[]=php&tags[]=api → ['php', 'api']
$tags = QueryStringParser::array($request, 'tags'); // list<string>|null
```

`commaSeparated()` trennt an Kommas, entfernt umgebende Leerzeichen sowie leere Werte und gibt `null` zurück,
wenn der Parameter fehlt oder nach dem Filtern eine leere Liste ergibt.

`array()` verarbeitet wiederholte Schlüssel im PHP-Stil (`?key[]=v1&key[]=v2`). PSR-7-Implementierungen
parsen diese in `getQueryParams()` zu `['key' => ['v1', 'v2']]`. Die Methode gibt `null` zurück, wenn der
Schlüssel fehlt oder der Wert kein Array ist.

## Verwandte Themen

- `src/Example/Note/ListNotesHandler.php` — Referenzimplementierung mit `PaginationResponse`
- `src/Example/Tag/ListTagsHandler.php` — zweites Beispiel
- `Nene2\Http\PaginationQuery` — Readonly-DTO für geparste Parameter
- `Nene2\Http\PaginationQueryParser` — die Parser-Klasse
- `Nene2\Http\PaginationResponse` — das Listen-Envelope-DTO
- `Nene2\Http\QueryStringParser` — typisierte Helfer für weitere Query-Parameter
