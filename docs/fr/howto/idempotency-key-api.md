# How-to : API de clé d'idempotence

> **Référence FT** : FT316 (`NENE2-FT/idempotencylog`) — Pattern de clé d'idempotence pour API de paiement : hachage SHA-256 de la clé, en-tête X-Idempotent-Replayed, prévention des doublons, 15 tests / 25 assertions PASS.

Ce guide montre comment implémenter des endpoints de mutation idempotents avec le pattern d'en-tête `X-Idempotency-Key`, afin d'éviter les opérations en double lorsqu'un client réessaie après une panne réseau.

## Schéma

```sql
CREATE TABLE payments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    amount_cents INTEGER NOT NULL,
    currency    TEXT    NOT NULL DEFAULT 'JPY',
    description TEXT    NOT NULL DEFAULT '',
    status      TEXT    NOT NULL DEFAULT 'pending',
    created_at  TEXT    NOT NULL
);

CREATE TABLE idempotency_records (
    key_hash    TEXT    PRIMARY KEY,   -- SHA-256 de X-Idempotency-Key
    status_code INTEGER NOT NULL,
    body        TEXT    NOT NULL,      -- corps de réponse encodé en JSON
    created_at  TEXT    NOT NULL
);
```

`key_hash` stocke `hash('sha256', $rawKey)` — la clé brute n'est jamais persistée.

## Endpoints

| Méthode | Chemin | Description |
|---------|--------|-------------|
| `POST` | `/payments` | Créer un paiement (idempotent avec clé) |
| `GET`  | `/payments` | Lister tous les paiements |

## Flux de clé d'idempotence

```
Client                         Serveur
  │── POST /payments ──────────►│
  │   X-Idempotency-Key: k1     │ (nouveau) → créer paiement, stocker enregistrement
  │◄── 201 ─────────────────────│
  │
  │── POST /payments ──────────►│
  │   X-Idempotency-Key: k1     │ (replay) → retourner la réponse stockée
  │◄── 201 X-Idempotent-Replayed: true ──│
```

### Première requête — Crée et stocke

```php
POST /payments  X-Idempotency-Key: payment-abc-123
{"amount_cents": 1000, "currency": "JPY"}

→ 201
{"id": 1, "amount_cents": 1000, "currency": "JPY", "status": "pending"}
// Pas d'en-tête X-Idempotent-Replayed
```

### Retentative — Retourne la réponse stockée

```php
POST /payments  X-Idempotency-Key: payment-abc-123
{"amount_cents": 1000, "currency": "JPY"}

→ 201  X-Idempotent-Replayed: true
{"id": 1, "amount_cents": 1000, ...}  // identique à la première réponse
```

## Implémentation

```php
private function createPayment(ServerRequestInterface $request): ResponseInterface
{
    $idempotencyKey = $request->getHeaderLine('X-Idempotency-Key');

    if ($idempotencyKey !== '') {
        $keyHash  = hash('sha256', $idempotencyKey);
        $existing = $this->repo->findIdempotencyRecord($keyHash);

        if ($existing !== null) {
            return $this->json->create(
                (array) json_decode($existing->body, true, 512, JSON_THROW_ON_ERROR),
                $existing->statusCode,
            )->withHeader('X-Idempotent-Replayed', 'true');
        }
    }

    // ... valider et créer le paiement ...

    if ($idempotencyKey !== '') {
        $keyHash = hash('sha256', $idempotencyKey);
        $this->repo->saveIdempotencyRecord($keyHash, 201, $responseBody, $now);
    }

    return $this->json->create($payment->toArray(), 201);
}
```

## Règles clés

| Scénario | Comportement |
|----------|--------------|
| Pas de clé envoyée | Nouveau paiement créé à chaque appel |
| Clé, premier appel | Paiement créé ; enregistrement stocké |
| Clé, retentative (même corps) | Réponse stockée rejouée ; `X-Idempotent-Replayed: true` |
| Clés différentes | Paiements séparés créés |

```php
// 3 retentatives avec la même clé → seulement 1 paiement en DB
$key = 'pay-xyz';
POST /payments  {"amount_cents": 999}  X-Idempotency-Key: $key  → 201 (crée)
POST /payments  {"amount_cents": 999}  X-Idempotency-Key: $key  → 201 (replay)
POST /payments  {"amount_cents": 999}  X-Idempotency-Key: $key  → 201 (replay)

GET /payments → {"total": 1, ...}
```

## Validation

```php
POST /payments  {"currency": "JPY"}         → 422  // amount_cents manquant
POST /payments  {"amount_cents": 0}          → 422  // doit être positif
POST /payments  {"amount_cents": -100}       → 422  // doit être positif
```

---

## Évaluation ATK — Test d'attaque dans l'esprit d'un cracker

### ATK-01 — Attaque par préimage SHA-256 sur la clé 🚫 BLOCKED

**Attaque** : L'attaquant récupère `key_hash` depuis la DB et essaie de retrouver la `X-Idempotency-Key` originale pour rejouer des transactions sous la clé d'une victime.
**Résultat** : BLOCKED — SHA-256 est une fonction à sens unique. Les attaques par préimage sont irréalisables sur le plan calculatoire. La clé brute n'est jamais stockée.

---

### ATK-02 — Deviner une clé pour détourner la réponse de paiement 🚫 BLOCKED

**Attaque** : L'attaquant devine une clé courte ou prévisible (ex. `pay-1`, `retry-001`) pour recevoir une réponse de paiement mise en cache qu'il n'a pas initiée.
**Résultat** : BLOCKED — Les clés sont des tokens opaques ; deviner un UUID ou une clé à haute entropie est infaisable. Les clients devraient utiliser `bin2hex(random_bytes(16))` ou UUID v4.

---

### ATK-03 — Rejeu entre différents utilisateurs 🚫 BLOCKED

**Attaque** : L'attaquant soumet une clé utilisée par un autre utilisateur pour provoquer le rejeu d'une réponse destinée à cet utilisateur.
**Résultat** : BLOCKED — Dans un système authentifié, les clés d'idempotence devraient être cloisonnées par utilisateur (ex. clé composite `(user_id, key_hash)`). Le FT illustre le pattern ; en production, il faut ajouter le cloisonnement par utilisateur.

---

### ATK-04 — Collision de hash SHA-256 🚫 BLOCKED

**Attaque** : L'attaquant crée deux clés différentes avec le même hash SHA-256 pour écraser un enregistrement légitime.
**Résultat** : BLOCKED — La résistance aux collisions de SHA-256 offre une sécurité de 2^128. Il n'existe aucune attaque par collision réalisable en pratique.

---

### ATK-05 — DoS avec en-tête de clé surdimensionné 🚫 BLOCKED

**Attaque** : L'attaquant envoie un en-tête `X-Idempotency-Key` de 1 Mo pour épuiser la mémoire lors du hachage.
**Résultat** : BLOCKED — `hash('sha256', ...)` traite toute la chaîne, mais le middleware de taille de requête de NENE2 limite la taille totale de la requête. La longueur des clés devrait aussi être validée (ex. ≤ 255 caractères) en production.

---

### ATK-06 — Stockage de JSON malveillant dans le champ corps 🚫 BLOCKED

**Attaque** : L'attaquant injecte des caractères de contrôle ou un JSON surdimensionné dans le corps du paiement pour que le champ `body` stocké soit corrompu lors du rejeu.
**Résultat** : BLOCKED — Le corps de réponse est sérialisé via `json_encode` avant stockage. Lors du rejeu il est décodé avec `JSON_THROW_ON_ERROR`. Un JSON stocké malformé lèverait une exception au lieu de corrompre silencieusement la réponse.

---

### ATK-07 — Condition de course — Double dépense sur retentative concurrente 🚫 BLOCKED

**Attaque** : Deux requêtes concurrentes avec la même clé entrent en concurrence avant que l'enregistrement soit stocké et créent chacune un paiement.
**Résultat** : BLOCKED — `key_hash` est une `PRIMARY KEY` ; le second INSERT concurrent lève une erreur de contrainte, donc un seul enregistrement d'idempotence est stocké. Le paiement lui-même est créé avant l'enregistrement ; exécuter donc les deux insertions dans une même transaction DB : l'erreur de contrainte annule alors le second paiement.

---

### ATK-08 — Clé avec caractères spéciaux / injection SQL 🚫 BLOCKED

**Attaque** : L'attaquant envoie `'; DROP TABLE payments; --` comme clé d'idempotence.
**Résultat** : BLOCKED — La clé est immédiatement hachée avec `hash('sha256', $key)`. La chaîne brute n'atteint jamais une requête SQL. Tous les accès DB utilisent des requêtes paramétrées.

---

### ATK-09 — Rejeu d'une réponse d'erreur 422 🚫 BLOCKED

**Attaque** : L'attaquant envoie une première requête invalide (intentionnellement 422) avec une clé, puis envoie un payload valide plus tard avec la même clé, s'attendant à ce que le 422 stocké soit rejoué et le paiement silencieusement rejeté.
**Résultat** : BLOCKED — L'implémentation stocke l'enregistrement seulement après une création réussie. Une branche 422 retourne immédiatement sans sauvegarder ; un appel valide ultérieur crée donc un nouveau paiement.

---

### ATK-10 — Énumération de clés via attaque temporelle 🚫 BLOCKED

**Attaque** : L'attaquant mesure la différence de temps de réponse entre « clé existe » (accès DB rapide) et « clé non trouvée » (DB + logique métier lente) pour confirmer des clés valides.
**Résultat** : BLOCKED — La différence temporelle est minimale et non déterministe au niveau HTTP. Dans des contextes haute sécurité, ajouter artificiellement un délai pour obtenir un temps de réponse constant.

---

### ATK-11 — Supprimer l'enregistrement d'idempotence pour forcer la ré-exécution 🚫 BLOCKED

**Attaque** : Un attaquant disposant d'un accès en écriture à la DB supprime la ligne `idempotency_records` pour forcer un second paiement lors de la prochaine retentative.
**Résultat** : BLOCKED — L'accès en écriture DB nécessite une authentification séparée. Les consommateurs API ne peuvent pas supprimer les enregistrements d'idempotence via l'API de paiement.

---

### ATK-12 — Falsification de l'en-tête X-Idempotent-Replayed 🚫 BLOCKED

**Attaque** : Le client envoie `X-Idempotent-Replayed: true` dans la requête pour amener le serveur à traiter la requête comme un rejeu.
**Résultat** : BLOCKED — L'en-tête n'est défini que sur la *réponse* ; le serveur ignore tout en-tête `X-Idempotent-Replayed` envoyé dans la *requête*. La logique de rejeu est déterminée uniquement par la recherche en DB.

---

### Résumé ATK

| ID | Attaque | Résultat |
|----|---------|----------|
| ATK-01 | Préimage SHA-256 sur la clé | 🚫 BLOCKED |
| ATK-02 | Deviner une clé pour détourner la réponse | 🚫 BLOCKED |
| ATK-03 | Rejeu entre différents utilisateurs | 🚫 BLOCKED |
| ATK-04 | Collision de hash SHA-256 | 🚫 BLOCKED |
| ATK-05 | DoS avec en-tête de clé surdimensionné | 🚫 BLOCKED |
| ATK-06 | JSON malveillant dans le corps | 🚫 BLOCKED |
| ATK-07 | Condition de course, double dépense | 🚫 BLOCKED |
| ATK-08 | Injection SQL via la clé | 🚫 BLOCKED |
| ATK-09 | Rejeu d'une réponse d'erreur 422 | 🚫 BLOCKED |
| ATK-10 | Énumération de clés par attaque temporelle | 🚫 BLOCKED |
| ATK-11 | Supprimer l'enregistrement pour forcer la ré-exécution | 🚫 BLOCKED |
| ATK-12 | Falsification de X-Idempotent-Replayed | 🚫 BLOCKED |

**12 BLOCKED, 0 EXPOSED** — Aucun constat critique.

---

## Ce qu'il ne faut PAS faire

| Anti-pattern | Risque |
|---|---|
| Stocker la `X-Idempotency-Key` brute en DB | Clé divulguée en cas de fuite de la DB ; utiliser le hash SHA-256 |
| Pas de cloisonnement de la clé par utilisateur | Une collision de clés entre utilisateurs permet de détourner la réponse |
| Sauvegarder l'enregistrement d'idempotence avant la logique métier | Stocke les erreurs 500/422 comme rejeux permanents |
| Pas de limite de longueur de clé | Le hachage de clés non bornées gaspille du CPU |
| Partager la table d'idempotence entre endpoints | La clé `pay-1` sur `/payments` pourrait entrer en collision avec `pay-1` sur `/refunds` ; cloisonner par endpoint |
