# Politique de la couche domaine

NENE2 sépare l'infrastructure du framework (runtime HTTP, DI, config, adaptateurs de base de données) de la logique applicative (cas d'utilisation, dépôts, règles du domaine). Ce document définit les conventions de la couche domaine, qui se situe entre les handlers HTTP et les adaptateurs de base de données.

## Positionnement

La couche domaine est l'ensemble des cas d'utilisation et interfaces de dépôt qui expriment ce que fait l'application, indépendamment de la façon dont les requêtes arrivent ou dont les données sont stockées.

```text
HTTP handler (fin)
  → UseCase (logique applicative, invariants métier)
    → RepositoryInterface (contrat d'accès aux données)
      → PdoRepositoryAdapter (détail de persistance)
```

L'infrastructure du framework se trouve dans `src/`. Les cas d'utilisation et interfaces de dépôt spécifiques à l'application doivent se trouver dans un namespace contrôlé par le projet client. NENE2 fournit des conventions et des exemples fonctionnels minimaux ; il n'impose aucun namespace au code applicatif.

## Convention UseCase

Un cas d'utilisation exprime une opération applicative. Il reçoit un DTO d'entrée readonly, applique les invariants métier et retourne une sortie typée.

### Forme de l'interface

```php
interface CreateItemUseCaseInterface
{
    public function execute(CreateItemInput $input): CreateItemOutput;
}
```

Règles :

- Une méthode par interface de cas d'utilisation, toujours nommée `execute`.
- L'entrée et la sortie sont des DTO readonly typés, jamais des tableaux bruts ou des objets PSR-7.
- L'interface se trouve à côté de son implémentation ou au-dessus, et non dans un répertoire du framework.
- Les cas d'utilisation peuvent lancer des exceptions spécifiques au domaine pour les violations d'invariants auxquelles les appelants doivent réagir.
- Les cas d'utilisation ne connaissent ni HTTP, ni les sessions, ni les templates, ni les files d'attente.
- Les cas d'utilisation n'appellent pas directement le conteneur PSR-11.

### DTO d'entrée

```php
final readonly class CreateItemInput
{
    public function __construct(
        public string $name,
        public int    $year,
    ) {
    }
}
```

- `readonly` et `final` par défaut.
- Le constructeur reçoit des valeurs déjà validées ; la validation de format est effectuée dans le handler, avant l'appel du cas d'utilisation.
- Les invariants métier (unicité, règles d'état) sont vérifiés dans le cas d'utilisation, pas ici.

### DTO de sortie

```php
final readonly class CreateItemOutput
{
    public function __construct(
        public int    $id,
        public string $name,
        public int    $year,
    ) {
    }
}
```

- Ne transportez que ce dont les appelants ont besoin. N'exposez pas les identifiants de persistance ni l'état interne, sauf si l'appelant en a besoin.
- Retournez une sortie typée même pour les opérations à effets de bord ; les appelants ne doivent pas aller chercher le résultat dans les dépôts.

### Implémentation

```php
final class CreateItemUseCase implements CreateItemUseCaseInterface
{
    public function __construct(
        private readonly ItemRepositoryInterface $items,
    ) {
    }

    public function execute(CreateItemInput $input): CreateItemOutput
    {
        if ($this->items->existsByName($input->name)) {
            throw new ItemAlreadyExistsException($input->name);
        }

        $id = $this->items->save(new Item(name: $input->name, year: $input->year));

        return new CreateItemOutput(id: $id, name: $input->name, year: $input->year);
    }
}
```

- Injection par constructeur uniquement.
- Pas d'appels `new` pour les dépendances qui doivent pouvoir être testées.
- Pas de transactions de base de données ici, sauf si le cas d'utilisation est responsable de la frontière transactionnelle ; les transactions ont leur place dans l'adaptateur ou dans un service gestionnaire de transactions.

## Convention d'interface de dépôt

Une interface de dépôt décrit un contrat d'accès aux données pour un agrégat ou un concept du domaine. Les adaptateurs l'implémentent.

### Forme de l'interface

```php
interface ItemRepositoryInterface
{
    public function findById(int $id): ?Item;
    public function existsByName(string $name): bool;
    public function save(Item $item): int;
}
```

Règles :

- Les noms de méthodes utilisent des termes du domaine, pas des verbes SQL : `findById`, pas `selectById`.
- Les types de retour utilisent des objets du domaine ou des types primitifs, pas des lignes de résultat PDO ou des tableaux bruts.
- Utilisez un type de retour nullable (`?Item`) plutôt que de lancer une exception pour « non trouvé » lorsque l'absence est un cas valide ; ne lancez une exception que si l'absence signale une erreur de programmation.
- Les interfaces se trouvent dans le namespace applicatif, et non dans `src/Database/`.

### Objet du domaine

Utilisez une petite classe readonly pour la racine d'agrégat lorsque les détails de persistance doivent rester dans l'adaptateur :

```php
final readonly class Item
{
    public function __construct(
        public string $name,
        public int    $year,
        public ?int   $id = null,
    ) {
    }
}
```

- `id` vaut null tant que l'objet n'est pas persisté.
- Gardez les objets du domaine exempts d'annotations ORM et de tout couplage à la base de données.

### Adaptateur PDO

```php
final class PdoItemRepository implements ItemRepositoryInterface
{
    public function __construct(
        private readonly DatabaseQueryExecutorInterface $query,
    ) {
    }

    public function findById(int $id): ?Item
    {
        $row = $this->query->fetchOne('SELECT id, name, year FROM items WHERE id = ?', [$id]);

        return $row !== null
            ? new Item(name: $row['name'], year: (int) $row['year'], id: (int) $row['id'])
            : null;
    }

    public function existsByName(string $name): bool
    {
        return $this->query->fetchOne('SELECT 1 FROM items WHERE name = ?', [$name]) !== null;
    }

    public function save(Item $item): int
    {
        return $this->query->insert('INSERT INTO items (name, year) VALUES (?, ?)', [$item->name, $item->year]);
    }
}
```

- Utilisez `DatabaseQueryExecutorInterface` de `src/Database/`, et non PDO directement.
- Tout le SQL reste dans l'adaptateur. Les cas d'utilisation et les objets du domaine ne contiennent pas de SQL.
- En sortie, convertissez les valeurs des lignes de la base de données en valeurs PHP typées.
- Préfixe du nom des classes d'adaptateur : `Pdo` (ex. `PdoItemRepository`).

## Frontière Handler (Contrôleur)

Les handlers restent fins. Leur rôle est de convertir la requête HTTP en entrée du cas d'utilisation, d'appeler celui-ci et de retourner une réponse.

```php
final class CreateItemHandler
{
    public function __construct(
        private readonly CreateItemUseCaseInterface $useCase,
        private readonly JsonResponseFactory        $response,
    ) {
    }

    public function handle(ServerRequestInterface $request): ResponseInterface
    {
        $body = (array) json_decode((string) $request->getBody(), associative: true);

        $input = new CreateItemInput(
            name: (string) ($body['name'] ?? ''),
            year: (int) ($body['year'] ?? 0),
        );

        $output = $this->useCase->execute($input);

        return $this->response->create(['id' => $output->id, 'name' => $output->name, 'year' => $output->year]);
    }
}
```

Règles :

- Les handlers ne contiennent pas de logique métier.
- La validation de format et la construction du DTO se font ici ; les invariants métier restent dans le cas d'utilisation.
- Les handlers n'appellent pas directement les dépôts.
- Les handlers reçoivent le cas d'utilisation via l'injection par constructeur, typé par l'interface.

## Organisation du code

L'infrastructure du framework se trouve dans `src/`, sous les namespaces du framework :

```
src/
  Database/     Frontières d'adaptateur DB (interfaces + implémentations PDO)
  DependencyInjection/
  Config/
  Http/
  Middleware/
  Routing/
  Validation/
  Error/
  View/
  Mcp/
```

Le code spécifique à l'application (cas d'utilisation, dépôts, objets du domaine) doit se trouver dans un répertoire et un namespace adaptés au projet client. Le code d'exemple de NENE2 se trouve sous `src/Example/`.

Organisation suggérée pour un projet client qui étend NENE2 :

```
src/
  Item/
    CreateItemInput.php
    CreateItemOutput.php
    CreateItemUseCaseInterface.php
    CreateItemUseCase.php
    Item.php
    ItemRepositoryInterface.php
    ItemAlreadyExistsException.php
    PdoItemRepository.php
    CreateItemHandler.php
```

Groupez par concept du domaine, pas par type de couche. Évitez les répertoires de premier niveau `UseCases/`, `Repositories/`, `Handlers/`, qui dispersent un même concept dans des répertoires sans lien.

## Câblage du conteneur PSR-11

Enregistrez les cas d'utilisation et les dépôts dans un service provider ciblé :

```php
final class ItemServiceProvider implements ServiceProviderInterface
{
    public function register(ContainerBuilder $builder): void
    {
        $builder->bind(ItemRepositoryInterface::class, static function (ContainerInterface $c): ItemRepositoryInterface {
            return new PdoItemRepository($c->get(DatabaseQueryExecutorInterface::class));
        });

        $builder->bind(CreateItemUseCaseInterface::class, static function (ContainerInterface $c): CreateItemUseCaseInterface {
            return new CreateItemUseCase($c->get(ItemRepositoryInterface::class));
        });

        $builder->bind(CreateItemHandler::class, static function (ContainerInterface $c): CreateItemHandler {
            return new CreateItemHandler(
                $c->get(CreateItemUseCaseInterface::class),
                $c->get(JsonResponseFactory::class),
            );
        });
    }
}
```

Règles :

- Utilisez des interfaces, et non des classes concrètes, comme identifiants de service lorsque la substitution dans les tests est importante.
- Gardez les providers petits et groupés par concept du domaine.
- N'utilisez pas le conteneur comme service locator dans les cas d'utilisation ou les objets du domaine.
- Enregistrez le provider dans `src/Http/RuntimeContainerFactory.php` ou dans le chemin d'amorçage équivalent.

## Tests

### Tests unitaires de cas d'utilisation

Les tests de cas d'utilisation s'exécutent sans base de données. Injectez une doublure de test qui implémente l'interface de dépôt.

```php
final class CreateItemUseCaseTest extends TestCase
{
    public function test_throws_when_item_name_already_exists(): void
    {
        $items = new InMemoryItemRepository([new Item(name: 'duplicate', year: 2026, id: 1)]);
        $useCase = new CreateItemUseCase($items);

        $this->expectException(ItemAlreadyExistsException::class);

        $useCase->execute(new CreateItemInput(name: 'duplicate', year: 2026));
    }

    public function test_returns_output_with_new_id(): void
    {
        $items = new InMemoryItemRepository([]);
        $useCase = new CreateItemUseCase($items);

        $output = $useCase->execute(new CreateItemInput(name: 'new-item', year: 2026));

        $this->assertSame('new-item', $output->name);
    }
}
```

Un `InMemoryItemRepository` implémente `ItemRepositoryInterface` et utilise un tableau en mémoire. Il se trouve dans `tests/` et n'est jamais livré avec le code de production.

### Tests d'intégration d'adaptateurs de dépôt

Les tests d'adaptateur exécutent du vrai SQL sur la base de données de test. Utilisez la commande dédiée aux tests de base de données :

```bash
docker compose run --rm app composer test:database
```

Pour les tests d'adaptateur qui nécessitent un service de base de données :

```bash
docker compose up -d mysql
docker compose run --rm app composer test:database:mysql
```

Les classes de test d'adaptateur étendent la classe de cas de test de base de données du projet (voir `docs/development/test-database-strategy.md`). Elles vérifient l'exactitude du SQL, la conversion des types et les cas limites que les doublures en mémoire ne peuvent pas couvrir.

## Gestion des erreurs

- Lancez des exceptions de domaine nommées pour les violations d'invariants métier (`ItemAlreadyExistsException`, `ItemNotFoundException`).
- Convertissez les exceptions de domaine en Problem Details à la frontière d'erreur HTTP, et non dans les cas d'utilisation.
- Ajoutez une entrée de correspondance dans `src/Error/ErrorHandlerMiddleware.php` ou dans le gestionnaire d'erreurs équivalent.
- N'exposez pas les erreurs SQL, les traces d'appels ou les identifiants internes dans les réponses d'erreur.

## Hors périmètre

- Active record ou modèles de style Eloquent.
- Génération automatique de code à partir d'OpenAPI ou de schémas de base de données.
- CQRS, event sourcing ou patterns saga dans un premier temps.
- Injection de dépendances par réflexion ou annotation.
- Appels de service locator dans les cas d'utilisation ou les objets du domaine.
- Logique métier dans les middlewares ou les callbacks du routeur.

## Documentation associée

- Standards de code : `docs/development/coding-standards.md`
- Politique de validation des requêtes : `docs/development/request-validation.md`
- Frontières d'adaptateur de base de données : `src/Database/`
- Stratégie de base de données de test : `docs/development/test-database-strategy.md`
- Politique d'injection de dépendances : `docs/development/dependency-injection.md`
- Workflow d'échafaudage d'endpoint : `docs/development/endpoint-scaffold.md`
- Guide de démarrage d'un projet client : `docs/development/client-project-start.md`
- Issue GitHub : `#182`
