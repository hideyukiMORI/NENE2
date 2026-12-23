# Ajouter la pagination

Ce guide explique comment ajouter la pagination `?limit=` / `?offset=` à un endpoint de collection à l'aide du helper `PaginationQueryParser` de `Nene2\Http`.

## Prérequis

- Un handler de collection fonctionnel (ex. `ListNotesHandler`).
- Le handler retourne une enveloppe JSON avec `items`, `limit` et `offset`.

## Étape 1 — Appeler `PaginationQueryParser::parse()`

Remplacez l'extraction manuelle des paramètres de requête par le parseur. Il valide les valeurs et lève `ValidationException` (→ 422) si elles sont hors plage.

```php
use Nene2\Http\PaginationQueryParser;

public function handle(ServerRequestInterface $request): ResponseInterface
{
    $pagination = PaginationQueryParser::parse($request); // défaut : limit=20, max=100

    $output = $this->useCase->execute(
        new ListWidgetsInput($pagination->limit, $pagination->offset),
    );

    return $this->response->create([
        'items'  => /* mapper $output->items */,
        'limit'  => $output->limit,
        'offset' => $output->offset,
    ]);
}
```

`PaginationQuery` est un DTO readonly avec deux propriétés : `limit: int` et `offset: int`.

## Étape 2 — Personnaliser les limites (facultatif)

Passez `$defaultLimit` et `$maxLimit` pour remplacer les valeurs par défaut (20 et 100) :

```php
$pagination = PaginationQueryParser::parse($request, defaultLimit: 10, maxLimit: 50);
```

| Paramètre | Valeur par défaut | Signification |
|---|---|---|
| `$defaultLimit` | `20` | Utilisé quand `?limit=` est absent |
| `$maxLimit` | `100` | Valeur maximale autorisée ; retourne 422 si dépassée |

## Étape 3 — Gérer l'erreur 422

`PaginationQueryParser::parse()` lève `ValidationException` quand :

- `limit < 1` ou `limit > $maxLimit`
- `offset < 0`

`ErrorHandlerMiddleware` mappe automatiquement `ValidationException` → `422 validation-failed`.
Aucune gestion d'erreur supplémentaire n'est nécessaire dans le handler.

**Exemple de réponse 422 :**

```json
{
  "type": "https://nene2.dev/problems/validation-failed",
  "title": "Validation Failed",
  "status": 422,
  "detail": "The request body contains invalid values.",
  "errors": [
    { "field": "limit", "message": "limit must be between 1 and 100.", "code": "out_of_range" }
  ]
}
```

## Fonctionnement

`PaginationQueryParser::parse()` lit `getQueryParams()` de la requête PSR-7, caste les valeurs en `int`, les valide et retourne un DTO `PaginationQuery`. Les valeurs non numériques sont castées en `0` (comportement du cast `(int)` de PHP) ; un `limit` non numérique est ensuite intercepté par la vérification `limit < 1`.

## Étape 4 — Utiliser `PaginationResponse` pour standardiser l'enveloppe

`PaginationResponse` est un DTO readonly qui construit l'enveloppe de liste standard. Utilisez-le au lieu de construire le tableau à la main :

```php
use Nene2\Http\PaginationResponse;

return $this->response->create(
    (new PaginationResponse(
        items:  array_map(fn ($item) => ['id' => $item->id, 'name' => $item->name], $output->items),
        limit:  $output->limit,
        offset: $output->offset,
    ))->toArray(),
);
```

`toArray()` retourne `['items' => ..., 'limit' => ..., 'offset' => ...]`.

## Étape 5 — Inclure le nombre total d'enregistrements (facultatif)

Passez `total` à `PaginationResponse` quand le repository prend en charge une requête COUNT. Les clients s'en servent pour déterminer la dernière page sans requête supplémentaire :

```php
// Dans le repository :
public function countAll(): int
{
    $rows = $this->query->select('SELECT COUNT(*) AS n FROM widgets', []);
    return (int) ($rows[0]['n'] ?? 0);
}

// Dans le handler :
$total = $this->repository->countAll();

return $this->response->create(
    (new PaginationResponse(
        items:  /* ... */,
        limit:  $output->limit,
        offset: $output->offset,
        total:  $total,
    ))->toArray(),
);
```

La réponse obtenue :

```json
{
    "items":  [ /* ... */ ],
    "limit":  20,
    "offset": 0,
    "total":  42
}
```

Quand `total` est `null` (défaut), la clé est omise de la réponse.

> **Compromis** : `COUNT(*)` ajoute une requête par appel. Omettez `total` si la collection est volumineuse et que le surcoût est
> inacceptable, et demandez aux clients de détecter la dernière page avec `items.length < limit`.

## Étape 6 — Analyser d'autres paramètres de requête avec `QueryStringParser`

Utilisez `QueryStringParser` pour les paramètres de filtrage autres que `limit`/`offset`.

```php
use Nene2\Http\QueryStringParser;

$search = QueryStringParser::string($request, 'search');   // ?string
$page   = QueryStringParser::int($request, 'page');        // ?int
$active = QueryStringParser::bool($request, 'is_active');  // ?bool

// Valeurs multiples séparées par des virgules : ?tags=php,lang → ['php', 'lang']
$tags = QueryStringParser::commaSeparated($request, 'tags'); // list<string>|null

// Clé répétée à la manière de PHP : ?tags[]=php&tags[]=api → ['php', 'api']
$tags = QueryStringParser::array($request, 'tags'); // list<string>|null
```

`commaSeparated()` découpe la valeur au niveau des virgules, supprime les espaces de début et de fin ainsi que les valeurs vides, et retourne
`null` si le paramètre est absent ou si la liste est vide après filtrage.

`array()` gère les clés répétées à la manière de PHP (`?key[]=v1&key[]=v2`). Les implémentations
PSR-7 les analysent en `['key' => ['v1', 'v2']]` dans `getQueryParams()`. Retourne `null` si la clé
est absente ou si la valeur n'est pas un tableau.

## Voir aussi

- `src/Example/Note/ListNotesHandler.php` — implémentation de référence avec `PaginationResponse`
- `src/Example/Tag/ListTagsHandler.php` — deuxième exemple
- `Nene2\Http\PaginationQuery` — DTO readonly pour les paramètres analysés
- `Nene2\Http\PaginationQueryParser` — la classe parseur
- `Nene2\Http\PaginationResponse` — le DTO d'enveloppe de liste
- `Nene2\Http\QueryStringParser` — helpers typés pour les autres paramètres de requête
