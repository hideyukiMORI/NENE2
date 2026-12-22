# HTML-Ansichten hinzufügen

Diese Anleitung zeigt, wie Sie mit `NativePhpViewRenderer` und `HtmlResponseFactory` serverseitig gerenderte HTML-Antworten zu einer NENE2-Anwendung hinzufügen.

**Voraussetzung**: Sie haben eine funktionierende NENE2-Anwendung mit mindestens einer Route. Falls nicht, beginnen Sie mit [Eine Route hinzufügen](./add-custom-route.md).

---

## Übersicht

NENE2 liefert eine minimale, abhängigkeitsfreie HTML-Rendering-Schicht:

| Klasse | Rolle |
|---|---|
| `NativePhpViewRenderer` | Rendert `.php`-Templates in einem isolierten Scope |
| `HtmlEscaper` | Maskiert Werte für sichere HTML-Ausgabe (`htmlspecialchars` / UTF-8 / einfache und doppelte Anführungszeichen) |
| `HtmlResponseFactory` | Verpackt gerendertes HTML in eine PSR-7-Antwort mit `text/html; charset=utf-8` |
| `TemplateNotFoundException` | Wird geworfen, wenn eine Template-Datei fehlt oder der Pfad ungültig ist |

HTML-Antworten koexistieren mit JSON-Endpunkten — fügen Sie sie zur gleichen Anwendung hinzu, ohne bestehende Routen zu entfernen.

---

## 1. Templates erstellen

NENE2 erwartet native PHP-Template-Dateien in einem einzigen Stammverzeichnis. Der übliche Ort ist `templates/` im Projektstamm.

```
my-app/
├── templates/
│   ├── layout.php       (optionales gemeinsames Layout)
│   ├── home.php
│   └── notes/
│       ├── index.php
│       └── show.php
```

Jedes Template erhält:

- `$e` — den Escaping-Helper (`HtmlEscaper::escape()`). Verwenden Sie ihn immer für vom Benutzer gelieferte Daten.
- Alle Schlüssel des an `render()` übergebenen `$data`-Arrays als einzelne Variablen.

**`templates/home.php`**

```php
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title><?= $e($title) ?></title></head>
<body>
  <h1><?= $e($title) ?></h1>
  <p><?= $e($description) ?></p>
</body>
</html>
```

**`templates/notes/index.php`**

```php
<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Notes</title></head>
<body>
  <h1>Notes</h1>
  <ul>
    <?php foreach ($notes as $note): ?>
      <li><a href="/notes/<?= $e($note['id']) ?>"><?= $e($note['title']) ?></a></li>
    <?php endforeach; ?>
  </ul>
</body>
</html>
```

> **Sicherheit**: Maskieren Sie mit `$e(...)` immer alle Werte, die aus Benutzereingaben, einer Datenbank oder einem externen System stammen. Das Weglassen führt zu XSS-Schwachstellen.

---

## 2. Renderer im ServiceProvider verdrahten

Registrieren Sie `NativePhpViewRenderer` und `HtmlResponseFactory` in der `ServiceProviderInterface`-Implementierung Ihrer Anwendung:

```php
use Nene2\DependencyInjection\ContainerBuilder;
use Nene2\DependencyInjection\ServiceProviderInterface;
use Nene2\View\HtmlResponseFactory;
use Nene2\View\NativePhpViewRenderer;
use Nyholm\Psr7\Factory\Psr17Factory;
use Psr\Container\ContainerInterface;
use Psr\Http\Message\ResponseFactoryInterface;
use Psr\Http\Message\StreamFactoryInterface;

final readonly class AppServiceProvider implements ServiceProviderInterface
{
    public function register(ContainerBuilder $builder): void
    {
        $builder
            ->set(
                NativePhpViewRenderer::class,
                static function (ContainerInterface $container): NativePhpViewRenderer {
                    // Template-Stammverzeichnis relativ zum Projektstamm auflösen.
                    return new NativePhpViewRenderer(dirname(__DIR__) . '/templates');
                },
            )
            ->set(
                HtmlResponseFactory::class,
                static function (ContainerInterface $container): HtmlResponseFactory {
                    $responseFactory = $container->get(ResponseFactoryInterface::class);
                    $streamFactory   = $container->get(StreamFactoryInterface::class);
                    $renderer        = $container->get(NativePhpViewRenderer::class);

                    return new HtmlResponseFactory($responseFactory, $streamFactory, $renderer);
                },
            );
    }
}
```

---

## 3. HtmlResponseFactory im Handler verwenden

Injizieren Sie `HtmlResponseFactory` in Ihren Handler und rufen Sie `create()` auf:

```php
use Nene2\View\HtmlResponseFactory;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;

final readonly class HomeHandler
{
    public function __construct(private HtmlResponseFactory $html) {}

    public function __invoke(ServerRequestInterface $request): ResponseInterface
    {
        return $this->html->create('home.php', [
            'title'       => 'Welcome',
            'description' => 'A NENE2-powered application.',
        ]);
    }
}
```

Signatur von `create()`:

```php
public function create(
    string $template,           // Pfad relativ zu templateRoot
    array  $data    = [],       // Variablen, die dem Template bereitstehen
    int    $status  = 200,      // HTTP-Statuscode
    array  $headers = [],       // zusätzliche Antwort-Header
): ResponseInterface
```

---

## 4. Route registrieren

```php
// Im Routen-Registrar-Callable, das an RuntimeApplicationFactory übergeben wird:
$router->get('/home', new HomeHandler($container->get(HtmlResponseFactory::class)));
$router->get('/notes', new NoteListHandler($container->get(HtmlResponseFactory::class)));
```

---

## 5. TemplateNotFoundException behandeln

`NativePhpViewRenderer::render()` wirft `TemplateNotFoundException`, wenn:

- die Template-Datei nicht existiert,
- der Template-Pfad leer ist,
- der Template-Pfad `..` enthält (Verzeichnis-Traversal wird blockiert).

Registrieren Sie einen Domain-Exception-Handler, der eine sinnvolle HTTP-Antwort zurückgibt:

```php
use Nene2\Error\DomainExceptionHandlerInterface;
use Nene2\Error\ProblemDetailsResponseFactory;
use Nene2\View\TemplateNotFoundException;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;

final readonly class TemplateNotFoundExceptionHandler implements DomainExceptionHandlerInterface
{
    public function __construct(private ProblemDetailsResponseFactory $problemDetails) {}

    public function supports(\Throwable $exception): bool
    {
        return $exception instanceof TemplateNotFoundException;
    }

    public function handle(\Throwable $exception, ServerRequestInterface $request): ResponseInterface
    {
        return $this->problemDetails->create($request, 'not-found', 'Not Found', 404);
    }
}
```

Übergeben Sie ihn an `RuntimeApplicationFactory`:

```php
$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    domainExceptionHandlers: [new TemplateNotFoundExceptionHandler($problemDetails)],
    routeRegistrars: [$registerRoutes],
))->create();
```

---

## 6. HTML- und JSON-Endpunkte mischen

JSON- und HTML-Endpunkte koexistieren im gleichen `Router`. Eine spezielle Konfiguration ist nicht nötig:

```php
$registerRoutes = static function (Router $router) use ($container): void {
    // JSON API
    $router->get('/api/notes',     $container->get(NoteListJsonHandler::class));
    $router->post('/api/notes',    $container->get(NoteCreateHandler::class));

    // HTML-Ansichten
    $router->get('/home',          $container->get(HomeHandler::class));
    $router->get('/notes',         $container->get(NoteListHtmlHandler::class));
    $router->get('/notes/{id}',    $container->get(NoteShowHtmlHandler::class));
};
```

---

## 7. HTML-Handler testen

Testen Sie die vollständige Antwort, ohne den Renderer zu mocken — stellen Sie einfach ein echtes Template-Verzeichnis bereit:

```php
use Nene2\View\HtmlResponseFactory;
use Nene2\View\NativePhpViewRenderer;
use Nyholm\Psr7\Factory\Psr17Factory;
use Nyholm\Psr7\ServerRequest;

public function testHomeReturnsHtml(): void
{
    $templateRoot = sys_get_temp_dir() . '/test-templates-' . bin2hex(random_bytes(4));
    mkdir($templateRoot);
    file_put_contents($templateRoot . '/home.php', '<h1><?= $e($title) ?></h1>');

    $psr17   = new Psr17Factory();
    $factory = new HtmlResponseFactory($psr17, $psr17, new NativePhpViewRenderer($templateRoot));
    $handler = new HomeHandler($factory);

    $response = $handler(new ServerRequest('GET', '/'));

    self::assertSame(200, $response->getStatusCode());
    self::assertStringContainsString('text/html', $response->getHeaderLine('Content-Type'));
    self::assertStringContainsString('<h1>Welcome</h1>', (string) $response->getBody());

    unlink($templateRoot . '/home.php');
    rmdir($templateRoot);
}
```

---

## Design-Hinweise

- Templates laufen in einem Closure-Scope — sie haben keinen Zugriff auf `$this` oder Klasseninterna.
  Variablen werden über `extract()` mit `EXTR_SKIP` injiziert (vorhandene Variablen werden nicht
  überschrieben).
- `HtmlEscaper` verwendet `ENT_QUOTES | ENT_SUBSTITUTE | ENT_HTML5` — sowohl `"` als auch `'` werden
  maskiert, und ungültige UTF-8-Sequenzen werden stillschweigend ersetzt statt verworfen.
- Verzeichnis-Traversal (`../`) wird bereits bei der Pfadauflösung blockiert; vor der Prüfung findet
  kein Dateisystemzugriff statt.

Die Stabilitätsgarantie für `Nene2\View\*` finden Sie in [ADR 0009](../../adr/0009-v1.0-public-api-scope.md).

---

## Nächste Schritte

- [Eine Route hinzufügen](./add-custom-route.md) — Handler im Router verdrahten
- [Rate-Limiting hinzufügen](./add-rate-limiting.md) — HTML-Endpunkte vor Missbrauch schützen
- [JWT-Authentifizierung hinzufügen](./add-jwt-authentication.md) — HTML-Seiten auf authentifizierte Benutzer beschränken
