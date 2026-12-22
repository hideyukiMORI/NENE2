# Problem Details-Typen

NENE2 gibt für alle Fehlerantworten `application/problem+json` zurück, gemäß [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457).
Jede Fehlerantwort enthält eine `type`-URI sowie die Felder `title`, `status`, `detail` und `instance`.

## Typkatalog

| `type` | HTTP-Status | `title` | Erzeugt von |
|---|---|---|---|
| `…/not-found` | 404 | Not Found | Route nicht gefunden; Note oder Tag mit der angegebenen ID nicht vorhanden |
| `…/method-not-allowed` | 405 | Method Not Allowed | Falsche HTTP-Methode für eine bekannte Route; der `Allow`-Header listet die gültigen Methoden auf |
| `…/invalid-json` | 400 | Invalid JSON | Leerer Anfragekörper, ungültiges JSON oder kein JSON-Objekt |
| `…/validation-failed` | 422 | Validation Failed | Ungültiger Anfragekörper oder fehlende Pflichtfelder |
| `…/unauthorized` | 401 | Unauthorized | Bearer-Token an einem geschützten Endpunkt fehlt oder ist ungültig |
| `…/too-many-requests` | 429 | Too Many Requests | Rate-Limit überschritten (`ThrottleMiddleware`); `Retry-After`-Header enthalten |
| `…/payload-too-large` | 413 | Payload Too Large | Anfragekörper überschreitet das konfigurierte Limit |
| `…/internal-server-error` | 500 | Internal Server Error | Unbehandelte Ausnahme; Details werden dem Client nicht offengelegt |

Basis-URI-Präfix: `https://nene2.dev/problems/`

## Benutzerdefinierten Typ hinzufügen

1. Erstellen Sie eine Domänen-Exception-Klasse (z. B. `ProductNotFoundException`).
2. Implementieren Sie `DomainExceptionHandlerInterface` und rufen Sie `ProblemDetailsResponseFactory::create()` mit Ihrem Typ-Slug auf.
3. Registrieren Sie den Handler in `RuntimeServiceProvider`.

Konkrete Beispiele finden Sie in `NoteNotFoundExceptionHandler` und `TagNotFoundExceptionHandler`.
