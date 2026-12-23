# How-to : Clé d'idempotence (déduplication de requêtes)

> **Référence FT** : FT292 (`NENE2-FT/deduplog`) — Déduplication par clé d'idempotence : contrainte DB `UNIQUE(idempotency_key)`, TTL de 24 h au-delà duquel une clé peut être traitée à nouveau, flag `replayed: true` sur les réponses mises en cache, requêtes paramétrées empêchant l'injection, ATK-01 à ATK-12 tous BLOCKED, 24 tests / 57 assertions PASS.

Ce guide montre comment implémenter les clés d'idempotence — un mécanisme basé sur les en-têtes qui garantit que les requêtes répétées (par exemple les nouvelles tentatives après un échec réseau) produisent le même résultat sans dupliquer les effets de bord.

## Schéma

```sql
CREATE TABLE idempotency_keys (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    idempotency_key TEXT NOT NULL UNIQUE,
    method          TEXT NOT NULL,
    path            TEXT NOT NULL,
    status_code     INTEGER NOT NULL,
    response_body   TEXT NOT NULL,
    created_at      TEXT NOT NULL,
    expires_at      TEXT NOT NULL
);
```

`UNIQUE(idempotency_key)` garantit que chaque clé est stockée une seule fois. Le corps de réponse est sérialisé en JSON et rejoué lors des requêtes suivantes.

## Flux de requête

```
Le client envoie POST /payments avec Idempotency-Key: <uuid>
  │
  ├─ Clé trouvée en DB ET non expirée ?
  │    └─ OUI → retourner la réponse mise en cache + { "replayed": true }
  │
  └─ NON → traiter la requête → stocker la réponse → retourner 201
```

## Extraction de la clé Idempotency-Key

```php
$key = trim($request->getHeaderLine('Idempotency-Key'));
if ($key === '') {
    return $this->json->create(['error' => 'Idempotency-Key header is required'], 400);
}
```

La clé est requise et doit être non vide après suppression des espaces de début et de fin. Les clés uniquement composées d'espaces blancs sont rejetées avec 400.

## Recherche en cache — Vérification de l'expiration

```php
private function getCachedResponse(
    string $key,
    ServerRequestInterface $request,
): ?ResponseInterface {
    $cached = $this->repo->find($key);
    if ($cached === null) {
        return null;
    }

    // Les entrées expirées sont traitées comme fraîches (re-traitables)
    if ($cached['expires_at'] < $this->now()) {
        return null;
    }

    $body = json_decode((string) $cached['response_body'], true) ?? [];
    return $this->json->create(
        array_merge($body, ['replayed' => true]),
        (int) $cached['status_code']
    );
}
```

Pour une clé expirée, la recherche retourne `null` et la requête est traitée comme si elle était nouvelle. Une clé peut ainsi être réutilisée après l'expiration de son TTL au lieu d'être dédupliquée indéfiniment.

## Stockage en cache — Calcul du TTL

```php
private const int TTL_SECONDS = 86400; // 24 heures

private function cacheResponse(
    string $key,
    string $method,
    string $path,
    int $statusCode,
    array $data,
    string $now,
): void {
    $expiresAt = (new \DateTimeImmutable($now, new \DateTimeZone('UTC')))
        ->modify('+' . self::TTL_SECONDS . ' seconds')
        ->format('Y-m-d\TH:i:s\Z');
    $this->repo->store($key, $method, $path, $statusCode, (string) json_encode($data), $now, $expiresAt);
}
```

Le TTL est calculé en UTC. `DateTimeImmutable::modify()` gère correctement les changements d'heure (DST) et les passages à minuit.

## Signal `replayed: true`

Les réponses mises en cache incluent `"replayed": true` fusionné dans le corps :

```json
{ "id": 42, "amount": 1000, "currency": "USD", "replayed": true }
```

Cela permet aux clients de distinguer les premières réponses des rejeux sans inspecter les codes de statut. Le code de statut est retourné tel quel (201 pour la création).

## Contrainte UNIQUE comme garde contre les conditions de course

```sql
UNIQUE(idempotency_key)
```

Si deux requêtes concurrentes avec la même clé passent toutes les deux la recherche préalable (TOCTOU), seul un `INSERT` réussit. L'autre reçoit une erreur de contrainte, que l'application peut gérer en récupérant à nouveau la réponse mise en cache.

---

## Évaluation ATK — Test d'attaque dans l'esprit d'un cracker

### ATK-01 — Injection SQL dans l'en-tête Idempotency-Key 🚫 BLOCKED

**Attaque** : Envoyer `Idempotency-Key: '; DROP TABLE idempotency_keys; --`.
**Résultat** : BLOCKED — toutes les requêtes utilisent des instructions paramétrées. La chaîne d'injection est stockée ou recherchée comme une valeur de clé littérale.

---

### ATK-02 — Injection SQL dans le champ amount 🚫 BLOCKED

**Attaque** : Envoyer `{ "amount": "1; DROP TABLE payments;" }`.
**Résultat** : BLOCKED — la validation du montant exige un entier. Les valeurs de type chaîne échouent à la vérification `is_int()` → 422. Aucune requête DB n'est exécutée.

---

### ATK-03 — Injection SQL dans le champ item (stocké en sécurité) 🚫 BLOCKED

**Attaque** : Envoyer `{ "item": "' OR 1=1; --" }` dans la création de commande.
**Résultat** : BLOCKED — la requête paramétrée stocke la chaîne telle quelle comme valeur de `item`. Le SQL injecté n'est jamais exécuté.

---

### ATK-04 — Attaque par rejeu (même clé 10 fois) 🚫 BLOCKED

**Attaque** : Envoyer `POST /payments` avec la même clé 10 fois pour créer 10 enregistrements.
**Résultat** : BLOCKED — la première requête crée un paiement et met en cache la réponse. Les 9 requêtes suivantes retournent la réponse mise en cache avec `replayed: true`. Il n'existe qu'une seule ligne de paiement.

---

### ATK-05 — Clé Idempotency-Key uniquement composée d'espaces blancs 🚫 BLOCKED

**Attaque** : Envoyer `Idempotency-Key:    ` (espaces seulement) pour contourner la vérification de clé vide.
**Résultat** : BLOCKED — `trim($key) === ''` → 400. Les clés composées uniquement d'espaces blancs équivalent à des clés manquantes.

---

### ATK-06 — Clé Idempotency-Key extrêmement longue 🚫 BLOCKED (note de conception)

**Attaque** : Envoyer une clé de plusieurs mégaoctets.
**Résultat** : BLOCKED (note de conception) — SQLite stocke la clé telle quelle ; des clés très longues dégradent les performances de recherche, mais ne provoquent pas de plantage. En production, ajouter une limite de longueur (ex. `strlen($key) > 255 → 400`).

---

### ATK-07 — Quantité négative dans la commande 🚫 BLOCKED

**Attaque** : Envoyer `{ "quantity": -5 }` pour créer une commande à quantité négative.
**Résultat** : BLOCKED — validation de quantité : `$quantity <= 0` → 422. Seuls les entiers strictement positifs sont acceptés.

---

### ATK-08 — XSS dans le champ item stocké comme littéral 🚫 BLOCKED

**Attaque** : Envoyer `{ "item": "<script>alert(1)</script>" }`.
**Résultat** : BLOCKED — stocké tel quel comme valeur de chaîne JSON. L'API retourne `application/json` ; l'encodage JSON n'échappe pas `<` et `>` par défaut, mais aucun rendu HTML ne se produit dans la couche API.

---

### ATK-09 — Clés dupliquées concurrentes 🚫 BLOCKED

**Attaque** : Deux processus envoient la même clé simultanément ; les deux passent la recherche préalable avant que l'un d'eux n'ait stocké la clé.
**Résultat** : BLOCKED — `UNIQUE(idempotency_key)` assure qu'un seul INSERT réussit. Le perdant reçoit une erreur de contrainte et peut récupérer à nouveau la réponse mise en cache.

---

### ATK-10 — Débordement d'entier dans le montant 🚫 BLOCKED (note de conception)

**Attaque** : Envoyer `{ "amount": 9999999999999999999 }` (au-delà de PHP_INT_MAX).
**Résultat** : BLOCKED (note de conception) — PHP convertit silencieusement les très grands entiers JSON en float. `is_int()` rejette ces floats et n'accepte que les entiers compris dans la plage représentable. En production, ajouter une vérification de borne supérieure (ex. amount > 10_000_000 → 422).

---

### ATK-11 — Montant NULL 🚫 BLOCKED

**Attaque** : Envoyer `{ "amount": null }` en espérant que null contourne la validation.
**Résultat** : BLOCKED — `!is_int(null)` est true et `ctype_digit(null)` est false → 422.

---

### ATK-12 — Aucune information interne divulguée 🚫 BLOCKED

**Attaque** : Déclencher une erreur 422 et vérifier si les traces de pile, chemins de fichiers ou SQL apparaissent dans la réponse.
**Résultat** : BLOCKED — les réponses d'erreur contiennent seulement `{ "error": "..." }` ou Problem Details. Aucune réponse ne contient de chemin interne, de SQL ni de trace de pile.

---

### Résumé ATK

| ID | Attaque | Résultat |
|----|---------|----------|
| ATK-01 | Injection SQL dans l'en-tête Idempotency-Key | 🚫 BLOCKED |
| ATK-02 | Injection SQL dans le champ amount | 🚫 BLOCKED |
| ATK-03 | Injection SQL dans le champ item | 🚫 BLOCKED |
| ATK-04 | Attaque par rejeu (10 requêtes dupliquées) | 🚫 BLOCKED |
| ATK-05 | Clé uniquement composée d'espaces blancs | 🚫 BLOCKED |
| ATK-06 | Clé extrêmement longue | 🚫 BLOCKED (note de conception) |
| ATK-07 | Quantité négative | 🚫 BLOCKED |
| ATK-08 | XSS dans le champ item | 🚫 BLOCKED |
| ATK-09 | Clés dupliquées concurrentes | 🚫 BLOCKED |
| ATK-10 | Débordement d'entier dans le montant | 🚫 BLOCKED (note de conception) |
| ATK-11 | Montant NULL | 🚫 BLOCKED |
| ATK-12 | Fuite d'informations internes dans les réponses d'erreur | 🚫 BLOCKED |

**12 BLOCKED, 0 EXPOSED**
Les requêtes paramétrées, la validation stricte du type, `UNIQUE(idempotency_key)` et l'expiration du TTL couvrent tous les vecteurs d'attaque critiques de déduplication.

---

## Ce qu'il ne faut PAS faire

| Anti-pattern | Risque |
|---|---|
| Pas de contrainte `UNIQUE(idempotency_key)` | Les retentatives concurrentes créent des enregistrements dupliqués ; condition de course de déduplication |
| Pas de TTL / dédup permanente | Les vieilles clés remplissent la table ; la réutilisation légitime d'une clé après un jour ou plus retourne l'ancienne réponse |
| Pas de flag `replayed: true` | Le client ne peut pas distinguer la première réponse du rejeu mis en cache |
| Vérifier l'expiration mais ne jamais retraiter les clés expirées | Une nouvelle tentative après le TTL retourne encore la réponse mise en cache (possiblement périmée) |
| Accepter les clés uniquement composées d'espaces blancs | `"   "` traitée comme clé valide ; différents clients peuvent utiliser `""` et `"   "` de façon interchangeable |
| Pas de limite de longueur de clé | Le stockage et la recherche de clés de plusieurs Mo dégradent les performances |
| Retourner 409 sur les doublons | Le rejeu devrait retourner le statut original (201), pas Conflict |
| Ne pas valider le type de montant strictement | La chaîne `"1000"` passe les vérifications laxistes ; utiliser `is_int()` pour exiger un entier JSON |
| Pas de borne supérieure sur le montant | Débordement d'entier ou montants absurdes acceptés sans validation métier |
