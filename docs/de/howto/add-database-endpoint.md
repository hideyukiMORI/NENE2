# Datenbankendpunkt hinzufügen

Diese Anleitung zeigt, wie Sie nach dem Domain-Layer-Pattern von NENE2 einen Endpunkt hinzufügen, der aus einer Datenbank liest und in sie schreibt.

**Voraussetzung**: Sie haben eine funktionierende NENE2-Anwendung mit einer registrierten Route. Falls nicht, beginnen Sie mit [Eine Route hinzufügen](./add-custom-route.md).

---

## Das Pattern

NENE2 verwendet ein Drei-Schichten-Pattern zwischen dem HTTP-Handler und der Datenbank:

```
HTTP Handler
  ↓ ruft auf
UseCase          ← Geschäftslogik, ohne HTTP- oder Datenbankkenntnis
  ↓ ruft auf
RepositoryInterface ← Datenbankoperationen, als Interface definiert
  ↓ implementiert durch
PdoRepository    ← die eigentlichen SQL-Queries
```

Das ist die gleiche Trennung wie in FastAPI mit einer Service-Schicht oder in Node.js mit einem Repository-Pattern. Der HTTP-Handler bleibt schlank; der Use Case enthält die Logik; das Repository verwaltet die Persistenz.

---

## PSR-4-Namespace und Dateiablage

Bevor Sie das folgende Beispiel durcharbeiten, sollte das Autoload-Mapping stimmen. NENE2 (und jedes
Composer-Paket) bildet per PSR-4 ein **Namespace-Präfix** auf ein **Verzeichnis im Dateisystem** ab.
Passen beide nicht zusammen, meldet PHP die Klasse zur Laufzeit als „not found“, obwohl die Datei
existiert.

```jsonc
// composer.json
{
  "autoload": {
    "psr-4": {
      "MyApp\\": "src/MyApp/"     // Namespace-Präfix → Verzeichnis
    }
  }
}
```

Mit dem obigen Mapping muss jede Datei unter `src/MyApp/` `namespace MyApp;` deklarieren
(oder einen Sub-Namespace wie `MyApp\Product;`) — **nicht** `namespace MyApp\MyApp;`.

```
composer.json:  "MyApp\\": "src/MyApp/"

src/MyApp/Product/Product.php          → namespace MyApp\Product;
src/MyApp/Product/PdoProductRepository → namespace MyApp\Product;
src/MyApp/AppFactory.php               → namespace MyApp;
```

Zwei Fallen, die Sie vermeiden sollten:

- **Dateien direkt unter `src/` werden NICHT automatisch geladen.** Mit dem obigen Mapping ist
  `src/AppFactory.php` für den Autoloader unsichtbar. Legen Sie die Datei unter
  `src/MyApp/AppFactory.php` mit `namespace MyApp;` ab. Flache Layouts im Laravel-Stil
  (`app/MyClass.php` mit `namespace App;`) funktionieren, weil Laravel `"App\\": "app/"` abbildet —
  Verzeichnis und Präfix liegen auf derselben Ebene. Dieselbe Konvention würde hier
  entweder `"MyApp\\": "src/"` (eine Verzeichnisebene) erfordern oder dass die Dateien im
  abgebildeten Unterverzeichnis bleiben.
- **Wiederholen Sie das Präfix nicht im Namespace.** `src/MyApp/Service.php` mit
  `namespace MyApp\MyApp;` ist ein häufiger Fehler; der PSR-4-Loader sucht nach
  `src/MyApp/MyApp/Service.php` und meldet die Klasse als fehlend.

Führen Sie nach dem Bearbeiten von `composer.json` `composer dump-autoload` aus, damit der Loader
das neue Mapping übernimmt.

---

## Beispiel: eine `Product`-Ressource

Als konkretes Beispiel erstellen wir `GET /products/{id}`.

### 1 — Die Domain-Entität definieren

Erstellen Sie `src/MyApp/Product/Product.php`:

```php
<?php

declare(strict_types=1);

namespace MyApp\Product;

final readonly class Product
{
    public function __construct(
        public int    $id,
        public string $name,
        public int    $price,
    ) {}
}
```

`readonly` bedeutet, dass Eigenschaften einmal im Konstruktor gesetzt werden und sich nicht ändern können — vergleichbar mit einem eingefrorenen Objekt in JavaScript oder einer Dataclass mit `frozen=True` in Python.

### 2 — Das Repository-Interface definieren

Erstellen Sie `src/MyApp/Product/ProductRepositoryInterface.php`:

```php
<?php

declare(strict_types=1);

namespace MyApp\Product;

interface ProductRepositoryInterface
{
    public function findById(int $id): ?Product;
}
```

Das Interface deklariert *was getan werden kann*, nicht *wie*. Das ermöglicht es, eine echte Datenbank in Tests durch einen In-Memory-Fake zu ersetzen.

### 3 — Den Use Case definieren

Erstellen Sie `src/MyApp/Product/GetProductByIdUseCase.php`:

```php
<?php

declare(strict_types=1);

namespace MyApp\Product;

final readonly class GetProductByIdUseCase
{
    public function __construct(private ProductRepositoryInterface $products) {}

    public function execute(int $id): ?Product
    {
        return $this->products->findById($id);
    }
}
```

Der Use Case weiß nichts über HTTP oder SQL. Er erhält ein Repository und ruft es auf. Dadurch lässt er sich leicht ohne Datenbank testen.

### 4 — Das Repository mit PDO implementieren

Erstellen Sie `src/MyApp/Product/PdoProductRepository.php`:

```php
<?php

declare(strict_types=1);

namespace MyApp\Product;

use PDO;

final readonly class PdoProductRepository implements ProductRepositoryInterface
{
    public function __construct(private PDO $pdo) {}

    public function findById(int $id): ?Product
    {
        $stmt = $this->pdo->prepare('SELECT id, name, price FROM products WHERE id = ?');
        $stmt->execute([$id]);
        $row = $stmt->fetch(PDO::FETCH_ASSOC);

        if ($row === false) {
            return null;
        }

        return new Product(
            id:    (int) $row['id'],
            name:  (string) $row['name'],
            price: (int) $row['price'],
        );
    }
}
```

Alle SQL-Statements befinden sich hier. Nichts außerhalb dieser Klasse muss wissen, welche Datenbank oder Abfragesyntax verwendet wird.

### 5 — Im Front Controller verdrahten

In `public/index.php` verbinden Sie die Teile und registrieren die Route:

```php
<?php

declare(strict_types=1);

use MyApp\Product\GetProductByIdUseCase;
use MyApp\Product\PdoProductRepository;
use Nene2\Http\JsonResponseFactory;
use Nene2\Http\RuntimeApplicationFactory;
use Nene2\Routing\Router;
use Nyholm\Psr7\Factory\Psr17Factory;
use Psr\Http\Message\ServerRequestInterface;

require dirname(__DIR__) . '/vendor/autoload.php';

$psr17 = new Psr17Factory();
$json  = new JsonResponseFactory($psr17, $psr17);

// Datenbank und Use Case verdrahten.
$pdo     = new PDO('mysql:host=127.0.0.1;dbname=myapp', 'user', 'password');
$useCase = new GetProductByIdUseCase(new PdoProductRepository($pdo));

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    routeRegistrars: [
        static function (Router $router) use ($json, $useCase): void {
            $router->get('/products/{id}', static function (ServerRequestInterface $req) use ($json, $useCase) {
                $params  = $req->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
                $id      = (int) ($params['id'] ?? 0);
                $product = $useCase->execute($id);

                if ($product === null) {
                    return $json->create([
                        'type'   => 'https://nene2.dev/problems/not-found',
                        'title'  => 'Not Found',
                        'status' => 404,
                    ], 404);
                }

                return $json->create([
                    'id'    => $product->id,
                    'name'  => $product->name,
                    'price' => $product->price,
                ]);
            });
        },
    ],
))->create();

// ... Request-Handling (wie im Tutorial)
```

> **Produktionshinweis**: Für größere Anwendungen verschieben Sie die Verdrahtung in einen Service Provider
> und injizieren Sie typisierte Config-Objekte statt roher PDO-Verbindungsstrings.
> Siehe `src/DependencyInjection/` und `docs/development/domain-layer.md` für das vollständige Pattern.

> **Pfadparameter**: Routenparameter wie `{id}` werden gemeinsam in einem Array-Attribut abgelegt, nicht als
> einzelne Request-Attribute. Verwenden Sie immer `Router::PARAMETERS_ATTRIBUTE`, um sie auszulesen:
>
> ```php
> use Nene2\Routing\Router;
>
> $params = (array) $request->getAttribute(Router::PARAMETERS_ATTRIBUTE);
> $id     = (int) ($params['id'] ?? 0);
> ```
>
> Ein direkter Aufruf von `$request->getAttribute('id')` liefert `null` — eine häufige Ursache stiller 404-Antworten,
> wenn die Datensatzsuche anschließend mit der ID `0` fehlschlägt.

---

## Den Use Case ohne Datenbank testen

Da `GetProductByIdUseCase` von `ProductRepositoryInterface` abhängt (nicht von `PdoProductRepository`), können Sie ihn mit einem einfachen In-Memory-Fake testen:

```php
final class InMemoryProductRepository implements ProductRepositoryInterface
{
    /** @param array<int, Product> $products */
    public function __construct(private array $products = []) {}

    public function findById(int $id): ?Product
    {
        return $this->products[$id] ?? null;
    }
}

// In Ihrem Test:
$repo    = new InMemoryProductRepository([1 => new Product(1, 'Widget', 999)]);
$useCase = new GetProductByIdUseCase($repo);
$result  = $useCase->execute(1);

assert($result->name === 'Widget');
```

Das ist das gleiche Pattern wie das Mocken eines Services in Jest oder die Verwendung eines Test-Doubles in pytest.

### Fallen beim Schreiben von Tests, die man sich merken sollte

**1. Ein leerer JSON-Body ist `'{}'`, nicht `[]`.**

```php
// FEHLERHAFT — '[]' wird als JSON-Array geparst, JsonRequestBodyParser liefert 400
$request = $request->withBody($stream(json_encode([])));

// RICHTIG — '{}' wird als JSON-Objekt geparst (leeres Objektliteral)
$request = $request->withBody($stream(json_encode(new \stdClass())));
```

JSON `[]` ist ein Array, kein Objekt; der Request-Body-Parser lehnt es ab. Wird
eine leere `stdClass` übergeben, gibt `json_encode()` `{}` aus.

**2. Verwenden Sie `array<int|string, ...>`, wenn Schlüssel numerische Strings sein können.**

PHP wandelt numerische String-Schlüssel in Arrays stillschweigend in `int` um (aus `['1' => 'a']` wird
`[1 => 'a']`), sodass PHPStan eine Deklaration `@var array<string, int>` als falsch meldet,
wenn einer der Schlüssel `'1'` ist. Das kommt bei Aggregationen wie Bewertungsverteilungen häufig vor:

```php
/** @var array<int|string, int> $distribution */
$distribution = ['1' => 0, '2' => 0, '3' => 0, '4' => 0, '5' => 0];
```

**3. `withParsedBody()` umgeht `JsonRequestBodyParser`. Verwenden Sie stattdessen `withBody()`.**

```php
// FEHLERHAFT — JsonRequestBodyParser prüft Content-Type und parst den rohen Body.
// withParsedBody() setzt keines von beiden; der Parser sieht also keinen Content-Type
// und liefert einen leeren Body, was im Handler zu einem 400 führt.
$request = $request->withParsedBody(['name' => 'Widget']);

// RICHTIG — Body-Stream und Content-Type-Header setzen, damit der Parser läuft.
$request = $request
    ->withBody($psr17->createStream(json_encode(['name' => 'Widget'])))
    ->withHeader('Content-Type', 'application/json');
```

`withParsedBody()` aus PSR-7 ist für Frameworks gedacht, die formularkodierte Bodys
vorab parsen; NENE2 parst JSON bei Bedarf im Handler über
`JsonRequestBodyParser::parse($request)`, das den rohen Stream und den
`Content-Type`-Header auswertet. Ein vorab geparster Body wird ignoriert.

**4. PSR-7 liegt in `Psr\Http\Message`, PSR-15 in `Psr\Http\Server`.**

Die beiden Namespaces sind leicht zu verwechseln, weil beide Typen mit ähnlichen
Namen enthalten. PHP meldet zwar einen Fehler, doch die Meldung verweist auf den falschen
Namespace, was weniger erfahrene Mitwirkende aufhalten kann:

```php
use Psr\Http\Message\ServerRequestInterface;     // PSR-7  ✅
use Psr\Http\Message\ResponseInterface;          // PSR-7  ✅

use Psr\Http\Server\RequestHandlerInterface;     // PSR-15 ✅
use Psr\Http\Server\MiddlewareInterface;         // PSR-15 ✅

use Psr\Http\Message\RequestHandlerInterface;    // ❌ existiert nicht
```

Wenn ein Autoload-Fehler `Psr\Http\Message\RequestHandlerInterface` erwähnt,
verweist die use-Anweisung auf den falschen Namespace.

**5. Bevorzugen Sie `\z` gegenüber `$`, wenn der Regex direkt vor dem Trennzeichen endet.**

Der PCRE-Anker `$` (Ende des Strings) ist für sich genommen unproblematisch, aber ein Muster wie
`#type/subtype$#` ist optisch mehrdeutig: Es sieht aus wie `#…#`, gefolgt von einem Modifikator.
Schlimmer noch: Das literale `$` leitet in einem PHP-String mit doppelten Anführungszeichen eine
Variableninterpolation ein (`"$type"` würde ersetzt), sodass das Kopieren aus einem Regex-Erklärwerkzeug
in PHP-Quellcode das Muster unbemerkt verändern kann.

```php
// MEHRDEUTIG — funktioniert, ist aber leicht misszuverstehen und beim Kopieren fehleranfällig
preg_match('#^[a-z]+/[a-z]+$#', $contentType);

// KLARER — \z passt nur ganz am Ende des Subjects, ohne Syntaxkollision
preg_match('#^[a-z]+/[a-z]+\z#', $contentType);

// ODER — ganz auf Regex verzichten, wenn die Struktur genau "a/b" ist
[$type, $subtype] = explode('/', $contentType, 2) + [null, null];
```

Der Anker `\z` passt nur ganz am Ende des Subjects (ohne abschließenden
Zeilenumbruch), was bei der Validierung von Content-Type, MIME-Typ oder Slug
in der Regel gewünscht ist.

---

## Verzeichnisstruktur

Nach diesem Pattern sieht Ihr Projekt so aus:

```
src/
  MyApp/
    Product/
      Product.php                    ← Domain-Entität
      ProductRepositoryInterface.php ← was getan werden kann
      GetProductByIdUseCase.php      ← Geschäftslogik
      PdoProductRepository.php       ← SQL-Implementierung
public/
  index.php                          ← Verdrahtung + Routen
```

Jede Ressource bekommt ihr eigenes Verzeichnis. Halten Sie den Handler schlank und den Use Case auf eine Operation fokussiert.

---

## JSON-Antwort: welche Factory-Methode?

`JsonResponseFactory` bringt drei Methoden mit. Wählen Sie diejenige, die zur Form Ihres Payloads
passt — sie drücken eine Absicht aus und sind nicht bloß Syntaxvarianten.

| Methode | Verwendung | Rückgabe | Hinweise |
|---|---|---|---|
| `create(array $data, int $status = 200)` | Einzelnes Objekt / skalarer Payload | `{...}` (JSON-Objekt) | Der Standard. Wirft eine Exception, wenn `$data` eine Liste ist. |
| `createList(array $items, int $status = 200)` | Array-Payload auf oberster Ebene | `[...]` (JSON-Array) | Für `GET /things`-Endpunkte, die eine einfache Liste zurückgeben (ohne Envelope). |
| `createEmpty(int $status = 204)` | Kein Body | `` (leerer Body, kein `Content-Type`) | Für `204 No Content` nach einem erfolgreichen DELETE/PUT/PATCH. Rufen Sie nicht `create(null, 204)` auf — Antworten ohne Body sollten gar nicht über `create()` laufen. |

```php
return $json->create(['id' => 1, 'name' => 'Widget']);     // 200, {"id":1,"name":"Widget"}
return $json->createList([['id' => 1], ['id' => 2]]);       // 200, [{"id":1},{"id":2}]
return $json->createEmpty(204);                             // 204, kein Body
return $json->createEmpty(201)->withHeader('Location', '/things/42'); // 201 Created
```

---

## Validierungsfehler aus einem Handler werfen

Wenn ein Handler eine Anfrage ablehnen muss, weil ein Feldwert außerhalb des gültigen Bereichs liegt
oder eine Geschäftsregel verletzt wird, werfen Sie `ValidationException`. `ErrorHandlerMiddleware`
wandelt diese automatisch in eine `422 validation-failed` Problem-Details-Antwort um.

```php
use Nene2\Validation\ValidationError;
use Nene2\Validation\ValidationException;

// In einer Handler-Methode, nach dem Lesen des Request-Bodys:
if ($price <= 0) {
    throw new ValidationException([
        new ValidationError(
            field:   'price',
            message: 'Price must be greater than zero.',
            code:    'out_of_range',
        ),
    ]);
}
```

`ValidationError` benötigt drei nicht leere Strings:

| Parameter | Zweck |
|---|---|
| `field` | Das fehlerhafte Request-Feld (entspricht dem Schlüssel im Request-Body oder Pfad) |
| `message` | Für Menschen lesbare Beschreibung des Fehlers |
| `code` | Maschinenlesbarer Fehlercode (in snake_case, z. B. `required`, `out_of_range`, `too_long`) |

Mehrere Fehler lassen sich mit einer einzigen Exception melden:

```php
throw new ValidationException([
    new ValidationError('name',  'Name must not be empty.',           'required'),
    new ValidationError('price', 'Price must be greater than zero.',  'out_of_range'),
]);
```

Der resultierende Antwort-Body:

```json
{
    "type":   "https://nene2.dev/problems/validation-failed",
    "title":  "Validation Failed",
    "status": 422,
    "errors": [
        { "field": "name",  "message": "Name must not be empty.",          "code": "required" },
        { "field": "price", "message": "Price must be greater than zero.", "code": "out_of_range" }
    ]
}
```

---

## MySQL-Fremdschlüsselspalten: `'signed' => false` verwenden

Bei MySQL mit Phinx werden Primärschlüsselspalten standardmäßig als `INT UNSIGNED AUTO_INCREMENT`
angelegt. Fremdschlüsselspalten, die auf sie verweisen, müssen ebenfalls unsigned sein — andernfalls lehnt MySQL
die Migration ab:

```
Referencing column 'user_id' and referenced column 'id' in foreign key constraint are incompatible
```

SQLite erzwingt diese Typbedingung nicht, sodass dieselbe Migration unter SQLite problemlos läuft und
erst beim Wechsel zu MySQL fehlschlägt. Um die Abweichung zu vermeiden, fügen Sie Integer-Spalten, die als
Fremdschlüssel dienen, immer `'signed' => false` hinzu:

```php
$this->table('registrations')
    ->addColumn('user_id',  'integer', ['null' => false, 'signed' => false])
    ->addColumn('event_id', 'integer', ['null' => false, 'signed' => false])
    ->addForeignKey('user_id',  'users',  'id', ['delete' => 'CASCADE'])
    ->addForeignKey('event_id', 'events', 'id', ['delete' => 'CASCADE'])
    ->create();
```

### Wenn eine Migration mittendrin fehlschlägt

Die `change()`-Methode von Phinx kann ein `CREATE TABLE`, das vor einem später fehlgeschlagenen Schritt
erfolgreich war, nicht immer zurückrollen. Die Tabelle existiert dann in MySQL, erscheint aber nicht in `phinxlog`, sodass das
nächste `migrations:migrate` mit „Table already exists.“ fehlschlägt.

Manuelle Bereinigung:

```bash
# Mit MySQL im Container verbinden
docker compose exec db mysql -u <user> -p<password> <dbname>
DROP TABLE IF EXISTS registrations;
exit

# Migration erneut ausführen
docker compose run --rm app composer migrations:migrate
```

Alternativ teilen Sie die Migration in die Methoden `up()` und `down()` statt `change()` auf, damit
der Rückweg explizit und vorhersehbar ist.

---

## SQLite-Datenbank initialisieren

Bei SQLite (`DB_ADAPTER=sqlite`) gibt es keinen Datenbankserver; die `.db`-Datei wird
bei Bedarf erstellt. Sie sind selbst dafür verantwortlich, das Schema vor der ersten Anfrage einzuspielen.
Zwei gängige Muster:

### Muster A — `composer db:init`-Skript (empfohlen)

Erstellen Sie `database/schema.sql`:

```sql
CREATE TABLE IF NOT EXISTS products (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    name  TEXT    NOT NULL,
    price INTEGER NOT NULL
);
```

Tragen Sie ein Skript in `composer.json` ein:

```json
{
    "scripts": {
        "db:init": "php -r \"$pdo = new PDO('sqlite:' . getenv('DB_NAME')); $pdo->exec(file_get_contents('database/schema.sql')); echo 'Schema applied.' . PHP_EOL;\""
    }
}
```

Führen Sie es einmalig vor dem Serverstart aus:

```bash
DB_NAME=./myapp.db composer db:init
```

### Muster B — Auto-Initialisierung im Front-Controller

Lassen Sie in kleinen Projekten `public/index.php` prüfen, ob die Datenbankdatei existiert, bevor die Anwendung erstellt wird:

```php
// Schema beim ersten Start automatisch einspielen.
$dbFile = getenv('DB_NAME') ?: ':memory:';
if ($dbFile !== ':memory:' && !file_exists($dbFile)) {
    $pdo = new PDO('sqlite:' . $dbFile);
    $pdo->exec((string) file_get_contents(dirname(__DIR__) . '/database/schema.sql'));
}
```

> **Abwägung**: Muster A macht die Initialisierung explizit und ist in CI reproduzierbar.
> Muster B ist in der Entwicklung bequem, koppelt aber Startlogik an den Front-Controller.

---

## Viele-zu-viele-Beziehungen (M:N)

NENE2 hat keine spezielle M:N-Abstraktion — verwenden Sie eine Verknüpfungstabelle und ergänzen Sie
`attach`- / `detach`-Methoden in dem Repository, dem die Beziehung gehört.

### Schema

```sql
-- SQLite
CREATE TABLE IF NOT EXISTS post_tags (
    post_id INTEGER NOT NULL REFERENCES posts(id)  ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id)   ON DELETE CASCADE,
    PRIMARY KEY (post_id, tag_id)
);
```

Aktivieren Sie kaskadierende Löschungen in SQLite, indem Sie nach dem Öffnen der Verbindung `PRAGMA foreign_keys = ON` ausführen:

```php
$pdo = new PDO('sqlite::memory:');
$pdo->exec('PRAGMA foreign_keys = ON');
```

### Repository-Methoden

Ergänzen Sie `attachTag` und `detachTag` in `PostRepositoryInterface`:

```php
interface PostRepositoryInterface
{
    public function findById(int $id): ?Post;
    public function attachTag(int $postId, int $tagId): void;
    public function detachTag(int $postId, int $tagId): void;
    /** @return list<Tag> */
    public function findTags(int $postId): array;
}
```

Implementieren Sie sie mit `INSERT OR IGNORE` für ein idempotentes Zuordnen und einem einfachen `DELETE` für das Lösen:

```php
public function attachTag(int $postId, int $tagId): void
{
    $this->pdo
        ->prepare('INSERT OR IGNORE INTO post_tags (post_id, tag_id) VALUES (?, ?)')
        ->execute([$postId, $tagId]);
}

public function detachTag(int $postId, int $tagId): void
{
    $this->pdo
        ->prepare('DELETE FROM post_tags WHERE post_id = ? AND tag_id = ?')
        ->execute([$postId, $tagId]);
}

/** @return list<Tag> */
public function findTags(int $postId): array
{
    $stmt = $this->pdo->prepare(
        'SELECT t.id, t.name FROM tags t
         JOIN post_tags pt ON pt.tag_id = t.id
         WHERE pt.post_id = ?',
    );
    $stmt->execute([$postId]);

    return array_map(
        static fn (array $row) => new Tag((int) $row['id'], (string) $row['name']),
        $stmt->fetchAll(PDO::FETCH_ASSOC),
    );
}
```

### Routen-Handler

```php
// POST /me/posts/{id}/tags/{tagId}
$router->post('/me/posts/{id}/tags/{tagId}', function (ServerRequestInterface $req) use ($json, $posts) {
    $params  = $req->getAttribute(Router::PARAMETERS_ATTRIBUTE, []);
    $postId  = (int) ($params['id']    ?? 0);
    $tagId   = (int) ($params['tagId'] ?? 0);
    $posts->attachTag($postId, $tagId);

    return $json->create(['message' => 'Tag attached.']);
});
```

### Hinweis zu MySQL

MySQL unterstützt `INSERT OR IGNORE` nicht. Verwenden Sie stattdessen `INSERT IGNORE`:

```php
'INSERT IGNORE INTO post_tags (post_id, tag_id) VALUES (?, ?)'
```

Oder verwenden Sie `INSERT ... ON DUPLICATE KEY UPDATE` für denselben idempotenten Effekt.

---

## Verletzungen von UNIQUE-Constraints behandeln

Seit **v1.5.23** erkennt `PdoDatabaseQueryExecutor` Constraint-Verletzungen (UNIQUE,
FK, NOT NULL, CHECK) automatisch und wirft `DatabaseConstraintException` statt der generischen
`DatabaseConnectionException`. Fangen Sie sie anhand des Typs ab — der Meldungstext muss nicht untersucht werden:

```php
use Nene2\Database\DatabaseConstraintException;
use Nene2\Database\DatabaseConnectionException;

public function vote(int $pollId, string $voterKey): void
{
    try {
        $this->executor->execute(
            'INSERT INTO votes (poll_id, voter_key, created_at) VALUES (?, ?, ?)',
            [$pollId, $voterKey, date('Y-m-d H:i:s')],
        );
    } catch (DatabaseConstraintException) {
        // UNIQUE-, FK-, NOT-NULL- oder CHECK-Constraint verletzt.
        throw new DuplicateVoteException();
    }
    // DatabaseConnectionException (keine Constraint-Fehler) wird unverändert weitergereicht.
}
```

`DatabaseConstraintException extends DatabaseConnectionException`, daher bleiben bestehende
`catch (DatabaseConnectionException)`-Blöcke unberührt.

### Upsert-Pattern

Für Insert-oder-Update (Upsert) fangen Sie `DatabaseConstraintException` ab und aktualisieren stattdessen:

```php
try {
    $id = $this->executor->insert('INSERT INTO ratings (...) VALUES (?)', [...]);
} catch (DatabaseConstraintException) {
    $this->executor->execute('UPDATE ratings SET score = ? WHERE item_id = ? AND rater_id = ?', [...]);
}
```

---

## Durchsetzung von Fremdschlüsseln in SQLite

SQLite setzt `FOREIGN KEY`-Constraints standardmäßig **nicht** durch. Jede Verbindung muss sie explizit
mit einem PRAGMA aktivieren:

```sql
PRAGMA foreign_keys = ON;
```

`PdoConnectionFactory` setzt dieses PRAGMA nicht automatisch. Anwendungen, die FK-Constraints
in ihrem Schema deklarieren und auf DB-Ebene durchsetzen wollen, müssen das PRAGMA nach dem
Verbindungsaufbau ausführen.

### In Tests aktivieren

Öffnen Sie die PDO-Verbindung und führen Sie das PRAGMA aus, bevor Sie Testdaten einfügen:

```php
$pdo = new \PDO('sqlite:' . $dbFile);
$pdo->exec('PRAGMA foreign_keys = ON');
$pdo->exec(file_get_contents('database/schema.sql'));
```

### In der Produktion aktivieren (Front-Controller / Service Provider)

Führen Sie nach dem Aufruf von `PdoConnectionFactory::create()` das PRAGMA auf der zurückgegebenen Verbindung aus.
Eine Möglichkeit ist ein eigener `ServiceProvider`:

```php
use Nene2\Database\DatabaseConnectionFactoryInterface;
use Nene2\DependencyInjection\ContainerBuilder;

$builder->addProvider(new class implements \Nene2\DependencyInjection\ServiceProviderInterface {
    public function register(ContainerBuilder $b): void
    {
        // Die vorhandene Factory umhüllen, um das PRAGMA nach jeder neuen Verbindung auszuführen.
        // Das ist nur für SQLite mit FK-Constraints nötig.
    }
});
```

Oder führen Sie das PRAGMA in einem einfachen Projekt nach dem Bootstrapping explizit aus:

```php
$connection = $container->get(DatabaseConnectionFactoryInterface::class)->create();
$connection->getPdo()->exec('PRAGMA foreign_keys = ON');
```

> **Hinweis**: Wenn Sie SQLite nur für die Entwicklung verwenden und die FK-Durchsetzung nicht entscheidend ist
> (z. B. weil Ihre Anwendung FKs in der Repository-Schicht validiert), können Sie dieses PRAGMA weglassen.
> Die FK-Deklarationen in Ihrem Schema-SQL bleiben als Dokumentation der beabsichtigten Beziehungen bestehen.

---

## Eine Zeile einfügen und die erzeugte ID abrufen

Verwenden Sie `insert()`, um ein INSERT auszuführen und den automatisch erzeugten Primärschlüssel in einem Aufruf zurückzugeben:

```php
$id = $this->executor->insert(
    'INSERT INTO products (name, price, created_at) VALUES (?, ?, ?)',
    [$name, $price, $now],
);
$product = $this->findById($id);
```

`insert()` ist gleichbedeutend mit getrennten Aufrufen von `execute()` und danach `lastInsertId()`:

```php
$this->executor->execute(
    'INSERT INTO products (name, price, created_at) VALUES (?, ?, ?)',
    [$name, $price, $now],
);
$id = $this->executor->lastInsertId();
```

> **PostgreSQL**: `lastInsertId()` liefert unter PostgreSQL ohne Sequenznamen `0`.
> Hängen Sie `RETURNING id` an das INSERT an und rufen Sie stattdessen `fetchOne()` auf.
> Das vollständige Pattern finden Sie unter [`use-postgresql.md`](use-postgresql.md).

---

## Volltextsuche mit SQLite FTS5

SQLite 3.9+ (in PHP enthalten) unterstützt die FTS5-Erweiterung für effiziente Volltextsuche.
Das empfohlene Pattern verwendet eine **Content-Tabelle** — der FTS-Index spiegelt eine reguläre Tabelle,
und Trigger halten beide synchron.

### Schema

```sql
CREATE TABLE IF NOT EXISTS articles (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    title   TEXT NOT NULL,
    body    TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
    title,
    body,
    content='articles',
    content_rowid='id'
);

-- FTS-Index mit der Basistabelle synchron halten
CREATE TRIGGER IF NOT EXISTS articles_ai AFTER INSERT ON articles BEGIN
    INSERT INTO articles_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;

CREATE TRIGGER IF NOT EXISTS articles_ad AFTER DELETE ON articles BEGIN
    INSERT INTO articles_fts(articles_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
END;

CREATE TRIGGER IF NOT EXISTS articles_au AFTER UPDATE ON articles BEGIN
    INSERT INTO articles_fts(articles_fts, rowid, title, body) VALUES ('delete', old.id, old.title, old.body);
    INSERT INTO articles_fts(rowid, title, body) VALUES (new.id, new.title, new.body);
END;
```

### Abfrage

Verknüpfen Sie die FTS-Tabelle per JOIN über `rowid` und verwenden Sie `MATCH` als Suchprädikat:

```php
$sql = 'SELECT a.*
          FROM articles a
          JOIN articles_fts fts ON a.id = fts.rowid
         WHERE fts.articles_fts MATCH ?
         ORDER BY a.id DESC
         LIMIT ? OFFSET ?';

$rows = $this->executor->fetchAll($sql, [$query . '*', $limit, $offset]);
```

Hängen Sie `'*'` an den Suchstring an, um eine **Präfixsuche** durchzuführen (`php*` findet „PHP“, „phpstan“ usw.).
Lassen Sie es für die exakte Wortsuche weg.

> **Kombination mit anderen Filtern**: Wenn Sie die FTS-Suche mit regulären WHERE-Klauseln mischen
> (z. B. `AND source = ?`), fügen Sie zusätzliche Bedingungen nach dem `MATCH`-Prädikat in derselben
> WHERE-Klausel hinzu. Der FTS-Filter legt die rowid-Menge fest, die die regulären Filter
> anschließend eingrenzen; die Reihenfolge der Bedingungen ändert das Ergebnis nicht.

---

## Aggregatabfragen mit HAVING und PDO-Parametern (SQLite)

Wenn Sie in SQLite aggregierte Ergebnisse mit `HAVING` und einem gebundenen `?`-Parameter filtern, bindet PDO
den Wert als **String**. SQLite vergleicht dann einen Integer mit einem Textwert, und jeder
Integer wird vor jedem Text einsortiert, was falsche Ergebnisse liefert:

```php
// FEHLERHAFT — PDO bindet den Schwellenwert als String "5"
// 10 <= "5" ist TRUE, weil SQLite jeden Integer vor jedem Text einsortiert
$rows = $executor->fetchAll(
    "SELECT ..., SUM(qty) AS total
     FROM orders
     GROUP BY customer_id
     HAVING total <= ?",
    [5],
);
// Liefert Kunden mit total=10 — falsch!
```

**Lösung**: Umschließen Sie den Parameter mit `CAST(? AS INTEGER)`, um einen numerischen Vergleich zu erzwingen:

```php
// RICHTIG — numerischer Vergleich erzwungen
$rows = $executor->fetchAll(
    "SELECT ..., SUM(qty) AS total
     FROM orders
     GROUP BY customer_id
     HAVING total <= CAST(? AS INTEGER)",
    [5],
);
```

### Wo der Cast nötig ist

Die Faustregel für SQLite: **Umschließen Sie jeden Integer-Platzhalter, der mit einem Wert
ohne Integer-Affinität verglichen wird**. Dazu gehören:

| Vergleichskontext | CAST nötig? | Warum |
|---|---|---|
| `WHERE id = ?` gegen eine `INTEGER`-Spalte | Nein | Die Spaltenaffinität gewinnt |
| `HAVING SUM(qty) <= ?` gegen einen Aggregat-Alias | **Ja** | Aliasse haben keine Affinität |
| `HAVING COUNT(DISTINCT tag) = ?` für Filterung im AND-Modus | **Ja** | Derselbe Grund — gebundener Int gegen Aggregat |
| `WHERE sub.max_score > ?` in einem Subquery-Ergebnis | **Ja** | Subquery-Spalten verlieren die Affinität |
| `WHERE CASE WHEN ... THEN ? END` | **Ja** | CASE-Zweige verlieren die Affinität |

> **MySQL / PostgreSQL**: Dieses Problem tritt bei MySQL und PostgreSQL nicht auf, da sie bei
> Vergleichen von Integer-Spalten immer numerische Affinität anwenden. Der `CAST` ist unter
> PostgreSQL unschädlich, MySQL akzeptiert `INTEGER` jedoch nicht als Cast-Typ; verwenden Sie dort `CAST(? AS SIGNED)`.

---

## Mehrere Schreibvorgänge in einer Transaktion zusammenfassen

Wenn eine einzelne Operation in mehr als eine Tabelle schreiben muss, fassen Sie sie in einer Transaktion zusammen,
sodass entweder **alle** Schreibvorgänge gelingen oder **keiner**.

Ein typisches Beispiel: eine Bestellung anlegen **und** den Bestand atomar verringern.

```php
use Nene2\Database\DatabaseQueryExecutorInterface;
use Nene2\Database\DatabaseTransactionManagerInterface;

final readonly class CreateOrderUseCase
{
    public function __construct(
        private DatabaseTransactionManagerInterface $txManager,
    ) {}

    public function execute(int $productId, int $quantity): Order
    {
        return $this->txManager->transactional(
            function (DatabaseQueryExecutorInterface $db) use ($productId, $quantity): Order {
                // Repositories aus dem transaktionalen Executor erzeugen, nicht aus $this.
                $products = new PdoProductRepository($db);
                $orders   = new PdoOrderRepository($db);

                // 1. Bestand atomar prüfen und verringern.
                $affected = $products->decrementStock($productId, $quantity);
                if ($affected === 0) {
                    throw new OutOfStockException("Product {$productId} is out of stock.");
                }

                // 2. Den Bestelldatensatz anlegen.
                return $orders->create($productId, $quantity);

                // Wird irgendwo in diesem Block eine Exception geworfen, werden beide Schreibvorgänge zurückgerollt.
            },
        );
    }
}
```

> **Die `$db`-Falle (einmal lesen).** Der Transaktionsmanager öffnet seine eigene
> Verbindung und übergibt Ihrem Callback einen frischen `DatabaseQueryExecutorInterface`.
> **Verwenden Sie diesen `$db`-Parameter**, nicht `$this->db` und nicht das vorab injizierte
> `$this->products`. Aus `$this->db` erzeugte Repositories arbeiten auf einer anderen
> Verbindung und werden:
>
> - `null` für Zeilen zurückgeben, die die Transaktion noch nicht committet hat (stiller Fehler — `findById` liefert mitten im Callback `null`)
> - Zeilen außerhalb der Transaktion schreiben, sodass ein Rollback sie nicht rückgängig macht
>
> Die obige Form (Repositories im Callback aus `$db` erzeugen) ist die
> idiomatische Lösung. Die Variante, die Repository-Factories injiziert, statt sie inline
> zu erzeugen, finden Sie in `use-transactions.md`.

Die Methode `decrementStock` des Repositorys verwendet ein atomares `UPDATE ... WHERE stock >= ?`, um
Race Conditions zu vermeiden:

```php
public function decrementStock(int $productId, int $quantity): int
{
    return $this->db->execute(
        'UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?',
        [$quantity, $productId, $quantity],
    ); // liefert die Anzahl betroffener Zeilen; 0 = Bestand reicht nicht aus
}
```

> **Kein `SELECT ... FOR UPDATE` in SQLite.** SQLite unterstützt kein pessimistisches Locking
> auf Zeilenebene. Ein `SELECT ... FOR UPDATE` wird von MySQL/PostgreSQL geparst, löst
> in SQLite aber einen Syntaxfehler aus. Das obige atomare Pattern `UPDATE ... WHERE`
> ist die datenbankübergreifende Alternative: Nur eine Zeile mit ausreichendem Bestand wird
> aktualisiert, und die Anzahl betroffener Zeilen verrät Ihnen, ob Sie das Rennen gewonnen haben.
> Wenden Sie dieselbe Form auf Anwendungsfälle wie „einen von N beanspruchen“, „einen Slot reservieren“ oder
> „ein Token verbrauchen“ an.

### `DatabaseTransactionManagerInterface` injizieren

Registrieren Sie den Use Case in Ihrem Service Provider:

```php
$container->bind(
    CreateOrderUseCase::class,
    fn ($c) => new CreateOrderUseCase(
        txManager: $c->get(DatabaseTransactionManagerInterface::class),
    ),
);
```

`DatabaseTransactionManagerInterface` ist bereits durch den
`DatabaseServiceProvider` im Kern von NENE2 registriert — Sie müssen es nur als Konstruktorabhängigkeit deklarieren.

Der Use Case erhält **keine** Repositories aus dem Container. Repositories
werden im Callback aus dem `$db`-Parameter erzeugt (siehe das Snippet oben).
Wenn Sie in derselben Klasse außerhalb des transaktionalen Bereichs auch lesenden Repository-Zugriff
benötigen, injizieren Sie ein `RepositoryFactoryInterface` oder erzeugen Sie Repositories vorab aus
dem Standard-Executor; achten Sie nur darauf, dass der transaktionale und der nicht transaktionale
Pfad getrennte Verbindungen verwenden.

### Wann Transaktionen verwenden

| Situation | Transaktion verwenden? |
|-----------|-----------------|
| Einzelnes INSERT oder UPDATE | Nein — ein einzelnes SQL-Statement ist standardmäßig atomar |
| INSERT + INSERT (zwei Tabellen) | **Ja** — müssen gemeinsam gelingen oder fehlschlagen |
| INSERT + UPDATE (z. B. Bestellung + Bestand) | **Ja** |
| Rein lesende SELECT-Abfragen | Nein |
| UPDATE mit vorangehendem SELECT zur Validierung | **Ja** — verhindert eine Race Condition zwischen Prüfung und Aktualisierung |

Eine ausführlichere Anleitung einschließlich Rollback-Tests finden Sie unter [`use-transactions.md`](use-transactions.md).

---

## Nächste Schritte

- OpenAPI-Dokumentation für Ihren Endpunkt hinzufügen: siehe `docs/development/endpoint-scaffold.md`
- Datenbankmigrationen hinzufügen: siehe `docs/development/test-database-strategy.md`
- NENE2s eingebautes Note-Beispiel als Referenz ansehen: `src/Example/Note/`
- Pattern für PATCH-Endpunkte: siehe [`implement-patch-endpoint.md`](implement-patch-endpoint.md)
- Transaktionen im Detail: siehe [`use-transactions.md`](use-transactions.md)
- Dynamische Listenfilterung: siehe [`dynamic-filter-query.md`](dynamic-filter-query.md)
