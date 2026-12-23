# How-to : API de réservation et de disponibilité

> **Référence FT** : FT336 (`NENE2-FT/reservelog`) — Système de réservation de ressources avec détection de chevauchement par intervalle semi-ouvert, requête de disponibilité tenant compte des statuts, sémantique d'annulation puis de nouvelle réservation, et évaluation d'attaques ATK dans l'esprit d'un cracker, 17 tests / 24 assertions PASS.

Ce guide montre comment construire une API de réservation sans état où les réservations ont un cycle de vie (`active` → `cancelled`) et la vue de disponibilité filtre par plage de dates et statut.

## Schéma

```sql
CREATE TABLE resources (
    id   INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT    NOT NULL UNIQUE
);

CREATE TABLE reservations (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    resource_id INTEGER NOT NULL REFERENCES resources(id),
    booker      TEXT    NOT NULL,  -- identifiant opaque (nom, email, chaîne user_id)
    starts_at   TEXT    NOT NULL,
    ends_at     TEXT    NOT NULL,
    status      TEXT    NOT NULL DEFAULT 'active',  -- 'active' | 'cancelled'
    created_at  TEXT    NOT NULL
);
```

`status` indique si une réservation est active ou annulée. Seules les réservations `active` bloquent les futures réservations.

## Endpoints

| Méthode | Chemin | Description |
|---------|--------|-------------|
| `POST` | `/resources` | Créer une ressource |
| `POST` | `/reservations` | Réserver un créneau |
| `GET` | `/reservations/{id}` | Obtenir les détails d'une réservation |
| `DELETE` | `/reservations/{id}` | Annuler une réservation |
| `GET` | `/resources/{id}/availability` | Lister les réservations actives dans une plage |

## Créer une ressource

```php
POST /resources
{"name": "Salle de conférence"}
→ 201  {"id": 1, "name": "Salle de conférence"}

POST /resources  {}
→ 422  // nom requis

// Même nom une seconde fois : le Field Trial n'intercepte pas la violation UNIQUE
POST /resources  {"name": "Salle de conférence"}
→ 500  // à intercepter dans votre propre API pour retourner 409
```

## Réserver un créneau

```php
POST /reservations
{
  "resource_id": 1,
  "booker": "alice",
  "starts_at": "2026-06-01 09:00:00",
  "ends_at": "2026-06-01 10:00:00"
}
→ 201  {"id": 1, "booker": "alice", "status": "active", ...}
```

### Validation

```php
// ends_at avant starts_at
→ 422

// starts_at == ends_at (durée nulle)
→ 422

// Champs requis manquants
{"resource_id": 1}  → 422
```

Ce sont les seules vérifications effectuées par le Field Trial. Il compare `starts_at` et `ends_at` comme de simples chaînes ; il ne vérifie pas le format de date (ATK-09), ne rejette pas les dates passées (ATK-08) et ne vérifie pas que la ressource existe (ATK-05).

### Prévention du chevauchement

La vérification de chevauchement utilise des **intervalles semi-ouverts** : `[starts_at, ends_at)`.

```php
// Corps abrégés : les vraies requêtes envoient tous les champs, avec des valeurs complètes "YYYY-MM-DD HH:MM:SS"
// Existant : 09:00–10:00
POST /reservations  {"starts_at": "09:30", "ends_at": "10:30"}  → 409  ❌ chevauchement
POST /reservations  {"starts_at": "09:00", "ends_at": "10:00"}  → 409  ❌ identique
POST /reservations  {"starts_at": "09:15", "ends_at": "09:45"}  → 409  ❌ contenu

// Adjacents — fin du premier == début du second → PAS un conflit
POST /reservations  {"starts_at": "10:00", "ends_at": "11:00"}  → 201  ✅

// Ressource différente — pas de conflit même aux mêmes heures
POST /reservations  {"resource_id": 2, "starts_at": "09:00", "ends_at": "10:00"}  → 201  ✅
```

```sql
-- Requête de conflit (vérifier uniquement les réservations actives)
SELECT COUNT(*) FROM reservations
WHERE resource_id = ?
  AND status = 'active'
  AND starts_at < ?   -- existant.starts_at < nouveau.ends_at
  AND ends_at   > ?   -- existant.ends_at > nouveau.starts_at
```

Le Field Trial exécute cette requête et l'`INSERT` comme deux instructions distinctes, sans transaction. Cela arrête les requêtes chevauchantes qui arrivent l'une après l'autre, mais pas les requêtes concurrentes (ATK-02). De plus, la comparaison n'est correcte que si toutes les valeurs stockées utilisent le même format de date (ATK-03).

## Obtenir une réservation

```php
GET /reservations/1
→ 200  {"id": 1, "booker": "alice", "status": "active", ...}

GET /reservations/999
→ 404
```

## Annuler une réservation

```php
DELETE /reservations/1
→ 200  {"id": 1, "status": "cancelled"}

// Déjà annulée
DELETE /reservations/1
→ 409  // impossible d'annuler deux fois

// Non trouvée — le Field Trial ne distingue pas ce cas de « déjà annulée »
DELETE /reservations/999
→ 409
```

**L'annulation est une suppression logique** : l'enregistrement est conservé avec `status = 'cancelled'`. Les créneaux annulés sont libérés et peuvent être réservés de nouveau.

```php
// Après annulation, le même créneau peut être re-réservé
DELETE /reservations/1               → 200
POST /reservations  {même créneau...}   → 201  ✅ créneau libre
```

## Vue de disponibilité

```php
GET /resources/1/availability?from=2026-06-01&to=2026-06-02
→ 200
{
  "resource_id": 1,
  "from": "2026-06-01",
  "to": "2026-06-02",
  "reservations": [
    {"id": 1, "booker": "alice", "starts_at": "2026-06-01 09:00:00", "ends_at": "2026-06-01 10:00:00", ...},
    {"id": 2, "booker": "bob",   "starts_at": "2026-06-01 11:00:00", "ends_at": "2026-06-01 12:00:00", ...}
  ]
}

// Les réservations annulées ne sont PAS incluses
// Paramètres from/to manquants
GET /resources/1/availability
→ 422
```

---

## Évaluation ATK — Test d'attaque dans l'esprit d'un cracker

### ATK-01 — Annuler la réservation d'un autre réservant ⚠️ EXPOSED

**Attaque** : L'attaquant devine ou découvre un ID de réservation et envoie `DELETE /reservations/{id}` pour annuler la réservation de quelqu'un d'autre.
**Résultat** : EXPOSED — Il n'y a pas de vérification d'authentification sur DELETE. Tout client qui connaît un ID de réservation peut l'annuler. Atténuation : exiger un token d'authentification ou un token d'annulation secret émis au moment de la réservation (similaire à un code de confirmation de rendez-vous).

---

### ATK-02 — Double réservation via course annulation + re-réservation rapide ⚠️ EXPOSED

**Attaque** : L'attaquant annule une réservation et la soumet à nouveau simultanément pour garder l'exclusivité du créneau tandis que les autres sont bloqués.
**Résultat** : EXPOSED — La vérification de chevauchement et l'`INSERT` sont deux instructions distinctes, sans transaction ni contrainte pour les protéger. Après une annulation, deux réservations simultanées peuvent toutes deux passer la vérification avant que l'une ou l'autre ne soit insérée ; les deux retournent 201 et le créneau contient deux réservations `active`. Atténuation : rendre la vérification et l'insertion atomiques. Avec SQLite, utiliser une seule instruction (`INSERT INTO reservations (...) SELECT ... WHERE NOT EXISTS (<requête de conflit>)`) et retourner 409 si aucune ligne n'a été insérée, ou exécuter les deux instructions dans un `BEGIN IMMEDIATE`. Avec MySQL ou PostgreSQL, verrouiller d'abord la ligne de la ressource avec `SELECT ... FOR UPDATE` dans la même transaction. Une contrainte `UNIQUE` sur la seule heure de début empêche les heures de début identiques, mais pas les chevauchements partiels.

---

### ATK-03 — Injecter un chevauchement pour absorber les créneaux adjacents ⚠️ PARTIALLY BLOCKED

**Attaque** : L'attaquant soumet une réservation avec un `starts_at` conçu pour correspondre exactement à une limite de réservation existante, espérant « absorber » les créneaux adjacents.
**Résultat** : PARTIALLY BLOCKED — Quand toutes les requêtes utilisent le même format de date, les intervalles semi-ouverts fonctionnent : `starts_at == existant.ends_at` est adjacent et retourne 201, et tout chevauchement au-delà de la limite retourne 409. Mais la requête compare des chaînes, donc la même limite écrite dans une autre notation passe : alors que `2026-06-01 09:00:00`–`10:00:00` est déjà réservé, `2026-06-01T09:00:00`–`2026-06-01T10:00:00` retourne 201 et crée une double réservation du créneau. Atténuation : analyser les deux valeurs et les stocker dans un seul format canonique (et un seul fuseau horaire) avant d'exécuter la requête de conflit.

---

### ATK-04 — Injection SQL via le champ `booker` 🚫 BLOCKED

**Attaque** : L'attaquant envoie `"booker": "alice'; DROP TABLE reservations--"` pour corrompre la DB.
**Résultat** : BLOCKED — Toutes les requêtes utilisent des instructions paramétrées. `booker` est inséré comme valeur liée, jamais interpolé.

---

### ATK-05 — Débordement de `resource_id` pour accéder aux ressources inaccessibles 🚫 BLOCKED

**Attaque** : L'attaquant envoie `resource_id: 9999999999999999999` pour contourner la validation.
**Résultat** : BLOCKED — `resource_id` doit être un entier positif. La valeur qui provoque un débordement est décodée comme un flottant et rejetée avec 422. Un ID inconnu qui tient dans un entier (ex. `999`) n'est arrêté que par la clé étrangère : rien n'est stocké, mais la violation non interceptée retourne 500. Ajouter une vérification d'existence de la ressource avant la réservation pour retourner 404 à la place.

---

### ATK-06 — Annuler une réservation déjà annulée pour causer une confusion d'état 🚫 BLOCKED

**Attaque** : L'attaquant envoie `DELETE /reservations/1` deux fois, espérant que le deuxième appel réactivera la réservation ou corrompra le statut.
**Résultat** : BLOCKED — La deuxième annulation retourne 409 Conflict. L'application vérifie `status = 'active'` avant d'annuler ; les enregistrements `status = 'cancelled'` ne sont pas modifiés.

---

### ATK-07 — Requête de disponibilité avec plage de dates massive (DoS) ⚠️ EXPOSED

**Attaque** : L'attaquant envoie `GET /resources/1/availability?from=2000-01-01&to=2099-12-31` pour récupérer cent ans de données.
**Résultat** : EXPOSED — Aucune limite n'est imposée à la plage de dates. La requête retourne 200 avec toutes les réservations actives de cette fenêtre dans une seule réponse, sans pagination. La table n'a pas non plus d'index pour cette requête, donc chaque appel la parcourt en entier. Atténuation : plafonner la fenêtre `to - from` (ex. 31 jours), retourner 422 si dépassé, et ajouter un index sur `(resource_id, starts_at)`.

---

### ATK-08 — Réserver un créneau dans le passé ⚠️ EXPOSED

**Attaque** : L'attaquant soumet `starts_at: "2020-01-01 00:00:00"` pour créer une réservation historique et potentiellement manipuler les rapports.
**Résultat** : EXPOSED — Le serveur valide uniquement `ends_at > starts_at`. Une réservation pour `2020-01-01 00:00:00` retourne 201 et est stockée comme `active`. Atténuation : vérifier `starts_at >= now()` et retourner 422 pour les réservations passées.

---

### ATK-09 — Injecter un format de date invalide ⚠️ EXPOSED

**Attaque** : L'attaquant envoie `"starts_at": "pas-une-date"` pour corrompre la logique de comparaison.
**Résultat** : EXPOSED — Le format de date n'est jamais vérifié ; il suffit que les valeurs soient non vides et dans l'ordre croissant des chaînes. `"starts_at": "pas-une-date"` avec `"ends_at": "zzz"` retourne 201 et est stocké. Un `starts_at` valide avec `"ends_at": "pas-une-date"` retourne aussi 201 et, dès lors, tout créneau ultérieur sur cette ressource retourne 409, car `pas-une-date` est trié après toute date réelle. Atténuation : analyser les deux valeurs avec `DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', ...)`, exiger que la valeur analysée, une fois reformatée, redonne la même chaîne, et retourner 422 sinon.

---

### ATK-10 — Disponibilité pour une ressource inexistante ✅ SAFE

**Attaque** : L'attaquant interroge `GET /resources/9999/availability?from=...&to=...` espérant faire fuiter des données ou contourner l'auth.
**Résultat** : SAFE — L'existence de la ressource n'est pas vérifiée : une ressource inconnue retourne 200 avec un tableau `reservations` vide. Aucune donnée ne fuite, et il n'y a pas d'auth à contourner, car l'endpoint est public pour toutes les ressources. Les clients ne peuvent pas distinguer une ressource inconnue d'une ressource libre ; si cela compte, ajouter une vérification d'existence qui retourne 404.

---

### ATK-11 — Champ booker trop long (abus de stockage) ⚠️ EXPOSED

**Attaque** : L'attaquant soumet une chaîne `booker` de 1 Mo pour épuiser le stockage.
**Résultat** : EXPOSED — Aucune longueur maximale n'est appliquée sur `booker`. Une valeur de 1 000 000 caractères retourne 201 et est stockée. La seule limite est le plafond par défaut de NENE2, 1 Mio pour l'ensemble du corps de la requête, au-delà duquel 413 est retourné. Atténuation : ajouter une constante `MAX_BOOKER_LENGTH` (ex. 255 caractères) et retourner 422 si dépassé.

---

### ATK-12 — Multiples annulations pour libérer des créneaux pour une attaque de réservation flash ⚠️ EXPOSED

**Attaque** : L'attaquant pré-annule plusieurs réservations simultanément et les re-réserve rapidement pour monopoliser une ressource.
**Résultat** : EXPOSED — Rien ne lie une annulation au réservant d'origine ni ne limite le nombre de créneaux qu'un client peut prendre. Un seul client anonyme peut annuler toutes les réservations (200 à chaque fois) et re-réserver tous les créneaux sous son propre nom (201 à chaque fois). La vérification de chevauchement n'y change rien, car les créneaux sont réellement libres après l'annulation, et des re-réservations concurrentes peuvent aussi créer une double réservation d'un créneau (ATK-02). Atténuation : authentifier les annulations (ATK-01), limiter les réservations actives par réservant, appliquer une limitation de débit aux réservations et aux annulations, et rendre la vérification et l'insertion atomiques (ATK-02).

---

### Résumé ATK

| ID | Attaque | Résultat |
|----|---------|----------|
| ATK-01 | Annuler la réservation d'un autre réservant | ⚠️ EXPOSED |
| ATK-02 | Double réservation via une condition de course entre annulation et nouvelle réservation | ⚠️ EXPOSED |
| ATK-03 | Injection de chevauchement pour absorber les créneaux adjacents | ⚠️ PARTIALLY BLOCKED |
| ATK-04 | Injection SQL via le champ booker | 🚫 BLOCKED |
| ATK-05 | Débordement de resource_id | 🚫 BLOCKED |
| ATK-06 | Annuler une réservation déjà annulée (confusion d'état) | 🚫 BLOCKED |
| ATK-07 | Requête de disponibilité avec énorme plage de dates | ⚠️ EXPOSED |
| ATK-08 | Réserver un créneau dans le passé | ⚠️ EXPOSED |
| ATK-09 | Injection de format de date invalide | ⚠️ EXPOSED |
| ATK-10 | Disponibilité pour une ressource inexistante | ✅ SAFE |
| ATK-11 | Champ booker trop long | ⚠️ EXPOSED |
| ATK-12 | Monopolisation de réservation flash | ⚠️ EXPOSED |

**3 BLOCKED, 1 SAFE, 1 PARTIALLY BLOCKED, 7 EXPOSED** — Critique : authentifier l'annulation ; rendre atomiques la vérification de chevauchement et l'insertion ; valider et normaliser les formats de date. Également : rejeter les réservations passées, plafonner la plage de dates de disponibilité, limiter la longueur du champ booker et limiter les réservations par réservant.

---

## Ce qu'il ne faut PAS faire

| Anti-pattern | Risque |
|---|---|
| Pas d'auth sur DELETE /reservations/{id} | N'importe quel client peut annuler n'importe quelle réservation |
| Suppression physique des réservations annulées | L'historique des créneaux est perdu ; des lacunes de disponibilité apparaissent dans le journal d'audit |
| Pas de filtre de statut dans la requête de chevauchement | Les créneaux annulés bloquent les nouvelles réservations |
| Intervalles fermés dans la vérification de chevauchement | Les créneaux adjacents (fin = début) sont rejetés à tort comme conflits |
| Pas de plage de dates maximale sur la disponibilité | Une grande plage retourne toutes les réservations actives dans une seule réponse |
| Accepter `starts_at >= ends_at` | Une durée nulle ou négative produit des erreurs logiques |
