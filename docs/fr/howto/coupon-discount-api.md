# How-to : API de codes de réduction (coupons)

> **Référence FT** : FT302 (`NENE2-FT/couponlog`) — API de codes de réduction (coupons) : création réservée aux admins avec `X-Admin-Key` (hash_equals), `CODE_PATTERN` `[A-Z0-9]{4,32}` avec normalisation automatique en majuscules, UNIQUE(coupon_id, user_id) empêche la double utilisation, expiré/épuisé/doublon → 409, 26 tests / 50 assertions PASS.

Ce guide montre comment construire un système de coupons où les admins créent des codes de réduction que les utilisateurs peuvent utiliser, dans le respect des limites d'usage et des dates d'expiration.

## Schéma

```sql
CREATE TABLE IF NOT EXISTS coupons (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    code        TEXT    NOT NULL UNIQUE,
    discount    INTEGER NOT NULL,          -- en centimes, ex. 500 = 5,00€
    max_uses    INTEGER NOT NULL DEFAULT 1,
    used_count  INTEGER NOT NULL DEFAULT 0,
    expires_at  TEXT    NOT NULL,
    created_at  TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS redemptions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    coupon_id   INTEGER NOT NULL,
    user_id     INTEGER NOT NULL,
    redeemed_at TEXT    NOT NULL,
    UNIQUE (coupon_id, user_id),
    FOREIGN KEY (coupon_id) REFERENCES coupons(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_coupons_code ON coupons (code);
```

`UNIQUE(coupon_id, user_id)` empêche le même utilisateur d'utiliser deux fois le même coupon. La contrainte `UNIQUE` sur `code` crée déjà un index pour les recherches par chaîne de code ; `idx_coupons_code` est donc redondant.

## Endpoints

| Méthode | Chemin | Auth | Description |
|---------|--------|------|-------------|
| `POST` | `/coupons` | `X-Admin-Key` | Créer un coupon (admin uniquement) |
| `GET` | `/coupons/{code}` | — | Obtenir les détails d'un coupon |
| `POST` | `/coupons/{code}/redeem` | `X-User-Id` | Utiliser un coupon |
| `GET` | `/coupons/{code}/redemptions` | `X-Admin-Key` | Lister les utilisations (admin uniquement) |

## Authentification admin — hash_equals

```php
private function isAdmin(ServerRequestInterface $req): bool
{
    if ($this->adminKey === '') {
        return false;
    }
    return hash_equals($this->adminKey, $req->getHeaderLine('X-Admin-Key'));
}
```

`hash_equals()` empêche les attaques temporelles par canal auxiliaire sur la comparaison de clé. Si `adminKey` est une chaîne vide (mal configuré), `isAdmin()` retourne false — refus par défaut (fail closed).

## Format du code coupon — CODE_PATTERN

```php
private const string CODE_PATTERN = '/\A[A-Z0-9]{4,32}\z/';
```

- Alphanumérique majuscule uniquement
- 4–32 caractères
- Ancres `\A` / `\z` (correspondance sur toute la chaîne, pas seulement une sous-chaîne)

Les codes reçus sont normalisés en majuscules avant validation :

```php
$code = strtoupper(trim((string) ($body['code'] ?? '')));
if ($code === '') {
    // Générer automatiquement si non fourni
    $code = strtoupper(bin2hex(random_bytes(6)));
}
if (!preg_match(self::CODE_PATTERN, $code)) {
    return $this->problem(422, 'validation-failed', 'code must be 4–32 uppercase alphanumeric chars.');
}
```

Un utilisateur envoyant `"summer50"` obtient le même coupon que `"SUMMER50"` — le système normalise automatiquement en majuscules. `pathCode()` normalise aussi les paramètres de chemin en majuscules, donc `GET /coupons/summer50` et `GET /coupons/SUMMER50` désignent le même coupon.

## Validation de création de coupon

```php
$discount = $body['discount'] ?? null;
if (!is_int($discount) || $discount < 1 || $discount > 10000) {
    return $this->problem(422, 'validation-failed', 'discount must be integer 1–10000 (cents).');
}

$maxUses = $body['max_uses'] ?? 1;
if (!is_int($maxUses) || $maxUses < 1 || $maxUses > 100000) {
    return $this->problem(422, 'validation-failed', 'max_uses must be integer 1–100000.');
}

if (!preg_match(self::ISO_DATE_PATTERN, $expiresAt)) {
    return $this->problem(422, 'validation-failed', 'expires_at must be ISO 8601 datetime.');
}
```

- `discount` : `is_int()` strict — les floats comme `9.99` sont rejetés
- `max_uses` : vaut `1` par défaut si non fourni
- `expires_at` : doit correspondre au préfixe ISO 8601 `\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}`

## Utilisation — Quatre modes d'échec

```php
$result = $this->repo->redeem($code, $uid);

return match ($result) {
    'not_found'        => $this->problem(404, 'not-found', 'Coupon not found.'),
    'expired'          => $this->problem(409, 'conflict', 'Coupon has expired.'),
    'exhausted'        => $this->problem(409, 'conflict', 'Coupon usage limit reached.'),
    'already_redeemed' => $this->problem(409, 'conflict', 'You have already redeemed this coupon.'),
    default            => $this->json(['message' => 'Coupon redeemed successfully.']),
};
```

Tous les échecs liés aux règles métier retournent **409 Conflict** (pas 422). L'expression `match` est exhaustive — la branche par défaut ne s'exécute que lorsque le repository retourne la chaîne de succès `'redeemed'`.

## Validation de l'ID utilisateur

```php
private function uid(ServerRequestInterface $req): ?int
{
    $raw = $req->getHeaderLine('X-User-Id');
    if ($raw === '' || !ctype_digit($raw) || strlen($raw) > 18) {
        return null;
    }
    $id = (int) $raw;
    return $id > 0 ? $id : null;
}
```

- `ctype_digit()` — seules les chaînes composées uniquement de chiffres sont acceptées (pas de `-`, `+`, espaces)
- `strlen > 18` — évite le dépassement d'entier sur PHP 64 bits (`PHP_INT_MAX` fait 19 chiffres)
- `$id > 0` — un ID égal à zéro n'est pas valide

Retourne `null` → 400 Bad Request si l'en-tête est absent ou malformé.

## UNIQUE(coupon_id, user_id) — Une seule utilisation par utilisateur

La contrainte DB empêche la double utilisation au niveau du stockage. L'application vérifie aussi via le repository avant d'insérer, retournant `'already_redeemed'` plutôt que de dépendre d'une exception DB.

Des utilisateurs différents peuvent utiliser le même coupon (jusqu'à `max_uses`). Seule une deuxième utilisation par le même utilisateur est bloquée.

---

## Ce qu'il ne faut PAS faire

| Anti-pattern | Risque |
|---|---|
| `==` ordinaire pour la comparaison de clé admin | Une attaque temporelle révèle la longueur de la clé ou des correspondances partielles |
| `adminKey` vide permet l'accès admin | Clé admin mal configurée = accès ouvert — refuser par défaut (fail closed) |
| Recherche de code sensible à la casse | `"summer50"` et `"SUMMER50"` traités comme des coupons différents |
| `discount` sans `is_int()` | Float `9.99` accepté ; des fractions de centime corrompent le grand livre |
| 422 pour expiré/épuisé | Ce sont des conflits d'état métier, pas des erreurs de validation — utiliser 409 |
| Pas de UNIQUE(coupon_id, user_id) | Une condition de course permet au même utilisateur d'utiliser le coupon deux fois simultanément |
| Pas de borne supérieure sur `max_uses` | Un attaquant crée un coupon avec `max_uses: 999999999` pour une remise effectivement illimitée |
| Omettre la vérification `strlen > N` sur l'ID utilisateur | Les très longues chaînes d'entiers provoquent un dépassement silencieux lors du cast `(int)` |
| Pas d'index sur la colonne `code` | Scan complet de la table à chaque recherche de coupon |
| Retourner la liste des utilisations à un non-admin | Révèle quels ID utilisateur ont utilisé le coupon — atteinte à la confidentialité |
