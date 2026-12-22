# How-to : Gestion des tokens d'accès avec NENE2

Ce guide explique comment construire un système de tokens d'accès personnels (PAT) — les utilisateurs émettent, listent et révoquent leurs propres tokens API, chacun avec un scope (`read`/`write`/`admin`). Les tokens ne sont jamais stockés en clair ; seul leur hash SHA-256 est conservé.

**Field Trial** : FT136  
**Version NENE2** : ^1.5  
**Sujets couverts** : hachage de tokens, enums de scope, contrôle de la propriété, gestion des tokens déjà révoqués, endpoint de vérification

---

## Ce que nous construisons

- `POST /users/{id}/tokens` — émettre un token (propriétaire uniquement, retourne le token brut une seule fois)
- `GET /users/{id}/tokens` — lister les tokens (propriétaire uniquement, pas de token brut dans la réponse)
- `DELETE /users/{id}/tokens/{tokenId}` — révoquer un token (propriétaire uniquement, 409 si déjà révoqué)
- `POST /tokens/verify` — vérifier un token brut (retourne valide/invalide + scope)

---

## Schéma de base de données

```sql
CREATE TABLE tokens (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    token_hash TEXT    NOT NULL UNIQUE,
    scope      TEXT    NOT NULL DEFAULT 'read',
    label      TEXT    NOT NULL DEFAULT '',
    created_at TEXT    NOT NULL,
    revoked_at TEXT,
    FOREIGN KEY (user_id) REFERENCES users(id),
    CHECK (scope IN ('read', 'write', 'admin'))
);
```

- `token_hash` — SHA-256 du token brut ; ne jamais stocker le token brut
- `revoked_at` — horodatage nullable ; `NULL` = actif, non-null = révoqué
- `CHECK (scope IN (...))` — contrainte de scope au niveau de la base de données, à titre de défense en profondeur

---

## Enum de scope de token

```php
enum TokenScope: string
{
    case Read  = 'read';
    case Write = 'write';
    case Admin = 'admin';
}
```

`TokenScope::tryFrom($value)` retourne `null` pour les scopes inconnus — utilisez cette méthode pour valider l'entrée avant de la stocker.

---

## Émission de tokens

```php
public function issueToken(int $userId, TokenScope $scope, string $label, string $now): string
{
    $raw  = bin2hex(random_bytes(32)); // chaîne hexadécimale de 64 caractères
    $hash = hash('sha256', $raw);

    $this->executor->execute(
        'INSERT INTO tokens (user_id, token_hash, scope, label, created_at) VALUES (?, ?, ?, ?, ?)',
        [$userId, $hash, $scope->value, $label, $now],
    );

    return $raw; // retourné une fois, jamais stocké
}
```

Le token brut est retourné à l'appelant exactement une fois. Ensuite, seul le hash subsiste dans la base de données — il n'y a aucun moyen de récupérer le token brut.

---

## Vérification des tokens

```php
public function verifyToken(string $rawToken): ?array
{
    $hash = hash('sha256', $rawToken);
    $row  = $this->executor->fetchOne(
        'SELECT id, user_id, scope, revoked_at FROM tokens WHERE token_hash = ?',
        [$hash],
    );

    if ($row === null) {
        return null;
    }

    $arr = (array) $row;

    return [
        'valid'   => !isset($arr['revoked_at']),
        'user_id' => isset($arr['user_id']) ? (int) $arr['user_id'] : 0,
        'scope'   => isset($arr['scope']) && is_string($arr['scope']) ? $arr['scope'] : 'read',
    ];
}
```

**Pourquoi `!isset($arr['revoked_at'])` et pas `=== null` ?** Une fois que `isset()` a retourné true, PHPStan élimine `null` du type — une comparaison avec `null` déclencherait l'erreur `identical.alwaysFalse`. Utilisez `isset()` seul pour vérifier la valeur null.

L'endpoint de vérification retourne toujours 200 avec `{ "valid": false }` pour les tokens inconnus ou révoqués — jamais 404. Cela empêche l'énumération de tokens.

---

## Contrôle de la propriété

Chaque endpoint propre à un utilisateur vérifie que l'acteur authentifié correspond au propriétaire de la ressource :

```php
$actorId = $this->resolveActorId($request); // depuis l'en-tête X-User-Id

if ($actorId !== $userId) {
    return $this->responseFactory->create(['error' => 'forbidden'], 403);
}
```

Pour la révocation, il y a une deuxième vérification de propriété sur le token lui-même :

```php
$token = $this->repo->findTokenById($tokenId);

if ($token['user_id'] !== $userId) {
    return $this->responseFactory->create(['error' => 'forbidden'], 403);
}
```

Cela empêche ATK-04, où Bob passe par son propre chemin utilisateur pour tenter de révoquer le token d'Alice en indiquant l'ID de ce token.

---

## Révocation — 409 pour les tokens déjà révoqués

```php
public function revokeToken(int $tokenId, string $now): bool
{
    $count = $this->executor->execute(
        'UPDATE tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL',
        [$now, $tokenId],
    );

    return $count > 0;
}
```

Grâce à la condition `WHERE revoked_at IS NULL`, l'UPDATE est sans effet si le token est déjà révoqué. Lorsque `$count === 0`, la méthode retourne `false`, que le gestionnaire traduit en 409 Conflict.

---

## Lister les tokens — ne jamais inclure le token brut

La réponse de la liste inclut `id`, `scope`, `label`, `created_at`, `revoked` (bool). Le token brut n'est jamais retourné après l'appel d'émission initial.

---

## Piège PHPStan level 8 : isset + comparaison null

```php
// INCORRECT — PHPStan signale `notIdentical.alwaysTrue`
'revoked' => isset($arr['revoked_at']) && $arr['revoked_at'] !== null,

// CORRECT — isset() implique déjà non-null
'revoked' => isset($arr['revoked_at']),

// INCORRECT — PHPStan signale `identical.alwaysFalse`
'valid' => !isset($arr['revoked_at']) || $arr['revoked_at'] === null,

// CORRECT
'valid' => !isset($arr['revoked_at']),
```

---

## Résultats des tests d'attaque de type cracker (FT136)

| Attaque | Attendu | Résultat |
|--------|----------|--------|
| ATK-01 : Émettre un token pour un autre utilisateur (IDOR) | 403 | Pass |
| ATK-02 : Lister les tokens d'un autre utilisateur (IDOR) | 403 | Pass |
| ATK-03 : Révoquer le token d'un autre utilisateur via le chemin de cet utilisateur | 403 | Pass |
| ATK-04 : Révoquer le token d'un autre utilisateur via son propre chemin | 403 | Pass |
| ATK-05 : Scope invalide (`superuser`) | 422 | Pass |
| ATK-06 : Utiliser un token révoqué pour la vérification | valid=false | Pass |
| ATK-07 : Deviner un token aléatoire par force brute | valid=false | Pass |
| ATK-08 : Injection SQL dans le corps de vérification | valid=false | Pass |
| ATK-09 : X-User-Id non numérique (`admin`) | pas 201 | Pass |
| ATK-10 : ID utilisateur négatif | 404 | Pass |
| ATK-11 : Chaîne de scope de 10 Ko | 422 | Pass |
| ATK-12 : Token vide ou composé uniquement d'espaces | 422 | Pass |

Les 12 tests d'attaque passent.

---

## Pièges courants

| Piège | Correction |
|---------|-----|
| `isset($x) && $x !== null` | Utilisez `isset($x)` seul — PHPStan level 8 rejette la vérification redondante |
| Stocker le token brut en base de données | Stocker uniquement `hash('sha256', $raw)` |
| Retourner le token brut dans la réponse de la liste | Ne retourner le token brut que dans la réponse d'émission |
| Ne pas vérifier la propriété du token à la révocation | Vérifier `token['user_id'] === userId` après avoir trouvé le token |
| Retourner 404 pour un token invalide dans la vérification | Toujours retourner 200 avec `valid: false` — empêche l'énumération |
