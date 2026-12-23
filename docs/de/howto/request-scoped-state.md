# How-to: Request-scoped State zwischen Middleware und Handlern weitergeben

Manche Middlewares extrahieren einen Wert aus der eingehenden Anfrage — eine Mandanten-ID, einen dekodierten JWT-Claim, einen Trace-Kontext — und nachgelagerte Route-Handler benötigen diesen Wert. Diese Anleitung zeigt das empfohlene Muster mit `RequestScopedHolder`.

## Das Holder-Muster

`RequestScopedHolder<T>` ist ein kleiner veränderlicher Container. Eine **gemeinsame Instanz** sowohl in die Middleware, die sie schreibt, als auch in den Handler (oder das Repository), der sie liest, injizieren:

```php
use Nene2\Http\RequestScopedHolder;

// Gemeinsame Instanz — einmal am Composition-Root verdrahtet.
/** @var RequestScopedHolder<int> $teamId */
$teamId = new RequestScopedHolder();

// Middleware schreibt sie.
$tenantMiddleware = new TenantMiddleware($teamId, $problemDetails);

// Route-Handler liest sie.
$routeRegistrar = new TaskRouteRegistrar($repository, $teamId, $json);
```

Innerhalb der Middleware:

```php
public function process(ServerRequestInterface $request, RequestHandlerInterface $handler): ResponseInterface
{
    $raw = $request->getHeaderLine('X-Team-Id');
    // ... validieren ...
    $this->teamId->set((int) $raw);   // schreiben
    return $handler->handle($request);
}
```

Innerhalb des Route-Handlers:

```php
$id = $this->teamId->get();  // lesen — wirft LogicException wenn Middleware nicht ausgeführt wurde
```

## Warum nicht PSR-7-Request-Attribute?

PSR-7-Anfragen sind unveränderlich — jeder `withAttribute()`-Aufruf gibt eine neue Request-Instanz zurück. Um ein Attribut von einer Middleware zu einem Handler weiterzugeben, muss das neue Request-Objekt durch die gesamte Aufrufkette weitergereicht werden, was NENE2s Dispatcher bereits tut. Die Verwendung von `withAttribute()` ist in Ordnung, wenn der nachgelagerte Code `$request` direkt erhält.

`RequestScopedHolder` ist das richtige Werkzeug, wenn der nachgelagerte Konsument `$request` **nicht** erhält — zum Beispiel ein Repository, das nur die eigenen Domänentypen kennt und keine PSR-7-Anfrage als Abhängigkeit annehmen kann.

## Mehrere Middlewares stapeln

Eine Liste an `RuntimeApplicationFactory::$authMiddleware` übergeben, um mehrere Middlewares nacheinander auszuführen:

```php
$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    authMiddleware: [
        new TenantMiddleware($teamId, $probs),        // läuft zuerst
        new BearerTokenMiddleware($probs, $verifier), // läuft zweiteilen
    ],
))->create();
```

Beide Middlewares teilen sich dieselbe Pipeline-Position (nach dem Request-Size-Limit, vor dem Rate-Limiting). Das erste Element in der Liste verarbeitet die Anfrage vor dem zweiten.

## Sicherheit: Shared-Nothing-Modell von PHP

In PHP-FPM und CLI beginnt jede Anfrage mit frischem PHP-Zustand. Der während Anfrage A gesetzte `RequestScopedHolder`-Wert ist niemals für Anfrage B sichtbar, weil PHP nach jeder Anfrage den gesamten Userland-Zustand verwirft. Der Holder ist unter diesem Modell sicher verwendbar.

### Async-Runtimes (Swoole, ReactPHP, FrankenPHP-Worker-Modus)

Wenn sich mehrere Anfragen denselben PHP-Prozess teilen, behält ein während Anfrage A geschriebener Holder seinen Wert bis in Anfrage B, sofern er nicht explizit zurückgesetzt wird. `reset()` am Anfang (oder Ende) jedes Request-Zyklus aufrufen:

```php
// Beispiel Swoole-Request-Handler
$server->on('request', function ($request, $response) use ($app, $teamId) {
    $teamId->reset();            // Wert der vorherigen Anfrage löschen
    $psrRequest = /* konvertieren */;
    $psrResponse = $app->handle($psrRequest);
    // $psrResponse ausgeben ...
});
```

NENE2 zielt derzeit auf PHP-FPM / CLI und liefert keine eingebaute Async-Unterstützung. Bei Verwendung einer Async-Runtime ist man selbst für das Zurücksetzen gemeinsamer Holder zwischen Anfragen verantwortlich.
