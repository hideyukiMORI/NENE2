# How-to : API de catalogue de produits (ATK-01 à ATK-12)

Ce guide présente une API de catalogue de produits avec des opérations d'écriture réservées aux admins, une recherche par mot-clé et une suppression logique — couvrant les vecteurs d'attaque ATK-01 à ATK-10.

## Vue d'ensemble

- Les lectures du catalogue sont publiques ; les écritures (créer, supprimer) nécessitent un accès admin (`X-Admin-Key`).
- Les SKU sont composés de majuscules, de chiffres et de tirets (`/\A[A-Z0-9\-]{1,32}\z/`).
- La suppression logique (`active = 0`) masque les produits sans perdre l'historique.
- La recherche par mot-clé utilise `LIKE` avec une garde de longueur pour empêcher les motifs de recherche démesurés.

## Schéma

```sql
CREATE TABLE IF NOT EXISTS products (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    sku         TEXT    NOT NULL UNIQUE,
    name        TEXT    NOT NULL,
    description TEXT    NOT NULL DEFAULT '',
    price_cents INTEGER NOT NULL,
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  TEXT    NOT NULL
);
```

## ATK-01 : Injection SQL dans le mot-clé de recherche

```php
$kw   = '%' . $keyword . '%';
$stmt = $this->pdo->prepare(
    'SELECT * FROM products WHERE active = 1 AND (name LIKE :kw OR ...) LIMIT :lim OFFSET :off'
);
$stmt->bindValue(':kw', $kw, PDO::PARAM_STR);
```

Le joker `%` fait partie de la valeur littérale passée à une requête paramétrée — aucune interpolation ne se produit.

## ATK-02 : Admin fail-closed

```php
private function isAdmin(ServerRequestInterface $req): bool
{
    if ($this->adminKey === '') {
        return false;
    }
    return hash_equals($this->adminKey, $req->getHeaderLine('X-Admin-Key'));
}
```

Clé admin vide → toujours 403. Mauvaise clé → `hash_equals()` évite les fuites temporelles.

## ATK-03 : Dépassement d'entier dans l'ID de produit

```php
if (!ctype_digit($raw) || strlen($raw) > 18) {
    return null;  // → 404
}
```

Une chaîne d'ID de 20 chiffres dépasse 18 caractères et est rejetée avant tout cast `(int)` ou requête DB.

## ATK-04 : ID négatif

`ctype_digit()` sur `-1` échoue (caractère non numérique) → 404.

## ATK-05 : Prix float

```php
if (!is_int($priceCents) || $priceCents < 0) {
    return $this->problem(422, ...);
}
```

`is_int(9.99)` retourne `false` — les prix flottants sont rejetés.

## ATK-06 : Injection de SKU

La regex de SKU `/\A[A-Z0-9\-]{1,32}\z/` rejette `; DROP TABLE`, les guillemets, les espaces et les minuscules. Seul le format exact est accepté.

## ATK-07 : Injection de joker dans la recherche

`%` dans un mot-clé de recherche est traité comme un joker SQL LIKE — il correspond à tout. C'est intentionnel (les utilisateurs peuvent lister tous les produits). Le motif LIKE est paramétré, donc `%; DROP TABLE products; --` n'est pas exécuté comme SQL :

```sql
WHERE name LIKE '%%; DROP TABLE products; --%'
```

Le résultat est juste une correspondance LIKE plus large, pas une injection.

## ATK-08 : Double suppression

La méthode `delete()` du repository appelle d'abord `findById()` (active=1 uniquement). Pour un produit déjà supprimé (suppression logique), cette méthode retourne null : la deuxième suppression retourne donc 404.

## ATK-09 : SKU trop long

Le quantificateur de regex `{1,32}` rejette les SKU de plus de 32 caractères avant qu'ils n'atteignent la DB.

## ATK-10 : Mauvaise clé admin

La comparaison `hash_equals()` prend toujours le même temps quel que soit le nombre de caractères correspondants.

## Garde de longueur de mot-clé

```php
if ($keyword !== null && strlen($keyword) > 100) {
    return $this->problem(422, 'validation-failed', 'q too long (max 100).');
}
```

Cela empêche un client d'envoyer un motif LIKE de 10 Mo à la base de données.

## Suppression logique

```php
$this->pdo->prepare('UPDATE products SET active = 0 WHERE id = :id')->execute([':id' => $id]);
```

Toutes les lectures incluent `WHERE active = 1`. Les produits supprimés deviennent invisibles sans suppression physique.

## Endpoints

```
POST   /products      Créer un produit (admin uniquement)
GET    /products      Lister/rechercher des produits (public)
GET    /products/{id} Obtenir un produit (public)
DELETE /products/{id} Supprimer un produit (admin uniquement)
```

## Voir aussi

- Source FT212 : `../NENE2-FT/productlog/`
- Connexe : `docs/howto/inventory-management.md` (FT203, stock basé sur SKU)
- Connexe : `docs/howto/session-token-management.md` (FT208, couvre aussi les tests ATK)
