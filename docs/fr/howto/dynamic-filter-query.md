# How-to : Requête de filtre dynamique (clause WHERE dynamique)

> **Scénarios connexes** : DX Scénario 03, 18, 22, 25, 29, 30, 33, 37, 38, 41, 47, 48 — le howto manquant le plus fréquemment cité sur 50 scénarios DX.

De nombreux endpoints de liste acceptent des paramètres de requête facultatifs qui se traduisent en conditions SQL. Le défi clé : quand un paramètre est absent (`null`), la condition doit être **totalement ignorée** — pas comparée à `NULL` en SQL.

Ce guide montre le pattern canonique utilisé dans les howtos NENE2.

---

## Le pattern principal : tableau `$conditions` + `implode`

```php
public function search(
    ?string $status,
    ?int    $categoryId,
    ?string $keyword,
): array {
    $conditions = ['deleted_at IS NULL'];   // condition requise — toujours incluse
    $bindings   = [];

    if ($status !== null) {
        $conditions[] = 'status = ?';
        $bindings[]   = $status;
    }

    if ($categoryId !== null) {
        $conditions[] = 'category_id = ?';
        $bindings[]   = $categoryId;
    }

    if ($keyword !== null && $keyword !== '') {
        $conditions[] = '(title LIKE ? OR description LIKE ?)';
        $bindings[]   = "%{$keyword}%";
        $bindings[]   = "%{$keyword}%";
    }

    $where = 'WHERE ' . implode(' AND ', $conditions);

    return $this->db->fetchAll(
        "SELECT * FROM products {$where} ORDER BY created_at DESC",
        $bindings,
    );
}
```

**Pourquoi cela fonctionne** :
- `$conditions` a toujours au moins un élément (la condition requise), donc `implode(' AND ', $conditions)` ne produit jamais une chaîne vide.
- Chaque bloc facultatif ajoute à la fois le fragment SQL et sa valeur de binding — ils restent synchronisés.
- Si tous les paramètres facultatifs sont `null`, la requête se réduit à `WHERE deleted_at IS NULL`.

---

## Anti-pattern : `WHERE 1=1`

Une alternative courante consiste à utiliser `WHERE 1=1` comme condition initiale, puis à toujours ajouter `AND` :

```php
// Fonctionne, mais moins clair :
$where = 'WHERE 1=1';
if ($status !== null) {
    $where    .= ' AND status = ?';
    $bindings[] = $status;
}
```

Cela fonctionne aussi. L'approche par tableau `$conditions` est préférée car elle sépare clairement les fragments SQL de leurs bindings et permet de tester plus facilement chaque condition isolément.

---

## Conditions de plage : filtres min/max

Plage de prix, plage de dates, et filtres similaires `>=` / `<=` :

```php
public function searchProperties(
    ?int    $priceMin,
    ?int    $priceMax,
    ?int    $bedroomsMin,
    ?string $dateFrom,
    ?string $dateTo,
): array {
    $conditions = ['status = ?'];
    $bindings   = ['available'];

    if ($priceMin !== null) {
        $conditions[] = 'price_yen >= ?';
        $bindings[]   = $priceMin;
    }

    if ($priceMax !== null) {
        $conditions[] = 'price_yen <= ?';
        $bindings[]   = $priceMax;
    }

    if ($bedroomsMin !== null) {
        $conditions[] = 'bedrooms >= ?';
        $bindings[]   = $bedroomsMin;
    }

    if ($dateFrom !== null) {
        $conditions[] = 'available_from >= ?';
        $bindings[]   = $dateFrom;
    }

    if ($dateTo !== null) {
        $conditions[] = 'available_from <= ?';
        $bindings[]   = $dateTo;
    }

    $where = 'WHERE ' . implode(' AND ', $conditions);

    return $this->db->fetchAll(
        "SELECT * FROM properties {$where} ORDER BY price_yen ASC",
        $bindings,
    );
}
```

Utiliser des conditions `min` et `max` séparées plutôt que `BETWEEN` ; cela permet au client de fournir une seule borne (ex. « prix jusqu'à 5M, pas de limite inférieure »).

---

## Filtre enum / liste blanche

Quand une valeur de paramètre doit provenir d'un ensemble fixe, la valider avant d'ajouter la condition à `$conditions` :

```php
private const VALID_STATUSES = ['draft', 'published', 'archived'];

public function listByStatus(?string $status): array
{
    $conditions = ['deleted_at IS NULL'];
    $bindings   = [];

    if ($status !== null) {
        if (!in_array($status, self::VALID_STATUSES, true)) {
            throw new \InvalidArgumentException("Invalid status: {$status}");
        }
        $conditions[] = 'status = ?';
        $bindings[]   = $status;
    }

    // ...
}
```

**Ne pas** interpoler `$status` directement dans la chaîne SQL même si cela semble sûr.
Toujours utiliser un paramètre de binding (`?`) et laisser PDO gérer l'échappement.

---

## Clause IN : filtre multi-valeurs

Quand le client peut passer plusieurs valeurs (ex. `?category_ids[]=1&category_ids[]=3`) :

```php
public function filterByCategories(array $categoryIds): array
{
    if ($categoryIds === []) {
        return $this->findAll();   // pas de filtre — retourner tout
    }

    $placeholders = implode(',', array_fill(0, count($categoryIds), '?'));

    return $this->db->fetchAll(
        "SELECT * FROM products WHERE category_id IN ({$placeholders}) ORDER BY created_at DESC",
        $categoryIds,
    );
}
```

`array_fill(0, count($categoryIds), '?')` génère le bon nombre de placeholders `?`.
Ne jamais utiliser `implode(',', $categoryIds)` pour construire une chaîne `IN (1,2,3)` — cela ouvre la porte à une injection SQL.

Pour la sémantique AND (éléments qui correspondent à **tous** les tags donnés), voir [`multi-value-tag-filter.md`](multi-value-tag-filter.md).

---

## ORDER BY sûr : interpolation par liste blanche

Les noms de colonnes `ORDER BY` **ne peuvent pas** utiliser de paramètres de binding — ils doivent être interpolés.
Toujours les valider par rapport à une liste blanche :

```php
private const SORT_COLUMNS  = ['name', 'price_yen', 'created_at'];
private const SORT_DIRECTION = ['asc', 'desc'];

public function list(?string $sortBy, ?string $order): array
{
    $col = in_array($sortBy, self::SORT_COLUMNS, true)  ? $sortBy : 'created_at';
    $dir = in_array($order,  self::SORT_DIRECTION, true) ? $order  : 'desc';

    $conditions = ['deleted_at IS NULL'];

    $where = 'WHERE ' . implode(' AND ', $conditions);

    return $this->db->fetchAll(
        "SELECT * FROM products {$where} ORDER BY {$col} {$dir}",
        [],
    );
}
```

Voir [`dynamic-sort-order-injection.md`](dynamic-sort-order-injection.md) pour un traitement complet de la prévention d'injection ORDER BY.

---

## Combiner filtre et pagination

Un pattern courant — filtre dynamique + pagination par curseur ou offset :

```php
public function paginatedSearch(
    ?string $status,
    ?string $keyword,
    int     $limit,
    int     $offset,
): array {
    $conditions = ['deleted_at IS NULL'];
    $bindings   = [];

    if ($status !== null) {
        $conditions[] = 'status = ?';
        $bindings[]   = $status;
    }

    if ($keyword !== null && $keyword !== '') {
        $conditions[] = 'title LIKE ?';
        $bindings[]   = "%{$keyword}%";
    }

    $where = 'WHERE ' . implode(' AND ', $conditions);

    // La requête COUNT réutilise le même WHERE
    $total = (int) ($this->db->fetchOne(
        "SELECT COUNT(*) AS cnt FROM products {$where}",
        $bindings,
    )['cnt'] ?? 0);

    // La requête de données ajoute LIMIT/OFFSET — NE PAS les ajouter à $bindings avant COUNT
    $rows = $this->db->fetchAll(
        "SELECT * FROM products {$where} ORDER BY created_at DESC LIMIT ? OFFSET ?",
        [...$bindings, $limit, $offset],
    );

    return ['total' => $total, 'items' => $rows];
}
```

Construire `$bindings` pour les conditions de filtre en premier, puis les déployer (spread) dans la requête `COUNT` et la requête de données. Ajouter `$limit` et `$offset` uniquement à la requête de données.

---

## Analyse des paramètres de requête facultatifs

Utiliser les helpers `QueryStringParser` pour obtenir des valeurs typées null-safe depuis la requête :

```php
use Nene2\Http\QueryStringParser;

$status     = QueryStringParser::string($request, 'status');     // ?string
$priceMin   = QueryStringParser::int($request, 'price_min');     // ?int
$priceMax   = QueryStringParser::int($request, 'price_max');     // ?int
$keyword    = QueryStringParser::string($request, 'q');          // ?string
$sortBy     = QueryStringParser::string($request, 'sort');       // ?string
$categoryId = QueryStringParser::int($request, 'category_id');   // ?int
```

Tous les helpers retournent `null` quand le paramètre est absent ou ne peut pas être converti vers le type cible. Passer ces valeurs, éventuellement `null`, directement à la méthode du repository — la méthode ignore les conditions où la valeur est `null`.

---

## Pièges courants

| Erreur | Problème | Correction |
|--------|---------|-----------|
| `WHERE status = ?` avec binding `null` | SQLite évalue `status = NULL` → jamais true (devrait être `IS NULL`) | Ignorer la condition quand la valeur est `null` ; utiliser `IS NULL` uniquement quand on veut explicitement des lignes NULL |
| `WHERE 1=1` sans condition requise | Expose toutes les lignes si tous les paramètres facultatifs sont absents et qu'il n'y a pas de filtre tenant/owner | Toujours inclure au moins une condition requise (tenant, owner, deleted_at) |
| Interpoler `$status` directement | Injection SQL | Toujours utiliser le paramètre de binding `?` |
| `IN (implode(',', $ids))` | Injection SQL | Utiliser `array_fill` + placeholders `?` |
| Ajouter `LIMIT`/`OFFSET` à `$bindings` avant `COUNT(*)` | COUNT retourne des résultats incorrects | Construire `$bindings` de filtre en premier ; déployer (spread) dans COUNT, puis ajouter LIMIT/OFFSET pour la requête de données |

---

## Guides associés

- [`multi-value-tag-filter.md`](multi-value-tag-filter.md) — sémantique AND / OR pour les filtres de tags N:M (`HAVING COUNT(DISTINCT)`)
- [`dynamic-sort-order-injection.md`](dynamic-sort-order-injection.md) — ORDER BY sûr avec liste blanche
- [`add-pagination.md`](add-pagination.md) — combinaison avec la pagination offset / curseur
- [`contact-management.md`](contact-management.md) — exemple complet avec filtre LIKE + EXISTS
