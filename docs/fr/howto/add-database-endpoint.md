# Ajouter un endpoint avec base de données

Ce guide montre comment ajouter un endpoint qui lit et écrit dans une base de données, en suivant le pattern de couche domaine de NENE2.

**Prérequis** : Vous avez une application NENE2 fonctionnelle avec une route enregistrée. Sinon, commencez par [Ajouter une route personnalisée](./add-custom-route.md).

---

## Le pattern

NENE2 utilise un pattern à trois couches entre le handler HTTP et la base de données :

```
HTTP Handler
  ↓ appelle
UseCase          ← logique métier, sans connaissance HTTP ou base de données
  ↓ appelle
RepositoryInterface ← opérations base de données, définies comme interface
  ↓ implémentée par
PdoRepository    ← les vraies requêtes SQL
```

C'est la même séparation que dans FastAPI avec une couche service, ou dans Node.js avec un pattern repository. Le handler HTTP reste mince ; le cas d'usage contient la logique ; le repository gère la persistance.

---

## Namespace PSR-4 et emplacement des fichiers

Avant de suivre l'exemple ci-dessous, vérifiez que la correspondance d'autoload est correcte. NENE2
(comme tout paquet Composer) associe un **préfixe de namespace** à un **répertoire du système de
fichiers** via PSR-4. S'ils ne correspondent pas, PHP signale à l'exécution que la classe est
« introuvable », alors même que le fichier existe.

```jsonc
// composer.json
{
  "autoload": {
    "psr-4": {
      "MyApp\\": "src/MyApp/"     // préfixe de namespace → répertoire
    }
  }
}
```

Avec la correspondance ci-dessus, chaque fichier sous `src/MyApp/` doit déclarer `namespace MyApp;`
(ou un sous-namespace comme `MyApp\Product;`) — et **non** `namespace MyApp\MyApp;`.

```
composer.json:  "MyApp\\": "src/MyApp/"

src/MyApp/Product/Product.php          → namespace MyApp\Product;
src/MyApp/Product/PdoProductRepository → namespace MyApp\Product;
src/MyApp/AppFactory.php               → namespace MyApp;
```

Deux pièges à éviter :

- **Les fichiers placés directement sous `src/` ne sont PAS chargés par l'autoload.** Avec la
  correspondance ci-dessus, `src/AppFactory.php` est invisible pour l'autoloader. Placez-le dans
  `src/MyApp/AppFactory.php` avec `namespace MyApp;`. Les organisations à plat de style Laravel
  (`app/MyClass.php` avec `namespace App;`) fonctionnent parce que Laravel associe `"App\\": "app/"` —
  le répertoire et le préfixe sont au même niveau. La même convention demanderait ici soit
  `"MyApp\\": "src/"` (un seul niveau de répertoire), soit de garder les fichiers dans le
  sous-répertoire associé.
- **Ne répétez pas le préfixe dans le namespace.** `src/MyApp/Service.php` avec
  `namespace MyApp\MyApp;` est une erreur courante ; le chargeur PSR-4 cherche
  `src/MyApp/MyApp/Service.php` et signale que la classe est manquante.

Après avoir modifié `composer.json`, exécutez `composer dump-autoload` pour que le chargeur prenne en
compte la nouvelle correspondance.

---

## Exemple : une ressource `Product`

Nous allons construire `GET /products/{id}` comme exemple concret.

### 1 — Définir l'entité domaine

Créez `src/MyApp/Product/Product.php` :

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

`readonly` signifie que les propriétés sont définies une seule fois dans le constructeur et ne peuvent plus changer — équivalent à un objet gelé en JavaScript ou à une dataclass avec `frozen=True` en Python.

### 2 — Définir l'interface repository

Créez `src/MyApp/Product/ProductRepositoryInterface.php` :

```php
<?php

declare(strict_types=1);

namespace MyApp\Product;

interface ProductRepositoryInterface
{
    public function findById(int $id): ?Product;
}
```

L'interface déclare *ce qui peut être fait*, pas *comment*. Cela vous permet de remplacer une vraie base de données par une implémentation factice en mémoire dans les tests.

### 3 — Définir le cas d'usage

Créez `src/MyApp/Product/GetProductByIdUseCase.php` :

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

Le cas d'usage ne sait rien de HTTP ni de SQL. Il reçoit un repository et l'appelle. Cela facilite les tests sans base de données.

### 4 — Implémenter le repository avec PDO

Créez `src/MyApp/Product/PdoProductRepository.php` :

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

Tout le SQL se trouve ici. Rien à l'extérieur de cette classe n'a besoin de savoir quelle base de données ou quelle syntaxe de requête est utilisée.

### 5 — Câbler dans le contrôleur frontal

Dans `public/index.php`, assemblez les éléments et enregistrez la route :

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

// Câbler la base de données et le cas d'usage.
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

// ... gestion des requêtes (comme dans le tutoriel)
```

> **Note pour la production** : Pour les applications plus grandes, déplacez le câblage dans un service provider
> et injectez des objets de configuration typés plutôt que des chaînes de connexion PDO brutes.
> Voir `src/DependencyInjection/` et `docs/development/domain-layer.md` pour le pattern complet.

> **Paramètres de chemin** : Les paramètres de route comme `{id}` sont stockés ensemble dans un seul attribut
> de type tableau, et non comme des attributs de requête individuels. Utilisez toujours
> `Router::PARAMETERS_ATTRIBUTE` pour les extraire :
>
> ```php
> use Nene2\Routing\Router;
>
> $params = (array) $request->getAttribute(Router::PARAMETERS_ATTRIBUTE);
> $id     = (int) ($params['id'] ?? 0);
> ```
>
> Appeler directement `$request->getAttribute('id')` retourne `null` — une source fréquente de 404
> silencieux, lorsque la recherche de l'enregistrement échoue ensuite avec l'id `0`.

---

## Tester le cas d'usage sans base de données

Comme `GetProductByIdUseCase` dépend de `ProductRepositoryInterface` (pas de `PdoProductRepository`), vous pouvez le tester avec une simple implémentation factice en mémoire :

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

// Dans votre test :
$repo    = new InMemoryProductRepository([1 => new Product(1, 'Widget', 999)]);
$useCase = new GetProductByIdUseCase($repo);
$result  = $useCase->execute(1);

assert($result->name === 'Widget');
```

C'est le même principe que lorsqu'on mocke un service dans Jest ou qu'on utilise une doublure de test dans pytest.

### Pièges à retenir lors de l'écriture des tests

**1. Un corps JSON vide s'écrit `'{}'`, pas `[]`.**

```php
// INCORRECT — '[]' est analysé comme un tableau JSON, JsonRequestBodyParser retourne 400
$request = $request->withBody($stream(json_encode([])));

// CORRECT — '{}' est analysé comme un objet JSON (littéral d'objet vide)
$request = $request->withBody($stream(json_encode(new \stdClass())));
```

En JSON, `[]` est un tableau, pas un objet ; le parseur du corps de requête le rejette. Avec un
`stdClass` vide, `json_encode()` produit `{}`.

**2. Utilisez `array<int|string, ...>` lorsque les clés peuvent être des chaînes numériques.**

PHP convertit silencieusement en `int` les clés de tableau qui sont des chaînes numériques
(`['1' => 'a']` devient `[1 => 'a']`). PHPStan signale donc comme erronée une déclaration
`@var array<string, int>` lorsque l'une des clés est `'1'`. Le cas est courant dans les agrégations
telles que les répartitions de notes :

```php
/** @var array<int|string, int> $distribution */
$distribution = ['1' => 0, '2' => 0, '3' => 0, '4' => 0, '5' => 0];
```

**3. `withParsedBody()` contourne `JsonRequestBodyParser`. Utilisez plutôt `withBody()`.**

```php
// INCORRECT — JsonRequestBodyParser vérifie Content-Type et analyse le corps brut.
// withParsedBody() ne définit ni l'un ni l'autre : le parseur ne voit aucun Content-Type
// et retourne un corps vide, ce qui provoque un 400 dans le handler.
$request = $request->withParsedBody(['name' => 'Widget']);

// CORRECT — définir le flux du corps et l'en-tête Content-Type pour que le parseur s'exécute.
$request = $request
    ->withBody($psr17->createStream(json_encode(['name' => 'Widget'])))
    ->withHeader('Content-Type', 'application/json');
```

La méthode `withParsedBody()` de PSR-7 est destinée aux frameworks qui analysent à l'avance les corps
encodés en formulaire ; NENE2 analyse le JSON à la demande dans le handler via
`JsonRequestBodyParser::parse($request)`, qui examine le flux brut et l'en-tête `Content-Type`. Tout
corps déjà analysé est ignoré.

**4. PSR-7 se trouve dans `Psr\Http\Message`, et PSR-15 dans `Psr\Http\Server`.**

Les deux namespaces se confondent facilement, car ils contiennent des types aux noms similaires. PHP
signale bien une erreur, mais le message désigne le mauvais namespace, ce qui peut bloquer les
contributeurs moins expérimentés :

```php
use Psr\Http\Message\ServerRequestInterface;     // PSR-7  ✅
use Psr\Http\Message\ResponseInterface;          // PSR-7  ✅

use Psr\Http\Server\RequestHandlerInterface;     // PSR-15 ✅
use Psr\Http\Server\MiddlewareInterface;         // PSR-15 ✅

use Psr\Http\Message\RequestHandlerInterface;    // ❌ n'existe pas
```

Si une erreur d'autoload de classe mentionne `Psr\Http\Message\RequestHandlerInterface`,
l'instruction `use` désigne le mauvais namespace.

**5. Préférez `\z` à `$` lorsque la regex se termine juste avant le délimiteur.**

L'ancre `$` de PCRE (fin de chaîne) convient prise isolément, mais un motif comme
`#type/subtype$#` est visuellement ambigu : il ressemble à `#…#` suivi d'un modificateur.
Pire, le `$` littéral dans une chaîne PHP entre guillemets doubles déclenche l'interpolation de
variable (`"$type"` serait substitué), si bien qu'un copier-coller d'un outil d'explication de regex
vers du code source PHP peut modifier silencieusement le motif.

```php
// AMBIGU — fonctionne, mais facile à mal lire et fragile au copier-coller
preg_match('#^[a-z]+/[a-z]+$#', $contentType);

// PLUS CLAIR — \z ne correspond qu'à la toute fin du sujet, sans collision de syntaxe
preg_match('#^[a-z]+/[a-z]+\z#', $contentType);

// OU — se passer de regex lorsque la structure est exactement "a/b"
[$type, $subtype] = explode('/', $contentType, 2) + [null, null];
```

L'ancre `\z` ne correspond qu'à la toute fin du sujet (sans saut de ligne final), ce qui est
généralement le comportement voulu pour valider un content-type, un type MIME ou un slug.

---

## Structure des répertoires

En suivant ce pattern, votre projet prendra la forme suivante :

```
src/
  MyApp/
    Product/
      Product.php                    ← entité domaine
      ProductRepositoryInterface.php ← ce qui peut être fait
      GetProductByIdUseCase.php      ← logique métier
      PdoProductRepository.php       ← implémentation SQL
public/
  index.php                        ← câblage + routes
```

Chaque ressource a son propre répertoire. Gardez le handler mince et le cas d'usage centré sur une opération.

---

## Réponse JSON : quelle méthode de factory ?

`JsonResponseFactory` fournit trois méthodes. Choisissez celle qui correspond à la forme de votre
payload — elles existent pour exprimer une intention, pas seulement pour varier la syntaxe.

| Méthode | À utiliser pour | Retour   | Notes     |
|---|---|---|---|
| `create(array $data, int $status = 200)` | Objet unique / payload scalaire | `{...}` (objet JSON) | La méthode par défaut. Lève une exception si `$data` est une liste. |
| `createList(array $items, int $status = 200)` | Payload dont la racine est un tableau | `[...]` (tableau JSON) | À utiliser pour les endpoints `GET /things` qui retournent une simple liste (sans enveloppe). |
| `createEmpty(int $status = 204)` | Pas de corps | `` (corps vide, sans `Content-Type`) | À utiliser pour `204 No Content` après un DELETE/PUT/PATCH réussi. N'appelez pas `create(null, 204)` — les réponses sans corps ne doivent pas du tout passer par `create()`. |

```php
return $json->create(['id' => 1, 'name' => 'Widget']);     // 200, {"id":1,"name":"Widget"}
return $json->createList([['id' => 1], ['id' => 2]]);       // 200, [{"id":1},{"id":2}]
return $json->createEmpty(204);                             // 204, sans corps
return $json->createEmpty(201)->withHeader('Location', '/things/42'); // 201 Created
```

---

## Lever une erreur de validation depuis un handler

Quand un handler doit rejeter une requête parce qu'une valeur de champ est hors limites ou
viole une règle métier, levez `ValidationException`. `ErrorHandlerMiddleware` la transforme
automatiquement en une réponse `422 validation-failed` Problem Details.

```php
use Nene2\Validation\ValidationError;
use Nene2\Validation\ValidationException;

// Dans une méthode de handler, après lecture du corps de la requête :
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

`ValidationError` requiert trois chaînes non vides :

| Paramètre | Rôle |
|---|---|
| `field` | Le champ de requête en échec (correspond à la clé dans le corps de la requête ou dans le chemin) |
| `message` | Description de l'échec, lisible par un humain |
| `code` | Code d'erreur lisible par machine (utilisez le snake_case, ex. `required`, `out_of_range`, `too_long`) |

Plusieurs erreurs peuvent être signalées en une seule fois :

```php
throw new ValidationException([
    new ValidationError('name',  'Name must not be empty.',           'required'),
    new ValidationError('price', 'Price must be greater than zero.',  'out_of_range'),
]);
```

Le corps de réponse obtenu :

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

## Colonnes de clé étrangère MySQL : utiliser `'signed' => false`

Avec MySQL et Phinx, les colonnes de clé primaire sont créées par défaut en
`INT UNSIGNED AUTO_INCREMENT`. Les colonnes de clé étrangère qui les référencent doivent elles aussi
être non signées — sinon MySQL rejette la migration :

```
Referencing column 'user_id' and referenced column 'id' in foreign key constraint are incompatible
```

SQLite n'applique pas cette contrainte de type : la même migration s'exécute donc sans problème sous
SQLite et n'échoue qu'au passage à MySQL. Pour éviter cette incompatibilité, ajoutez toujours
`'signed' => false` aux colonnes entières qui servent de clés étrangères :

```php
$this->table('registrations')
    ->addColumn('user_id',  'integer', ['null' => false, 'signed' => false])
    ->addColumn('event_id', 'integer', ['null' => false, 'signed' => false])
    ->addForeignKey('user_id',  'users',  'id', ['delete' => 'CASCADE'])
    ->addForeignKey('event_id', 'events', 'id', ['delete' => 'CASCADE'])
    ->create();
```

### Si une migration échoue en cours de route

La méthode `change()` de Phinx ne peut pas toujours annuler un `CREATE TABLE` qui a réussi avant
l'échec d'une étape ultérieure. La table existe alors dans MySQL mais n'apparaît pas dans `phinxlog`,
et le prochain `migrations:migrate` échoue avec « Table already exists ».

Nettoyage manuel :

```bash
# Se connecter à MySQL dans le conteneur
docker compose exec db mysql -u <user> -p<password> <dbname>
DROP TABLE IF EXISTS registrations;
exit

# Relancer la migration
docker compose run --rm app composer migrations:migrate
```

Vous pouvez aussi répartir la migration entre des méthodes `up()` et `down()` au lieu de `change()`,
afin que le retour en arrière soit explicite et prévisible.

---

## Initialiser une base de données SQLite

Avec SQLite (`DB_ADAPTER=sqlite`), il n'y a pas de serveur de base de données ; le fichier `.db`
est créé à la demande. Il vous revient d'appliquer le schéma avant la première requête.
Deux approches courantes :

### Approche A — script `composer db:init` (recommandée)

Créez `database/schema.sql` :

```sql
CREATE TABLE IF NOT EXISTS products (
    id    INTEGER PRIMARY KEY AUTOINCREMENT,
    name  TEXT    NOT NULL,
    price INTEGER NOT NULL
);
```

Ajoutez un script dans `composer.json` :

```json
{
    "scripts": {
        "db:init": "php -r \"$pdo = new PDO('sqlite:' . getenv('DB_NAME')); $pdo->exec(file_get_contents('database/schema.sql')); echo 'Schema applied.' . PHP_EOL;\""
    }
}
```

Exécutez-le une fois avant de démarrer le serveur :

```bash
DB_NAME=./myapp.db composer db:init
```

### Approche B — auto-initialisation dans le contrôleur frontal

Pour les petits projets, vérifiez dans `public/index.php`, avant de créer l'application, si le fichier de base de données existe :

```php
// Appliquer le schéma SQLite automatiquement au premier démarrage.
$dbFile = getenv('DB_NAME') ?: ':memory:';
if ($dbFile !== ':memory:' && !file_exists($dbFile)) {
    $pdo = new PDO('sqlite:' . $dbFile);
    $pdo->exec((string) file_get_contents(dirname(__DIR__) . '/database/schema.sql'));
}
```

> **Compromis** : l'approche A rend l'initialisation explicite et reproductible en CI.
> L'approche B est commode en développement mais couple la logique de démarrage au contrôleur frontal.

---

## Relations plusieurs-à-plusieurs (M:N)

NENE2 n'a pas d'abstraction M:N particulière — utilisez une table de jointure et ajoutez des méthodes
`attach` / `detach` au repository responsable de la relation.

### Schéma

```sql
-- SQLite
CREATE TABLE IF NOT EXISTS post_tags (
    post_id INTEGER NOT NULL REFERENCES posts(id)  ON DELETE CASCADE,
    tag_id  INTEGER NOT NULL REFERENCES tags(id)   ON DELETE CASCADE,
    PRIMARY KEY (post_id, tag_id)
);
```

Pour activer les suppressions en cascade dans SQLite, exécutez `PRAGMA foreign_keys = ON` après
l'ouverture de la connexion :

```php
$pdo = new PDO('sqlite::memory:');
$pdo->exec('PRAGMA foreign_keys = ON');
```

### Méthodes du repository

Ajoutez `attachTag` et `detachTag` à `PostRepositoryInterface` :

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

Implémentez-les avec `INSERT OR IGNORE` pour un rattachement idempotent et un simple `DELETE` pour le
détachement :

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

### Handler de route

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

### Note sur MySQL

MySQL ne prend pas en charge `INSERT OR IGNORE`. Utilisez `INSERT IGNORE` à la place :

```php
'INSERT IGNORE INTO post_tags (post_id, tag_id) VALUES (?, ?)'
```

Ou utilisez `INSERT ... ON DUPLICATE KEY UPDATE` pour obtenir le même effet idempotent.

---

## Gérer les violations de contrainte UNIQUE

Depuis la **v1.5.23**, `PdoDatabaseQueryExecutor` détecte automatiquement les violations de contrainte
(UNIQUE, FK, NOT NULL, CHECK) et lève `DatabaseConstraintException` au lieu de l'exception générique
`DatabaseConnectionException`. Interceptez-la par son type — inutile d'examiner le texte du message :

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
        // Contrainte UNIQUE, FK, NOT NULL ou CHECK violée.
        throw new DuplicateVoteException();
    }
    // DatabaseConnectionException (erreurs hors contraintes) se propage sans modification.
}
```

`DatabaseConstraintException extends DatabaseConnectionException` : les blocs
`catch (DatabaseConnectionException)` existants ne sont donc pas affectés.

### Pattern upsert

Pour insérer ou mettre à jour (upsert), interceptez `DatabaseConstraintException` et effectuez une mise
à jour à la place :

```php
try {
    $id = $this->executor->insert('INSERT INTO ratings (...) VALUES (?)', [...]);
} catch (DatabaseConstraintException) {
    $this->executor->execute('UPDATE ratings SET score = ? WHERE item_id = ? AND rater_id = ?', [...]);
}
```

---

## Application des clés étrangères dans SQLite

Par défaut, SQLite n'applique **pas** les contraintes `FOREIGN KEY`. Chaque connexion doit les activer
explicitement avec un PRAGMA :

```sql
PRAGMA foreign_keys = ON;
```

`PdoConnectionFactory` ne définit pas ce PRAGMA automatiquement. Les applications qui déclarent des
contraintes FK dans leur schéma et souhaitent les faire appliquer au niveau de la base de données
doivent exécuter le PRAGMA après la connexion.

### Activation dans les tests

Ouvrez la connexion PDO et exécutez le PRAGMA avant d'insérer les données de test :

```php
$pdo = new \PDO('sqlite:' . $dbFile);
$pdo->exec('PRAGMA foreign_keys = ON');
$pdo->exec(file_get_contents('database/schema.sql'));
```

### Activation en production (contrôleur frontal / service provider)

Après l'appel à `PdoConnectionFactory::create()`, exécutez le PRAGMA sur la connexion retournée.
Une approche possible est un `ServiceProvider` personnalisé :

```php
use Nene2\Database\DatabaseConnectionFactoryInterface;
use Nene2\DependencyInjection\ContainerBuilder;

$builder->addProvider(new class implements \Nene2\DependencyInjection\ServiceProviderInterface {
    public function register(ContainerBuilder $b): void
    {
        // Envelopper la factory existante pour exécuter le PRAGMA après chaque nouvelle connexion.
        // Nécessaire uniquement pour SQLite avec des contraintes FK.
    }
});
```

Ou, pour un projet simple, exécutez explicitement le PRAGMA après l'amorçage :

```php
$connection = $container->get(DatabaseConnectionFactoryInterface::class)->create();
$connection->getPdo()->exec('PRAGMA foreign_keys = ON');
```

> **Note** : Si vous n'utilisez SQLite qu'en développement et que l'application des FK n'est pas
> critique (par exemple si votre application valide les FK au niveau du repository), vous pouvez omettre ce PRAGMA.
> Les déclarations FK de votre schéma SQL continuent de documenter les relations prévues.

---

## Insérer une ligne et récupérer l'ID généré

Utilisez `insert()` pour exécuter un INSERT et retourner la clé primaire auto-générée en un seul appel :

```php
$id = $this->executor->insert(
    'INSERT INTO products (name, price, created_at) VALUES (?, ?, ?)',
    [$name, $price, $now],
);
$product = $this->findById($id);
```

`insert()` équivaut à appeler séparément `execute()` puis `lastInsertId()` :

```php
$this->executor->execute(
    'INSERT INTO products (name, price, created_at) VALUES (?, ?, ?)',
    [$name, $price, $now],
);
$id = $this->executor->lastInsertId();
```

> **PostgreSQL** : `lastInsertId()` retourne `0` sous PostgreSQL sans nom de séquence.
> Ajoutez `RETURNING id` à l'INSERT et appelez plutôt `fetchOne()`.
> Voir [`use-postgresql.md`](use-postgresql.md) pour le pattern complet.

---

## Recherche plein texte avec SQLite FTS5

SQLite 3.9+ (fourni avec PHP) prend en charge l'extension FTS5 pour une recherche plein texte efficace.
Le pattern recommandé utilise une **table de contenu** (content table) — l'index FTS double une table
ordinaire, et des déclencheurs les maintiennent synchronisés.

### Schéma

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

-- Garder l'index FTS synchronisé avec la table de base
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

### Requête

Joignez la table FTS sur `rowid` et utilisez `MATCH` comme prédicat de recherche :

```php
$sql = 'SELECT a.*
          FROM articles a
          JOIN articles_fts fts ON a.id = fts.rowid
         WHERE fts.articles_fts MATCH ?
         ORDER BY a.id DESC
         LIMIT ? OFFSET ?';

$rows = $this->executor->fetchAll($sql, [$query . '*', $limit, $offset]);
```

Ajoutez `'*'` à la chaîne de recherche pour une **correspondance par préfixe** (`php*` correspond à
« PHP », « phpstan », etc.). Omettez-le pour une correspondance sur le mot exact.

> **Combinaison avec d'autres filtres** : Pour combiner la recherche FTS avec des clauses WHERE ordinaires
> (ex. `AND source = ?`), ajoutez les conditions supplémentaires après le prédicat `MATCH` dans la même
> clause WHERE. Le filtre FTS définit l'ensemble de rowid que les filtres ordinaires restreignent
> ensuite ; l'ordre des conditions ne change pas le résultat.

---

## Requêtes d'agrégation avec HAVING et paramètres PDO (SQLite)

Lorsque vous filtrez des résultats agrégés avec `HAVING` et un paramètre lié `?` dans SQLite, PDO lie
la valeur comme une **chaîne**. SQLite compare alors un entier à une valeur textuelle, et tout entier
est classé avant tout texte, ce qui donne des résultats incorrects :

```php
// INCORRECT — PDO lie le seuil comme chaîne "5"
// 10 <= "5" est VRAI car SQLite classe tout entier avant tout texte
$rows = $executor->fetchAll(
    "SELECT ..., SUM(qty) AS total
     FROM orders
     GROUP BY customer_id
     HAVING total <= ?",
    [5],
);
// Retourne les clients avec total=10 — incorrect !
```

**Correction** : enveloppez le paramètre dans `CAST(? AS INTEGER)` pour forcer la comparaison numérique :

```php
// CORRECT — comparaison numérique imposée
$rows = $executor->fetchAll(
    "SELECT ..., SUM(qty) AS total
     FROM orders
     GROUP BY customer_id
     HAVING total <= CAST(? AS INTEGER)",
    [5],
);
```

### Où le cast est nécessaire

La règle générale sous SQLite : **enveloppez tout placeholder entier comparé à une valeur qui n'a pas
d'affinité entière**. Cela inclut :

| Contexte de comparaison | CAST nécessaire ? | Pourquoi |
|---|---|---|
| `WHERE id = ?` sur une colonne `INTEGER` | Non | L'affinité de la colonne l'emporte |
| `HAVING SUM(qty) <= ?` sur un alias d'agrégat | **Oui** | Les alias n'ont pas d'affinité |
| `HAVING COUNT(DISTINCT tag) = ?` pour un filtrage en mode AND | **Oui** | Même raison — entier lié comparé à un agrégat |
| `WHERE sub.max_score > ?` sur le résultat d'une sous-requête | **Oui** | Les colonnes de sous-requête perdent leur affinité |
| `WHERE CASE WHEN ... THEN ? END` | **Oui** | Les branches CASE perdent leur affinité |

> **MySQL / PostgreSQL** : Ce problème ne se produit pas sous MySQL ni PostgreSQL, qui appliquent toujours
> l'affinité numérique lors des comparaisons de colonnes entières. Le `CAST` est sans effet néfaste sur
> PostgreSQL, mais MySQL n'accepte pas `INTEGER` comme type de cast ; utilisez-y `CAST(? AS SIGNED)`.

---

## Regrouper plusieurs écritures dans une transaction

Lorsqu'une seule opération doit écrire dans plusieurs tables, placez-la dans une transaction afin que
**toutes** les écritures réussissent ou qu'**aucune** ne soit effectuée.

Un exemple courant : créer une commande **et** décrémenter le stock de manière atomique.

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
                // Construire les repositories à partir de l'exécuteur transactionnel, pas de $this.
                $products = new PdoProductRepository($db);
                $orders   = new PdoOrderRepository($db);

                // 1. Vérifier et décrémenter le stock de manière atomique.
                $affected = $products->decrementStock($productId, $quantity);
                if ($affected === 0) {
                    throw new OutOfStockException("Product {$productId} is out of stock.");
                }

                // 2. Créer l'enregistrement de la commande.
                return $orders->create($productId, $quantity);

                // Si une exception est levée où que ce soit dans ce bloc, les deux écritures sont annulées.
            },
        );
    }
}
```

> **Le piège de `$db` (à lire une fois).** Le gestionnaire de transactions ouvre sa propre
> connexion et transmet un nouveau `DatabaseQueryExecutorInterface` à votre callback.
> **Utilisez ce paramètre `$db`**, et non `$this->db` ni un `$this->products` injecté au
> préalable. Les repositories construits à partir de `$this->db` opèrent sur une autre
> connexion et vont :
>
> - retourner `null` pour les lignes que la transaction n'a pas encore validées (bug silencieux — `findById` retourne `null` au milieu du callback)
> - écrire des lignes en dehors de la transaction, qu'un rollback n'annulera donc pas
>
> La forme ci-dessus (construire les repositories dans le callback à partir de `$db`) est la
> correction idiomatique. Voir `use-transactions.md` pour la variante qui injecte des factories de
> repository au lieu de les construire sur place.

La méthode `decrementStock` du repository utilise un `UPDATE ... WHERE stock >= ?` atomique pour
éviter les conditions de course :

```php
public function decrementStock(int $productId, int $quantity): int
{
    return $this->db->execute(
        'UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?',
        [$quantity, $productId, $quantity],
    ); // retourne le nombre de lignes affectées ; 0 = stock insuffisant
}
```

> **Pas de `SELECT ... FOR UPDATE` sous SQLite.** SQLite ne prend pas en charge le verrouillage
> pessimiste au niveau des lignes. Un `SELECT ... FOR UPDATE` est accepté par MySQL/PostgreSQL mais
> provoque une erreur de syntaxe sous SQLite. Le pattern `UPDATE ... WHERE` atomique ci-dessus
> est l'alternative multi-bases : seule une ligne dont le stock est suffisant est mise à jour, et le
> nombre de lignes affectées vous indique si vous avez remporté la course.
> Appliquez la même forme aux cas d'usage du type « réclamer un élément parmi N », « réserver un
> créneau » ou « consommer un token ».

### Injecter `DatabaseTransactionManagerInterface`

Enregistrez le cas d'usage dans votre service provider :

```php
$container->bind(
    CreateOrderUseCase::class,
    fn ($c) => new CreateOrderUseCase(
        txManager: $c->get(DatabaseTransactionManagerInterface::class),
    ),
);
```

`DatabaseTransactionManagerInterface` est déjà enregistré par le `DatabaseServiceProvider` du cœur de
NENE2 — il vous suffit de le déclarer comme dépendance du constructeur.

Le cas d'usage ne reçoit **pas** de repositories depuis le conteneur. Les repositories sont construits
dans le callback à partir du paramètre `$db` (voir l'extrait ci-dessus). Si vous avez aussi besoin,
dans la même classe, d'un accès en lecture seule aux repositories en dehors de la portée
transactionnelle, injectez une `RepositoryFactoryInterface` ou construisez au préalable les
repositories à partir de l'exécuteur par défaut ; veillez simplement à garder le chemin transactionnel
et le chemin non transactionnel sur des connexions distinctes.

### Quand utiliser des transactions

| Situation | Utiliser une transaction ? |
|-----------|-----------------|
| Un seul INSERT ou UPDATE | Non — une instruction SQL unique est atomique par défaut |
| INSERT + INSERT (deux tables) | **Oui** — ils doivent réussir ou échouer ensemble |
| INSERT + UPDATE (ex. commande + stock) | **Oui** |
| Requêtes SELECT en lecture seule | Non |
| UPDATE précédé d'un SELECT de validation | **Oui** — évite une condition de course entre la vérification et la mise à jour |

Pour un guide plus approfondi, y compris les tests de rollback, voir [`use-transactions.md`](use-transactions.md).

---

## Étapes suivantes

- Ajouter la documentation OpenAPI pour votre endpoint : voir `docs/development/endpoint-scaffold.md`
- Ajouter des migrations de base de données : voir `docs/development/test-database-strategy.md`
- Consulter, comme référence, l'exemple Note intégré à NENE2 : `src/Example/Note/`
- Pattern d'endpoint PATCH : voir [`implement-patch-endpoint.md`](implement-patch-endpoint.md)
- Les transactions en détail : voir [`use-transactions.md`](use-transactions.md)
- Filtrage dynamique des listes : voir [`dynamic-filter-query.md`](dynamic-filter-query.md)
