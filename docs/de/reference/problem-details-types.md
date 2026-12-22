# Problem-Details-Typen

NENE2 gibt für alle Fehlerantworten `application/problem+json` zurück, gemäß [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457).
Jede Fehlerantwort enthält die Felder `type` (eine URI), `title`, `status` und `instance` sowie in der Regel ein Feld `detail`.

## Typkatalog

| `type` | HTTP-Status | `title` | Erzeugt von |
|---|---|---|---|
| `…/not-found` | 404 | Not Found | Route nicht gefunden; Note oder Tag mit der angegebenen ID nicht vorhanden |
| `…/method-not-allowed` | 405 | Method Not Allowed | Falsche HTTP-Methode für eine bekannte Route; der `Allow`-Header listet die gültigen Methoden auf |
| `…/invalid-json` | 400 | Invalid JSON | Leerer Anfragekörper, ungültiges JSON oder kein JSON-Objekt |
| `…/validation-failed` | 422 | Validation Failed | Ungültiger Anfragekörper oder fehlende Pflichtfelder |
| `…/unauthorized` | 401 | Unauthorized | Bearer-Token oder API-Schlüssel an einem geschützten Endpunkt fehlt oder ist ungültig |
| `…/too-many-requests` | 429 | Too Many Requests | Rate-Limit überschritten (`ThrottleMiddleware`); `Retry-After`-Header enthalten |
| `…/payload-too-large` | 413 | Payload Too Large | Anfragekörper überschreitet das konfigurierte Limit |
| `…/internal-server-error` | 500 | Internal Server Error | Unbehandelte Ausnahme; Details werden dem Client nicht offengelegt |

Basis-URI-Präfix: `https://nene2.dev/problems/`

## Beispielantworten

**404 Not Found:**

```json
{
  "type": "https://nene2.dev/problems/not-found",
  "title": "Not Found",
  "status": 404,
  "detail": "The requested resource was not found.",
  "instance": "/examples/notes/99"
}
```

**422 Validation Failed:**

```json
{
  "type": "https://nene2.dev/problems/validation-failed",
  "title": "Validation Failed",
  "status": 422,
  "detail": "The request contains invalid values.",
  "instance": "/examples/notes",
  "errors": [
    { "field": "title", "message": "Title must not be empty.", "code": "required" }
  ]
}
```

**400 Invalid JSON:**

```json
{
  "type": "https://nene2.dev/problems/invalid-json",
  "title": "Invalid JSON",
  "status": 400,
  "detail": "Request body must be a JSON object, got array.",
  "instance": "/examples/notes"
}
```

**405 Method Not Allowed:**

```json
{
  "type": "https://nene2.dev/problems/method-not-allowed",
  "title": "Method Not Allowed",
  "status": 405,
  "detail": "The requested resource does not support this HTTP method.",
  "instance": "/examples/notes"
}
```

**429 Too Many Requests:**

```json
{
  "type": "https://nene2.dev/problems/too-many-requests",
  "title": "Too Many Requests",
  "status": 429,
  "detail": "Rate limit exceeded. Try again in 42 seconds.",
  "instance": "/examples/notes"
}
```

## Benutzerdefinierten Typ hinzufügen

1. Erstellen Sie eine Domänen-Exception-Klasse (z. B. `ProductNotFoundException`).
2. Implementieren Sie `DomainExceptionHandlerInterface` und rufen Sie `ProblemDetailsResponseFactory::create()` mit Ihrem Typ-Slug auf.
3. Registrieren Sie den Handler über das Argument `domainExceptionHandlers` von `RuntimeApplicationFactory`.

Konkrete Beispiele finden Sie in `NoteNotFoundExceptionHandler` und `TagNotFoundExceptionHandler`.
