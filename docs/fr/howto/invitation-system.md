# How-to : Système d'invitation

> **Référence FT** : FT283 (`NENE2-FT/invitelog`) — Système de codes d'invitation : token hex 32 caractères (entropie 128 bits), validation datetime ISO 8601, cycle de vie du statut pending→used, mapping de statut avec une expression match, liste d'invitations protégée contre l'IDOR, 23 tests / 47 assertions PASS.

Ce guide montre comment construire un système d'invitation sécurisé qui génère des tokens à usage unique donnant accès lorsqu'ils sont utilisés.

## Cas d'usage

Un utilisateur crée un lien d'invitation (token) et le partage. Le destinataire utilise le token pour s'inscrire. Chaque token est à usage unique et limité dans le temps.

## Schéma

```sql
CREATE TABLE IF NOT EXISTS invitations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    token       TEXT    NOT NULL UNIQUE,
    inviter_id  INTEGER NOT NULL,
    invitee_id  INTEGER,
    status      TEXT    NOT NULL DEFAULT 'pending',
    expires_at  TEXT    NOT NULL,
    used_at     TEXT,
    created_at  TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_invitations_token ON invitations (token);
CREATE INDEX IF NOT EXISTS idx_invitations_inviter ON invitations (inviter_id, id DESC);
```

Points clés :
- `token TEXT UNIQUE` — garantit au niveau DB que deux lignes ne partagent jamais le même token
- `invitee_id` est `NULL` jusqu'à l'utilisation
- `status` — `'pending'` | `'used'`
- `used_at` — défini lors de l'utilisation, fournit un horodatage d'audit

## Endpoints

| Méthode | Chemin | Auth | Description |
|---------|--------|------|-------------|
| `POST` | `/invitations` | `X-User-Id` | Créer une invitation |
| `GET` | `/invitations/{token}` | Aucune | Rechercher une invitation par token |
| `POST` | `/invitations/{token}/use` | `X-User-Id` | Utiliser une invitation |
| `GET` | `/users/{userId}/invitations` | `X-User-Id` (soi-même seulement) | Lister les invitations de l'utilisateur |

## Génération du token

```php
/** Token : 32 caractères hex minuscules (16 octets aléatoires = entropie 128 bits) */
public const string TOKEN_PATTERN = '/\A[0-9a-f]{32}\z/';

$token = bin2hex(random_bytes(16));
```

`random_bytes(16)` génère des données aléatoires cryptographiquement sécurisées de 128 bits. La représentation hex fait 32 caractères. C'est comparable à l'entropie d'un UUID v4 (122 bits aléatoires).

## Validation de expires_at

```php
private const string ISO_DATE_PATTERN = '/\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/';

$expiresAt = trim((string) ($body['expires_at'] ?? ''));
if (!preg_match(self::ISO_DATE_PATTERN, $expiresAt)) {
    return $this->problem(422, 'validation-failed', 'expires_at must be ISO 8601 datetime.');
}
```

La regex valide uniquement le format. La gestion du fuseau horaire (UTC vs local) relève de l'application — utiliser un fuseau horaire cohérent (ex. UTC) évite les cas limites.

## Machine à états

```
pending → used (unidirectionnel, irréversible)
```

Seules les invitations `pending` peuvent être utilisées. Une fois utilisée, l'invitation est définitivement consommée.

## Utilisation avec une expression match

```php
$result = $this->repo->use($token, $uid);

return match ($result) {
    'not_found'    => $this->problem(404, 'not-found', 'Invitation not found.'),
    'already_used' => $this->problem(409, 'conflict', 'Invitation already used.'),
    'expired'      => $this->problem(409, 'conflict', 'Invitation has expired.'),
    default        => $this->json(['message' => 'Invitation accepted.']),
};
```

`match` est exhaustif (contrairement à `switch`) : il n'y a pas de fall-through, et une valeur non traitée lève une `UnhandledMatchError` sauf s'il existe une branche `default`. Le repository retourne un code de résultat sous forme de chaîne, que le handler convertit proprement en réponse HTTP.

## Repository — Utilisation

```php
/** @return 'ok'|'not_found'|'already_used'|'expired' */
public function use(string $token, int $inviteeId): string
{
    $inv = $this->findByToken($token);
    if ($inv === null) {
        return 'not_found';
    }
    if ($inv['status'] === 'used') {
        return 'already_used';
    }
    // Vérifier l'expiry
    $now = $this->now();
    if ($inv['expires_at'] < $now) {
        return 'expired';
    }

    // Marquer comme utilisé
    $this->pdo->prepare('UPDATE invitations SET status = \'used\', invitee_id = ?, used_at = ? WHERE token = ?')
        ->execute([$inviteeId, $now, $token]);

    return 'ok';
}
```

La séquence vérification-puis-mise-à-jour peut provoquer une condition de course TOCTOU en cas d'utilisations concurrentes du même token. En production, utiliser une transaction DB, ou exécuter `UPDATE WHERE status = 'pending'` et vérifier le nombre de lignes affectées.

## IDOR — Liste d'invitations

Chaque utilisateur ne peut voir que les invitations qu'il a créées :

```php
$callerUid = $this->uid($req);
if ($callerUid !== $targetUid) {
    return $this->problem(404, 'not-found', 'User not found.');
}
```

Retourne 404 (pas 403) pour ne pas révéler si l'utilisateur cible existe.

## Validation de l'en-tête X-User-Id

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

`ctype_digit()` n'est pas exposé au ReDoS ; `strlen > 18` empêche le débordement d'entier PHP sur les systèmes 64 bits ; `> 0` rejette l'ID utilisateur 0.

---

## Ce qu'il ne faut PAS faire

| Anti-pattern | Risque |
|---|---|
| Utiliser un token court/séquentiel (PIN à 4 chiffres) | Cassable par force brute en quelques millisecondes ; utiliser ≥128 bits aléatoires |
| Stocker le token sans contrainte `UNIQUE` | Avec des tokens en double, on ne sait plus quelle invitation est utilisée |
| Utiliser une comparaison laxiste au lieu de `status === 'pending'` | PHP `'0' == false` ; toujours utiliser `===` strict |
| Pas de validation d'expiration lors de l'utilisation | Les invitations expirées restent utilisables indéfiniment |
| Retourner 403 lors de la vérification IDOR de la liste d'invitations | Révèle que l'utilisateur cible existe ; utiliser 404 pour empêcher l'énumération |
| Utilisation sans transaction | Deux requêtes concurrentes peuvent voir `pending` et réussir toutes les deux — double utilisation |
| Suppression logique (`deleted_at`) au lieu d'une colonne de statut | La colonne de statut est auto-documentée ; `pending`/`used` est plus clair que null/non-null |
| Accepter n'importe quelle chaîne comme `expires_at` | Injection SQL possible si la requête n'est pas paramétrée ; utiliser une requête paramétrée + validation de format |
| Remettre le statut à `pending` pour un token expiré | Permet la réutilisation de tokens déjà expirés |
