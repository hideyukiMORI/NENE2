# Ajouter une deuxième entité de domaine

Ce guide explique comment ajouter une deuxième entité de domaine à côté des exemples intégrés `Note` et `Tag`, en suivant le pattern multi-entités de NENE2.

**Prérequis** : Avoir suivi [Ajouter un endpoint avec base de données](./add-database-endpoint.md) et comprendre le pattern à trois couches UseCase → Repository → Handler.

---

## Vue d'ensemble

L'ajout d'une deuxième entité suit la même structure que la première. Le point essentiel est la façon dont la nouvelle entité se branche dans l'application :

```
src/Example/YourEntity/
  YourEntity.php               ← objet du domaine readonly
  YourEntityRepositoryInterface.php
  PdoYourEntityRepository.php
  GetYourEntityByIdUseCase.php (+ interface)
  GetYourEntityByIdHandler.php
  YourEntityRouteRegistrar.php ← enregistre les routes via __invoke(Router)
  YourEntityServiceProvider.php ← câblage DI + registrar de routes
```

`RuntimeServiceProvider` reçoit le nouveau registrar de routes et le gestionnaire d'exceptions — **aucune modification de `RuntimeApplicationFactory`** n'est nécessaire.

---

## Pas à pas : une ressource `Product`

Nous allons construire un CRUD complet pour `/examples/products` — le même pattern que celui utilisé par `Note` et `Tag`.

### 1 — Entité de domaine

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

### 2 — Interface repository et adaptateur PDO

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

### 3 — Cas d'usage et handlers

Suivez le même pattern que `GetNoteByIdUseCase` / `GetNoteByIdHandler`. Chaque cas d'usage est une classe à méthode unique ; chaque handler convertit le résultat en réponse JSON.

Les paramètres de chemin (ex. `id` dans `/products/{id}`) sont lus dans l'attribut de requête
`Router::PARAMETERS_ATTRIBUTE` — ils ne sont **pas** disponibles comme attributs PSR-7 individuels.

```php
use Nene2\Routing\Router;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;

public function handle(ServerRequestInterface $request): ResponseInterface
{
    $params = $request->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
    $id     = (int) ($params['id'] ?? 0);

    // valider $id, appeler le cas d'usage, retourner la réponse …
}
```

> **Erreur courante** : `$request->getAttribute('id')` retourne toujours `null`. Utilisez toujours
> `$request->getAttribute(Router::PARAMETERS_ATTRIBUTE, [])['id']` à la place.
> Voir [Ajouter une route personnalisée](./add-custom-route.md#ajouter-un-parametre-de-chemin) pour d'autres exemples.

### 4 — RouteRegistrar

C'est le point d'intégration clé. Au lieu d'ajouter des paramètres à `RuntimeApplicationFactory`, créez une classe invocable (qui définit `__invoke`) :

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

### 5 — ServiceProvider

```php
// src/Example/Product/ProductServiceProvider.php
<?php
declare(strict_types=1);
namespace MyApp\Example\Product;

use Nene2\DependencyInjection\ContainerBuilder;
use Nene2\DependencyInjection\ServiceProviderInterface;
// ... autres imports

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

### 6 — Câblage dans RuntimeServiceProvider

Ouvrez `src/Http/RuntimeServiceProvider.php` et faites deux petits ajouts :

```php
// 1. Enregistrer le nouveau provider (aux côtés de Note et Tag) :
$builder->addProvider(new ProductServiceProvider());

// 2. Récupérer le registrar et le gestionnaire d'exceptions dans le binding de RuntimeApplicationFactory :
$productRegistrar      = $container->get('nene2.route_registrar.product');
$productNotFoundHandler = $container->get(ProductNotFoundExceptionHandler::class);

// Ajouter aux tableaux :
return new RuntimeApplicationFactory(
    $responseFactory, $streamFactory, $logger, $config->machineApiKey,
    [$noteNotFoundHandler, $tagNotFoundHandler, $productNotFoundHandler],  // ← ajouter ici
    $requestIdHolder,
    [$noteRegistrar, $tagRegistrar, $productRegistrar],                    // ← ajouter ici
    $bearerMiddleware,
);
```

C'est tout — `RuntimeApplicationFactory` elle-même ne change pas.

#### Remplacer un service enregistré par un provider

`ContainerBuilder::set()` applique la règle du **dernier écrit gagne** : appeler `set()` après `addProvider()` remplace
ce que le provider a enregistré sous cette clé. Vous pouvez ainsi remplacer un seul binding sans
toucher au provider lui-même.

```php
$builder->addProvider(new RuntimeServiceProvider());

// Remplacer uniquement RuntimeApplicationFactory — tout le reste du provider est conservé.
$builder->set(RuntimeApplicationFactory::class, static function ($c) {
    return new RuntimeApplicationFactory(/* votre câblage personnalisé */);
});
```

---

## Exemples existants à consulter

| Entité | Source | Endpoints |
|---|---|---|
| `Note` | `src/Example/Note/` | GET/POST `/examples/notes`, GET/PUT/DELETE `/examples/notes/{id}` |
| `Tag` | `src/Example/Tag/` | GET/POST `/examples/tags`, GET/PUT/DELETE `/examples/tags/{id}` |

Les deux suivent exactement ce pattern. Copiez la structure qui correspond à votre ensemble d'endpoints.

---

## Tests

Suivez la même approche que `NoteHttpTest` :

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

Passez uniquement le registrar dont vous avez besoin — aucune route d'une autre entité n'est chargée.

---

## Ajouter un outil MCP

Une fois l'endpoint en service, ajoutez une entrée à `docs/mcp/tools.json` et exécutez `composer mcp` pour la valider. Consultez la [politique des outils MCP](../integrations/mcp-tools.md) pour les recommandations concernant le champ `safety` — les outils d'écriture exigent que `NENE2_LOCAL_JWT_SECRET` soit défini.
