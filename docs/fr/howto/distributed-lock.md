# How-to : Verrou distribué

> **Référence FT** : FT288 (`NENE2-FT/distlocklog`) — Verrou distribué : contrainte DB UNIQUE(resource), vérification de propriétaire, expiration basée sur TTL, réacquisition des verrous expirés prévue par conception, enum ReleaseResult (Released/NotFound/Forbidden), 403 en cas de non-concordance du propriétaire, 16 tests / 27 assertions PASS.
>
> **Évaluation ATK** : ATK-01 à ATK-12 inclus à la fin de ce document.

Ce guide montre comment implémenter une API de verrou distribué qui empêche les opérations concurrentes sur la même ressource en accordant des verrous à durée limitée (bail).

## Qu'est-ce qu'un verrou distribué ?

Quand plusieurs processus ont besoin d'un accès exclusif à une ressource partagée (ex. un paiement, un fichier, un job de file d'attente), un verrou distribué garantit qu'un seul processus s'exécute à la fois. Les verrous ont un TTL afin d'expirer automatiquement si le détenteur plante.

## Schéma

```sql
CREATE TABLE distributed_locks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    resource    TEXT    NOT NULL UNIQUE,
    owner       TEXT    NOT NULL,
    expires_at  TEXT    NOT NULL,
    acquired_at TEXT    NOT NULL
);
```

`resource TEXT UNIQUE` — une ligne par ressource. L'acquisition insère ou met à jour cette ligne.

## Endpoints

| Méthode | Chemin | Description |
|---------|--------|-------------|
| `POST` | `/locks/{resource}` | Acquérir le verrou |
| `GET` | `/locks/{resource}` | Obtenir le statut du verrou |
| `DELETE` | `/locks/{resource}` | Libérer le verrou |
| `POST` | `/locks/{resource}/renew` | Prolonger le TTL |

## Logique d'acquisition

```php
public function acquire(string $resource, string $owner, string $expiresAt, string $now): ?LockRecord
{
    $existing = $this->findByResource($resource);

    if ($existing === null) {
        // Pas de verrou — INSERT (la contrainte UNIQUE gère les races)
        try {
            $this->executor->execute('INSERT INTO distributed_locks ...', [...]);
        } catch (\RuntimeException) {
            return null;  // Race : un autre processus a inséré en concurrence
        }
        return $this->findByResource($resource);
    }

    if ($existing->isExpired($now) || $existing->owner === $owner) {
        // Expiré → réacquérir (UPDATE remplace l'ancienne ligne)
        // Même propriétaire → réacquérir (prolonger ou reverrouiller)
        $this->executor->execute('UPDATE distributed_locks SET owner = ?, expires_at = ?, acquired_at = ? WHERE resource = ?', ...);
        return $this->findByResource($resource);
    }

    // Détenu par un autre propriétaire, pas expiré → impossible d'acquérir
    return null;
}
```

## Libération avec vérification de propriétaire

```php
$result = $this->repo->release($resource, $owner, $now);

return match ($result) {
    ReleaseResult::Released  => $this->json->create([], 204),
    ReleaseResult::NotFound  => $this->problems->create($request, 'not-found', 'Lock not found.', 404),
    ReleaseResult::Forbidden => $this->problems->create($request, 'forbidden', 'Owner mismatch.', 403),
};
```

Seul le propriétaire du verrou peut le libérer. Mauvais `owner` → 403 Forbidden.

## Enum ReleaseResult

```php
enum ReleaseResult
{
    case Released;   // Verrou trouvé, propriétaire correspondant, ligne supprimée
    case NotFound;   // Verrou introuvable ou déjà expiré
    case Forbidden;  // Verrou trouvé, mais le propriétaire ne correspond pas
}
```

Utiliser un enum (pas des chaînes magiques) garantit une gestion exhaustive dans `match`.

## Réponse d'acquisition

```php
// Succès :
{ "acquired": true, "lock": { "resource": "...", "owner": "...", "expires_at": "...", "acquired_at": "..." } }

// Échec (détenu par un autre) :
{ "acquired": false, "resource": "payment:42" }
```

`acquired: false` n'est pas une erreur — cela signifie « réessayez plus tard. » Pas de statut 4xx ; l'appelant devrait réessayer.

---

## Évaluation ATK — Test d'attaque dans l'esprit d'un cracker

### ATK-01 — Acquérir un verrou détenu par un autre propriétaire 🚫 BLOCKED

**Attaque** : L'attaquant essaie d'acquérir `locks/payment:42` pendant qu'un autre processus le détient.
**Résultat** : BLOCKED — le repository vérifie `existing.owner === $caller_owner`. Propriétaire différent + pas expiré → retourne `null` → `{ acquired: false }`. Pas d'erreur, pas de crash — l'attaquant n'obtient tout simplement pas le verrou.

---

### ATK-02 — Libérer un verrou appartenant à un autre 🚫 BLOCKED

**Attaque** : L'attaquant envoie `DELETE /locks/payment:42` avec `{ "owner": "attacker" }` pour libérer de force un verrou.
**Résultat** : BLOCKED — le repository vérifie `lock.owner === $body_owner`. Non-concordance → `ReleaseResult::Forbidden` → 403.

---

### ATK-03 — Voler le verrou après expiration 🚫 BLOCKED (par conception)

**Attaque** : L'attaquant attend l'expiration du verrou, puis l'acquiert.
**Résultat** : BLOCKED (par conception) — les verrous expirés peuvent être réacquis par n'importe quel propriétaire. C'est le comportement prévu : c'est par l'expiration basée sur le TTL que les détenteurs plantés perdent leurs verrous. Réduire le risque d'attaques basées sur le TTL nécessite une coordination (renouvellement par heartbeat).

---

### ATK-04 — Renouveler un verrou appartenant à un autre 🚫 BLOCKED

**Attaque** : L'attaquant envoie `POST /locks/payment:42/renew` avec `{ "owner": "attacker", "ttl_seconds": 3600 }`.
**Résultat** : BLOCKED — le renouvellement vérifie `lock.owner === $body_owner`. Non-concordance → 403 Forbidden.

---

### ATK-05 — TTL zéro ou négatif pour créer un verrou déjà expiré 🚫 BLOCKED

**Attaque** : Envoyer `{ "ttl_seconds": 0 }` ou `{ "ttl_seconds": -100 }` pour créer un verrou qui expire instantanément.
**Résultat** : BLOCKED — `if ($ttlSeconds === null || $ttlSeconds < 1)` → erreur de validation 422.

---

### ATK-06 — Injection SQL via le paramètre de chemin resource 🚫 BLOCKED

**Attaque** : Utiliser `locks/resource'; DROP TABLE distributed_locks; --` comme nom de ressource.
**Résultat** : BLOCKED — toutes les requêtes utilisent des instructions paramétrées (`WHERE resource = ?`). La chaîne injectée est traitée comme un identifiant de ressource littéral.

---

### ATK-07 — Propriétaire vide pour contourner la vérification de propriété 🚫 BLOCKED

**Attaque** : Envoyer `{ "owner": "" }` ou `{ "owner": "   " }` pour libérer ou renouveler sans propriété valide.
**Résultat** : BLOCKED — `$owner = trim(...); if ($owner === '')` → erreur de validation 422.

---

### ATK-08 — TTL non entier pour contourner la validation de type 🚫 BLOCKED

**Attaque** : Envoyer `{ "ttl_seconds": "3600" }` (chaîne) ou `{ "ttl_seconds": 60.5 }` (float).
**Résultat** : BLOCKED — `is_int($body['ttl_seconds'])` rejette les chaînes et les floats. Seul le type entier JSON est accepté.

---

### ATK-09 — Acquérir plusieurs fois avec le même propriétaire ✅ ALLOWED (par conception)

**Attaque** : Le même propriétaire réacquiert un verrou qu'il détient pour le prolonger sans utiliser `/renew`.
**Résultat** : ALLOWED (par conception) — `$existing->owner === $owner` → UPDATE (réacquisition/prolongation). La réacquisition par le même propriétaire est idempotente et sûre ; elle met à jour `expires_at` et `acquired_at`.

---

### ATK-10 — Condition de course : deux propriétaires acquièrent en concurrence 🚫 BLOCKED

**Attaque** : Deux processus voient tous les deux qu'il n'y a pas de verrou et tentent simultanément un INSERT.
**Résultat** : BLOCKED — la contrainte `UNIQUE(resource)` garantit qu'un seul INSERT réussit. Le perdant capture `\RuntimeException` et retourne `null` → `{ acquired: false }`. Un seul propriétaire gagne.

---

### ATK-11 — GET d'un verrou inexistant ou expiré 🚫 BLOCKED

**Attaque** : Appeler `GET /locks/nonexistent` ou attendre l'expiration du verrou puis appeler GET.
**Résultat** : BLOCKED — `if ($lock === null || $lock->isExpired($now)) return 404`. Les verrous expirés retournent 404 (pas les données du verrou périmé).

---

### ATK-12 — Nom de ressource extrêmement long pour causer un DoS ⚠️ PARTIALLY BLOCKED (note de conception)

**Attaque** : Envoyer une chaîne de 10 Mo comme paramètre de chemin `{resource}`.
**Résultat** : PARTIALLY BLOCKED — la ressource provient du chemin de l'URL ; sa longueur est donc plafonnée par la limite de longueur d'URL du serveur web (généralement 8 Ko). Pas de validation explicite de longueur au niveau applicatif dans ce FT. En production, ajouter `if (strlen($resource) > 255)` → 422. La DB stocke tout ce que l'application lui transmet.

---

### Résumé ATK

| ID | Attaque | Résultat |
|----|--------|--------|
| ATK-01 | Acquérir le verrou détenu par un autre | 🚫 BLOCKED |
| ATK-02 | Libérer le verrou appartenant à un autre | 🚫 BLOCKED |
| ATK-03 | Voler le verrou après expiration TTL | 🚫 BLOCKED (par conception) |
| ATK-04 | Renouveler le verrou appartenant à un autre | 🚫 BLOCKED |
| ATK-05 | TTL zéro/négatif | 🚫 BLOCKED |
| ATK-06 | Injection SQL via chemin resource | 🚫 BLOCKED |
| ATK-07 | Contournement par propriétaire vide | 🚫 BLOCKED |
| ATK-08 | Contournement de la vérification de type par un TTL non entier | 🚫 BLOCKED |
| ATK-09 | Réacquisition par le même propriétaire | ✅ ALLOWED (par conception) |
| ATK-10 | Condition de course lors d'acquisitions concurrentes | 🚫 BLOCKED |
| ATK-11 | GET d'un verrou expiré/inexistant | 🚫 BLOCKED |
| ATK-12 | Nom de ressource extrêmement long | ⚠️ DESIGN NOTE |

**10 BLOCKED, 1 ALLOWED (par conception), 1 DESIGN NOTE, 0 EXPOSED**
La vérification de propriétaire, la protection `UNIQUE(resource)` contre les conditions de course, la validation TTL et les requêtes paramétrées bloquent tous les vecteurs d'attaque critiques.

---

## Ce qu'il ne faut PAS faire

| Anti-pattern | Risque |
|---|---|
| Pas de contrainte `UNIQUE(resource)` | Condition de course : deux propriétaires acquièrent tous les deux le verrou ; vulnérabilité TOCTOU |
| Libération sans vérification de propriétaire | N'importe quel processus peut libérer n'importe quel verrou ; aucune garantie d'exclusivité |
| Pas de TTL sur les verrous | Le verrou d'un détenteur planté persiste indéfiniment ; deadlock système |
| Accepter un TTL de 0 ou négatif | Le verrou est déjà expiré à la création ; immédiatement réacquérable |
| Retourner 404 en cas de non-concordance du propriétaire (libération) | L'appelant ne peut pas distinguer « le verrou n'existe pas » de « mauvais propriétaire » ; utiliser 403 |
| Accepter chaîne/float comme TTL | `"3600"` semble valide mais `is_int` échoue ; une vérification stricte du type prévient les bugs subtils |
| Stocker le propriétaire sans validation | Un propriétaire vide contourne la vérification de propriété ; toujours vérifier que le propriétaire n'est pas vide |
| Pas de limite de longueur sur resource | La limite de chemin du serveur web est le seul garde-fou ; ajouter une validation explicite |
| Renouveler les verrous expirés | Un verrou expiré n'appartient à personne ; réacquérir plutôt que renouveler |
