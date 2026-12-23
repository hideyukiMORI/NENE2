# Richtlinie zur Authentifizierungsgrenze

NENE2 behandelt Authentifizierung als explizite Anwendungsgrenze, nicht als versteckte Framework-Magie.

Diese Richtlinie definiert die anfängliche Ausrichtung für API-Schlüssel und Tokens, die von Maschinen-Clients, MCP-Tools und künftiger Authentifizierungs-Middleware verwendet werden.

## Grundsatz

Authentifizierung und Autorisierung sind explizite Middleware-Grenzen.

Die Standardrichtung ist:

- API-Schlüssel sind für Maschinen-Clients und MCP-Tools vorgesehen.
- Bearer-Tokens sind für die Authentifizierung von Benutzern oder Services vorgesehen, wenn eine Anwendung sie einsetzt.
- Session-Authentifizierung gehört zu Anwendungen, die serverseitige Browser-Sessions benötigen.
- OpenAPI-Sicherheitsschemata sollten nur hinzugefügt werden, wenn entsprechendes Middleware-Verhalten existiert.
- Secrets dürfen niemals committet, geloggt oder über MCP-Metadaten offengelegt werden.

Der erste implementierte Middleware-Pfad ist eine API-Schlüssel-Prüfung für Endpunkte von Maschinen-Clients anhand dieses Headers:

```text
X-NENE2-API-Key
```

Der Schlüsselwert wird von `NENE2_MACHINE_API_KEY` geladen, sofern er konfiguriert ist. Lassen Sie die Variable für die rein öffentliche lokale Entwicklung ungesetzt und setzen Sie sie außerhalb des Repositorys, wenn Sie geschützte Routen testen.

Der lokale Smoke-Ablauf für den ersten geschützten Pfad ist in `docs/development/machine-client-smoke.md` dokumentiert.

## API-Schlüssel

API-Schlüssel sind langlebige Zugangsdaten für nicht menschliche Clients.

Verwenden Sie API-Schlüssel für:

- lokale MCP-Tools, die lokale HTTP-APIs aufrufen
- Service-zu-Service-Inspektions-Tools
- Maschinen-Clients, die stabilen, auf Scopes beschränkten Zugriff benötigen

API-Schlüssel sollten Folgendes haben:

- einen Eigentümer
- eine Umgebung
- eine Scope-Liste
- einen Erstellungszeitpunkt
- einen Zeitpunkt der letzten Nutzung, sofern ein Speicher dafür vorhanden ist
- ein Verfahren zur Rotation oder zum Widerruf

Fügen Sie keine rohen API-Schlüssel in OpenAPI-Beispiele, MCP-Tool-Kataloge, Logs, Screenshots oder committete Konfiguration ein.

## Bearer-Tokens

Bearer-Tokens sind Zugangsdaten, die mit der Anfrage im `Authorization`-Header gesendet werden.

Verwenden Sie Bearer-Tokens für:

- kurzlebige Benutzerauthentifizierung
- Service-Authentifizierung mit expliziten Scopes
- zukünftige OAuth- oder First-Party-Token-Flows

Bearer-Tokens sollten auch bei kurzer Lebensdauer als Secrets behandelt werden.

Das Framework sollte kein Token-Format vorschreiben, bevor ein Authentifizierungs-Adapter existiert. JWT, opake Tokens oder Tokens externer Identity-Provider können später durch Adapter unterstützt werden.

## JWT-Authentifizierung (ADR 0008)

NENE2 stellt `BearerTokenMiddleware` bereit, eine PSR-15-Middleware, die `Authorization: Bearer <token>` liest und die Verifizierung an ein `TokenVerifierInterface` delegiert.

Das Framework liefert **keinen produktionstauglichen JWT-Verifier** mit (`LocalBearerTokenVerifier` ist nur für lokale Entwicklung und Tests gedacht). Anwendungen binden die Bibliothek ihrer Wahl über das Interface ein. Als Ausgangspunkt wird `firebase/php-jwt` empfohlen:

```bash
composer require firebase/php-jwt
```

### Beispiel für die Einbindung

```php
use Firebase\JWT\JWT;
use Firebase\JWT\Key;
use Nene2\Auth\BearerTokenMiddleware;
use Nene2\Auth\TokenVerificationException;
use Nene2\Auth\TokenVerifierInterface;

$verifier = new class ($secret) implements TokenVerifierInterface {
    public function __construct(private readonly string $secret) {}

    public function verify(string $token): array
    {
        try {
            $decoded = JWT::decode($token, new Key($this->secret, 'HS256'));
            return (array) $decoded;
        } catch (\Exception $e) {
            throw new TokenVerificationException($e->getMessage(), previous: $e);
        }
    }
};

// Pipeline-Position 6 — nach CORS, vor dem Routing
$pipeline->pipe(new BearerTokenMiddleware($problemDetails, $verifier));
```

### Bei Erfolg gesetzte Request-Attribute

| Attribut | Wert |
|-----------|-------|
| `nene2.auth.credential_type` | `"bearer"` |
| `nene2.auth.claims` | `array<string, mixed>` — dekodierter JWT-Payload |

### Fehlerantworten

Fehlende oder ungültige Tokens führen zu HTTP 401 mit `application/problem+json` und einem `WWW-Authenticate: Bearer`-Challenge-Header (RFC 6750).

Den vollständigen Entscheidungsnachweis finden Sie in `docs/adr/0008-jwt-authentication.md`.

## Scopes

Scopes beschreiben erlaubte Fähigkeiten.

Die anfänglichen Scope-Namen sollten überschaubar und lesbar bleiben:

- `read:system`
- `read:health`
- `read:docs`
- `write:*` erst nachdem Schreib-Tools entworfen wurden
- `admin:*` erst nachdem die Admin-Richtlinie dokumentiert ist

MCP-Tools sollten die mindestens erforderlichen Scopes deklarieren, bevor sie in der Produktion eingesetzt werden.

## Lokale Entwicklung

In der lokalen Entwicklung dürfen Platzhalter-Zugangsdaten nur verwendet werden, wenn sie eindeutig nicht geheim und als Beispiele dokumentiert sind.

Lokale Tools dürfen:

- öffentliche lokale HTTP-Endpunkte ohne Zugangsdaten aufrufen, wenn der Endpunkt absichtlich öffentlich ist
- nur für Tests bestimmte API-Schlüssel verwenden, die außerhalb des Repositorys erzeugt wurden
- die Namen der erforderlichen Umgebungsvariablen ohne Werte dokumentieren

Lokale Tools dürfen nicht:

- `.env`-Werte über MCP-Tools lesen
- Zugangsdaten in Befehlsausgaben anzeigen
- auf den privaten Zugangsdatenspeicher des Entwicklers angewiesen sein
- Authentifizierung auf eine Art umgehen, die mit Produktionsverhalten verwechselt werden könnte

## Produktionserwartungen

Die Authentifizierung für die Produktion muss vor der Implementierung explizit entworfen werden.

Dokumentieren Sie vor dem Aktivieren von Zugangsdaten für die Produktion:

- Zugangsdatentyp
- Eigentümer und Rotationsprozess
- erlaubte Umgebungen
- erforderliche Scopes
- Speicher-Backend
- Audit-Felder
- Fehlerverhalten bei fehlenden, ungültigen, abgelaufenen oder unzureichenden Zugangsdaten

Fehler bei der Validierung von Zugangsdaten sollten Problem-Details-Antworten verwenden und dürfen nicht preisgeben, ob ein Secret-Wert existiert.

## Logging und Observability

Logs dürfen enthalten:

- Request-ID
- Zugangsdatentyp
- ID des Zugangsdaten-Eigentümers, sofern unbedenklich
- Scope-Namen
- Authentifizierungsergebnis
- Kategorie der Fehlerursache

Logs dürfen nicht enthalten:

- rohe API-Schlüssel
- Bearer-Tokens
- Cookies
- Authorization-Header
- Zugangsdaten-Hashes, wenn sie Angriffe erleichtern könnten

## OpenAPI und MCP

OpenAPI-Sicherheitsschemata sollten der implementierten Middleware entsprechen.

Sobald sie hinzugefügt sind, sollte OpenAPI Folgendes beschreiben:

- Ort der Zugangsdaten
- erforderliche Scopes
- `401`- und `403`-Problem-Details-Antworten
- Beispiele ohne echte Secrets

MCP-Metadaten sollten erforderliche Scopes referenzieren, keine rohen Zugangsdaten.

Schreib-, Admin- und destruktive MCP-Tools dürfen erst implementiert werden, wenn Authentifizierung, Autorisierung, Audit, Request-ID-Weitergabe und Bestätigungsverhalten vorhanden sind.
