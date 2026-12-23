# Richtlinie zur Domänenschicht

NENE2 trennt Framework-Infrastruktur (HTTP-Laufzeit, DI, Konfiguration, Datenbankadapter) von Anwendungslogik (Use-Cases, Repositories, Domain-Regeln). Dieses Dokument definiert die Konventionen für den Domain-Layer, der zwischen HTTP-Handlern und Datenbankadaptern liegt.

## Grundsatz

Der Domain-Layer ist die Menge von Use-Cases und Repository-Interfaces, die ausdrücken, was die Anwendung tut, unabhängig davon, wie Anfragen ankommen oder Daten gespeichert werden.

```text
HTTP-Handler (dünn)
  → UseCase (Anwendungslogik, Business-Invarianten)
    → RepositoryInterface (Datenzugriffsvertrag)
      → PdoRepositoryAdapter (Persistenzdetail)
```

Die Framework-Infrastruktur liegt in `src/`. Anwendungsspezifische Use-Cases und Repository-Interfaces sollten in einem Namespace liegen, den das Kundenprojekt kontrolliert. NENE2 bietet Konventionen und minimale lauffähige Beispiele; es erzwingt keinen Namespace für Anwendungscode.

## UseCase-Konvention

Ein Use-Case bildet genau eine Anwendungsoperation ab. Er nimmt ein readonly-Eingabe-DTO entgegen, setzt Business-Invarianten durch und gibt eine typisierte Ausgabe zurück.

### Interface-Form

```php
interface CreateItemUseCaseInterface
{
    public function execute(CreateItemInput $input): CreateItemOutput;
}
```

Regeln:

- Eine Methode pro Use-Case-Interface, immer `execute` genannt.
- Eingabe und Ausgabe sind typisierte readonly-DTOs, keine rohen Arrays oder PSR-7-Objekte.
- Das Interface liegt neben oder über seiner Implementierung, nicht in einem Framework-Verzeichnis.
- Use-Cases dürfen bei Verletzungen von Invarianten, auf die Aufrufer reagieren müssen, domänenspezifische Exceptions werfen.
- Use-Cases kennen weder HTTP noch Sessions, Templates oder Queues.
- Use-Cases rufen den PSR-11-Container nicht direkt auf.

### Eingabe-DTO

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

- Standardmäßig `readonly` und `final`.
- Der Konstruktor empfängt bereits validierte Werte; Format-Validierung erfolgt im Handler vor dem Aufruf des Use-Cases.
- Business-Invarianten (Eindeutigkeit, Zustandsregeln) werden im Use-Case geprüft, nicht hier.

### Ausgabe-DTO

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

- Nur die Daten enthalten, die Aufrufer benötigen. Persistenz-IDs oder internen Zustand nicht offenlegen, sofern der Aufrufer sie nicht benötigt.
- Auch bei Operationen mit Seiteneffekten eine typisierte Ausgabe zurückgeben; Aufrufer sollten für das Ergebnis nicht auf Repositories zugreifen.

### Implementierung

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

- Nur Constructor Injection.
- Keine `new`-Aufrufe für Abhängigkeiten, die testbar sein müssen.
- Hier keine Datenbanktransaktionen, es sei denn, der Use-Case ist für die Transaktionsgrenze verantwortlich; Transaktionen gehören in den Adapter oder einen Transaktionsmanager-Service.

## Repository-Interface-Konvention

Ein Repository-Interface beschreibt einen Datenzugriffsvertrag für ein Aggregat oder Domain-Konzept. Adapter implementieren es.

### Interface-Form

```php
interface ItemRepositoryInterface
{
    public function findById(int $id): ?Item;
    public function existsByName(string $name): bool;
    public function save(Item $item): int;
}
```

Regeln:

- Methodennamen verwenden Domain-Begriffe, keine SQL-Verben: `findById`, nicht `selectById`.
- Rückgabetypen verwenden Domain-Objekte oder primitive Typen, keine PDO-Ergebniszeilen oder rohe Arrays.
- Wenn ein fehlendes Objekt ein gültiger Fall ist, `?Item` als Rückgabetyp verwenden, statt bei „nicht gefunden“ eine Exception zu werfen; nur dann eine Exception werfen, wenn das Fehlen auf einen Programmierfehler hinweist.
- Interfaces liegen im Anwendungs-Namespace, nicht in `src/Database/`.

### Domain-Objekt

Verwenden Sie für das Aggregate Root eine kleine readonly-Klasse, wenn Persistenzdetails im Adapter bleiben sollen:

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

- `id` ist null, bis das Objekt persistiert wurde.
- Domain-Objekte frei von ORM-Annotationen oder Datenbankkopplung halten.

### PDO-Adapter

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

- `DatabaseQueryExecutorInterface` aus `src/Database/` verwenden, nicht rohes PDO.
- Alles SQL bleibt im Adapter. Use-Cases und Domain-Objekte enthalten kein SQL.
- Werte aus Datenbankzeilen bei der Rückgabe in typisierte PHP-Werte casten.
- Präfix für Adapter-Klassennamen: `Pdo` (z. B. `PdoItemRepository`).

## Handler-(Controller-)Grenze

Handler bleiben dünn. Ihre Aufgabe ist es, den HTTP-Request auf eine Use-Case-Eingabe abzubilden, den Use-Case aufzurufen und eine Antwort zurückzugeben.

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

Regeln:

- Handler enthalten keine Geschäftslogik.
- Format-Validierung und DTO-Konstruktion erfolgen hier; Business-Invarianten bleiben im Use-Case.
- Handler rufen Repositories nicht direkt auf.
- Handler erhalten den Use-Case per Constructor Injection, typisiert auf das Interface.

## Code-Layout

Die Framework-Infrastruktur liegt in `src/` unter Framework-Namespaces:

```
src/
  Database/     DB-Adapter-Grenzen (Interfaces + PDO-Implementierungen)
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

Anwendungsspezifischer Code (Use-Cases, Repositories, Domain-Objekte) sollte in einem Verzeichnis und Namespace liegen, die zum Kundenprojekt passen. Der NENE2-Beispielcode liegt unter `src/Example/`.

Vorgeschlagenes Layout für ein Kundenprojekt, das NENE2 erweitert:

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

Nach Domain-Konzept gruppieren, nicht nach Layer-Typ. Top-Level-Verzeichnisse wie `UseCases/`, `Repositories/` oder `Handlers/` vermeiden, die ein einzelnes Konzept über unzusammenhängende Verzeichnisse verstreuen.

## PSR-11-Container-Verdrahtung

Registrieren Sie Use-Cases und Repositories in einem klar abgegrenzten Service Provider:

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

Regeln:

- Interfaces statt konkreter Klassen als Service-Bezeichner verwenden, wo die Austauschbarkeit in Tests wichtig ist.
- Provider klein halten und nach Domain-Konzept gruppieren.
- Den Container innerhalb von Use-Cases oder Domain-Objekten nicht als Service Locator verwenden.
- Den Provider in `src/Http/RuntimeContainerFactory.php` oder im entsprechenden Bootstrap-Pfad registrieren.

## Tests

### Use-Case-Unit-Tests

Use-Case-Tests laufen ohne Datenbank. Injizieren Sie ein Test-Double, das das Repository-Interface implementiert.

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

Ein `InMemoryItemRepository` implementiert `ItemRepositoryInterface` und verwendet ein In-Memory-Array. Es liegt in `tests/` und wird nie mit Produktionscode ausgeliefert.

### Repository-Adapter-Integrationstests

Adapter-Tests führen echtes SQL gegen die Testdatenbank aus. Verwenden Sie den gezielten Befehl für Datenbanktests:

```bash
docker compose run --rm app composer test:database
```

Für Adapter-Tests, die eine Service-Datenbank benötigen:

```bash
docker compose up -d mysql
docker compose run --rm app composer test:database:mysql
```

Adapter-Testklassen erweitern den Datenbank-TestCase des Projekts (siehe `docs/development/test-database-strategy.md`). Sie testen SQL-Korrektheit, Typumwandlung und Randfälle, die In-Memory-Doubles nicht abdecken können.

## Fehlerbehandlung

- Bei Verletzungen von Business-Invarianten benannte Domain-Exceptions werfen (`ItemAlreadyExistsException`, `ItemNotFoundException`).
- Domain-Exceptions an der HTTP-Fehlergrenze auf Problem Details abbilden, nicht innerhalb von Use-Cases.
- Einen Mapping-Eintrag in `src/Error/ErrorHandlerMiddleware.php` oder im entsprechenden Error-Handler hinzufügen.
- Keine SQL-Fehler, Stack Traces oder internen Kennungen in Fehlerantworten offenlegen.

## Nicht-Ziele

- Active-Record-Modelle oder Modelle im Stil von Eloquent.
- Automatische Code-Generierung aus OpenAPI oder Datenbankschemata.
- CQRS, Event Sourcing oder Saga-Muster im ersten Durchgang.
- Dependency Injection per Reflection oder Annotationen.
- Service-Locator-Aufrufe innerhalb von Use-Cases oder Domain-Objekten.
- Geschäftslogik in Middleware oder Router-Callbacks.

## Verwandte Dokumentation

- Coding-Standards: `docs/development/coding-standards.md`
- Richtlinie zur Request-Validierung: `docs/development/request-validation.md`
- Datenbankadapter-Grenzen: `src/Database/`
- Datenbanktest-Strategie: `docs/development/test-database-strategy.md`
- Dependency-Injection-Richtlinie: `docs/development/dependency-injection.md`
- Endpoint-Scaffold-Workflow: `docs/development/endpoint-scaffold.md`
- Client-Projekt-Startanleitung: `docs/development/client-project-start.md`
- GitHub Issue: `#182`
