# Eine zweite Domänenentität hinzufügen

Diese Anleitung zeigt, wie eine zweite Domänenentität neben den eingebauten Beispielen `Note` und `Tag` nach dem Multi-Entitäts-Muster von NENE2 hinzugefügt wird.

**Voraussetzung**: Sie haben [Datenbankendpunkt hinzufügen](./add-database-endpoint.md) abgeschlossen und verstehen das Drei-Schichten-Muster Use-Case → Repository → Handler.

---

## Übersicht

Das Hinzufügen einer zweiten Entität folgt derselben Struktur wie bei der ersten. Entscheidend ist, wie die neue Entität in die Anwendung eingebunden wird:

```
src/Example/YourEntity/
  YourEntity.php               ← readonly Domain-Objekt
  YourEntityRepositoryInterface.php
  PdoYourEntityRepository.php
  GetYourEntityByIdUseCase.php (+ interface)
  GetYourEntityByIdHandler.php
  YourEntityRouteRegistrar.php ← registriert Routen via __invoke(Router)
  YourEntityServiceProvider.php ← verdrahtet DI + Routen-Registrar
```

`RuntimeServiceProvider` erhält den neuen Routen-Registrar und den Exception-Handler — **Änderungen an `RuntimeApplicationFactory` sind nicht nötig**.

---

## Schritt für Schritt: eine `Product`-Ressource

Wir erstellen vollständiges CRUD für `/examples/products` — nach demselben Muster wie bei `Note` und `Tag`.

### 1 — Domänenentität

```php
// src/Example/Product/Product.php
<?php
declare(strict_types=1);
namespace MyApp\Example\Product;

final readonly class Product
{
    public function __construct(
        public readonly int $id,
        public readonly string $name,
        public readonly int $price,
    ) {}
}
```

### 2 — Repository-Interface und PDO-Adapter

```php
// src/Example/Product/ProductRepositoryInterface.php
interface ProductRepositoryInterface
{
    public function findById(int $id): Product;
    /** @return list<Product> */
    public function findAll(int $limit, int $offset): array;
}
```

```php
// src/Example/Product/PdoProductRepository.php
final readonly class PdoProductRepository implements ProductRepositoryInterface
{
    public function __construct(private DatabaseQueryExecutorInterface $query) {}

    public function findById(int $id): Product
    {
        $rows = $this->query->select('SELECT id, name, price FROM products WHERE id = ?', [$id]);
        if ($rows === []) {
            throw new ProductNotFoundException($id);
        }
        $r = $rows[0];
        return new Product((int) $r['id'], (string) $r['name'], (int) $r['price']);
    }

    public function findAll(int $limit, int $offset): array
    {
        $rows = $this->query->select('SELECT id, name, price FROM products LIMIT ? OFFSET ?', [$limit, $offset]);
        return array_map(fn ($r) => new Product((int) $r['id'], (string) $r['name'], (int) $r['price']), $rows);
    }
}
```

### 3 — Use-Cases und Handler

Folgen Sie demselben Muster wie bei `GetNoteByIdUseCase` / `GetNoteByIdHandler`. Jeder Use-Case ist eine Klasse mit einer einzigen Methode; jeder Handler wandelt das Ergebnis in eine JSON-Antwort um.

Pfadparameter (z. B. `id` in `/products/{id}`) werden aus dem Request-Attribut `Router::PARAMETERS_ATTRIBUTE`
gelesen — sie sind **nicht** als einzelne PSR-7-Attribute verfügbar.

```php
use Nene2\Routing\Router;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;

public function handle(ServerRequestInterface $request): ResponseInterface
{
    $params = $request->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
    $id     = (int) ($params['id'] ?? 0);

    // $id validieren, Use-Case aufrufen, Antwort zurückgeben …
}
```

> **Häufiger Fehler**: `$request->getAttribute('id')` gibt immer `null` zurück. Verwenden Sie stattdessen immer
> `$request->getAttribute(Router::PARAMETERS_ATTRIBUTE, [])['id']`.
> Weitere Beispiele finden Sie unter [Eine Route hinzufügen](./add-custom-route.md#einen-pfadparameter-hinzufugen).

### 4 — Routen-Registrar

Dies ist der zentrale Integrationspunkt. Statt `RuntimeApplicationFactory` um Parameter zu erweitern, erstellen Sie eine aufrufbare Klasse (eine, die `__invoke` definiert):

```php
// src/Example/Product/ProductRouteRegistrar.php
<?php
declare(strict_types=1);
namespace MyApp\Example\Product;

use Nene2\Routing\Router;
use Psr\Http\Message\ServerRequestInterface;

final readonly class ProductRouteRegistrar
{
    public function __construct(
        private ListProductsHandler      $listHandler,
        private GetProductByIdHandler    $getHandler,
        private CreateProductHandler     $createHandler,
        private UpdateProductHandler     $updateHandler,
        private DeleteProductHandler     $deleteHandler,
    ) {}

    public function __invoke(Router $router): void
    {
        $list   = $this->listHandler;
        $get    = $this->getHandler;
        $create = $this->createHandler;
        $update = $this->updateHandler;
        $delete = $this->deleteHandler;

        $router->get('/examples/products',      static fn (ServerRequestInterface $r) => $list->handle($r));
        $router->post('/examples/products',     static fn (ServerRequestInterface $r) => $create->handle($r));
        $router->get('/examples/products/{id}', static fn (ServerRequestInterface $r) => $get->handle($r));
        $router->put('/examples/products/{id}', static fn (ServerRequestInterface $r) => $update->handle($r));
        $router->delete('/examples/products/{id}', static fn (ServerRequestInterface $r) => $delete->handle($r));
    }
}
```

### 5 — Service-Provider

```php
// src/Example/Product/ProductServiceProvider.php
<?php
declare(strict_types=1);
namespace MyApp\Example\Product;

use Nene2\DependencyInjection\ContainerBuilder;
use Nene2\DependencyInjection\ServiceProviderInterface;
// ... weitere Imports

final readonly class ProductServiceProvider implements ServiceProviderInterface
{
    public function register(ContainerBuilder $builder): void
    {
        $builder
            ->set(ProductRepositoryInterface::class, static function ($c) { /* ... */ })
            ->set(ListProductsHandler::class,         static function ($c) { /* ... */ })
            ->set(GetProductByIdHandler::class,       static function ($c) { /* ... */ })
            ->set(CreateProductHandler::class,        static function ($c) { /* ... */ })
            ->set(UpdateProductHandler::class,        static function ($c) { /* ... */ })
            ->set(DeleteProductHandler::class,        static function ($c) { /* ... */ })
            ->set(ProductNotFoundExceptionHandler::class, static function ($c) { /* ... */ })
            ->set('nene2.route_registrar.product', static function ($c): ProductRouteRegistrar {
                return new ProductRouteRegistrar(
                    $c->get(ListProductsHandler::class),
                    $c->get(GetProductByIdHandler::class),
                    $c->get(CreateProductHandler::class),
                    $c->get(UpdateProductHandler::class),
                    $c->get(DeleteProductHandler::class),
                );
            });
    }
}
```

### 6 — In RuntimeServiceProvider verdrahten

Öffnen Sie `src/Http/RuntimeServiceProvider.php` und nehmen Sie zwei kleine Ergänzungen vor:

```php
// 1. Den neuen Provider registrieren (neben Note und Tag):
$builder->addProvider(new ProductServiceProvider());

// 2. Registrar und Exception-Handler im RuntimeApplicationFactory-Binding abrufen:
$productRegistrar      = $container->get('nene2.route_registrar.product');
$productNotFoundHandler = $container->get(ProductNotFoundExceptionHandler::class);

// Zu den Arrays hinzufügen:
return new RuntimeApplicationFactory(
    $responseFactory, $streamFactory, $logger, $config->machineApiKey,
    [$noteNotFoundHandler, $tagNotFoundHandler, $productNotFoundHandler],  // ← hier hinzufügen
    $requestIdHolder,
    [$noteRegistrar, $tagRegistrar, $productRegistrar],                    // ← hier hinzufügen
    $bearerMiddleware,
);
```

Das ist alles — `RuntimeApplicationFactory` selbst ändert sich nicht.

#### Einen von einem Provider registrierten Dienst überschreiben

`ContainerBuilder::set()` arbeitet nach dem Prinzip **Last-Write-Wins**: Ein Aufruf von `set()` nach `addProvider()` ersetzt,
was der Provider unter diesem Schlüssel registriert hat. So können Sie ein einzelnes Binding austauschen, ohne
den Provider selbst anzufassen.

```php
$builder->addProvider(new RuntimeServiceProvider());

// Nur RuntimeApplicationFactory überschreiben — alles andere aus dem Provider bleibt.
$builder->set(RuntimeApplicationFactory::class, static function ($c) {
    return new RuntimeApplicationFactory(/* Ihre eigene Verdrahtung */);
});
```

---

## Vorhandene Beispiele als Referenz

| Entität | Quellcode | Endpunkte |
|---|---|---|
| `Note` | `src/Example/Note/` | GET/POST `/examples/notes`, GET/PUT/DELETE `/examples/notes/{id}` |
| `Tag` | `src/Example/Tag/` | GET/POST `/examples/tags`, GET/PUT/DELETE `/examples/tags/{id}` |

Beide folgen genau diesem Muster. Übernehmen Sie die Struktur, die zu Ihren Endpunkten passt.

---

## Tests

Gehen Sie genauso vor wie bei `NoteHttpTest`:

```php
$registrar = new ProductRouteRegistrar(
    $listHandler, $getHandler, $createHandler, $updateHandler, $deleteHandler,
);

$application = (new RuntimeApplicationFactory(
    $factory, $factory,
    domainExceptionHandlers: [new ProductNotFoundExceptionHandler($problemDetails)],
    routeRegistrars: [$registrar],
))->create();
```

Übergeben Sie nur den Registrar, den Sie benötigen — Routen anderer Entitäten werden nicht geladen.

---

## Ein MCP-Tool hinzufügen

Sobald der Endpunkt verfügbar ist, fügen Sie einen Eintrag zu `docs/mcp/tools.json` hinzu und führen zur Validierung `composer mcp` aus. Hinweise zum Feld `safety` finden Sie in der [MCP-Tool-Richtlinie](../integrations/mcp-tools.md) — für Schreib-Tools muss `NENE2_LOCAL_JWT_SECRET` gesetzt sein.
