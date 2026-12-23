# How-to : API de suppression logique, corbeille et restauration

> **Référence FT** : FT340 (`NENE2-FT/softlog`) — API de notes avec suppression logique (deleted_at), vue corbeille, restauration, suppression physique permanente, purge en masse, tri avec les notes épinglées en premier, et évaluation des attaques ATK dans l'esprit d'un cracker, 26 tests / 60+ assertions PASS.

Ce guide montre comment implémenter un cycle de vie de suppression en deux étapes : les éléments sont d'abord supprimés logiquement (déplacés vers la corbeille) et peuvent ensuite être soit restaurés, soit effacés définitivement via une suppression physique explicite ou une purge en masse.

## Schéma

```sql
CREATE TABLE notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL DEFAULT '',
    is_pinned  INTEGER NOT NULL DEFAULT 0,
    deleted_at TEXT,               -- NULL = actif ; ISO 8601 quand supprimé logiquement
    created_at TEXT    NOT NULL,
    updated_at TEXT    NOT NULL
);
```

`deleted_at IS NULL` = actif ; `deleted_at IS NOT NULL` = supprimé logiquement (dans la corbeille).

## Endpoints

| Méthode | Chemin | Description |
|---------|--------|-------------|
| `POST` | `/notes` | Créer une note |
| `GET` | `/notes` | Lister les notes actives (épinglées en premier) |
| `GET` | `/notes/{id}` | Obtenir une note active |
| `PUT` | `/notes/{id}` | Mettre à jour une note active |
| `DELETE` | `/notes/{id}` | Suppression logique (→ corbeille) |
| `GET` | `/notes/trash` | Lister les notes dans la corbeille |
| `POST` | `/notes/{id}/restore` | Restaurer depuis la corbeille |
| `DELETE` | `/notes/{id}/permanent` | Suppression physique (permanente) |
| `POST` | `/notes/trash/purge` | Purger toute la corbeille |

## Créer une note

```php
POST /notes
{"title": "My Note", "body": "Content", "is_pinned": false}
→ 201
{
  "id": 1,
  "title": "My Note",
  "body": "Content",
  "is_pinned": false,
  "deleted_at": null,
  "created_at": "..."
}

POST /notes  {"body": "No title"}  → 422  // title requis
```

## Lister les notes actives (épinglées en premier)

```php
GET /notes
→ 200
{
  "total": 3,
  "items": [
    {"id": 2, "title": "Pinned", "is_pinned": true, ...},
    {"id": 1, "title": "Normal A", ...},
    {"id": 3, "title": "Normal B", ...}
  ]
}
```

```sql
SELECT * FROM notes WHERE deleted_at IS NULL
ORDER BY is_pinned DESC, created_at DESC
```

Les notes supprimées logiquement ne sont jamais retournées dans la liste active.

## Obtenir une note

```php
GET /notes/1
→ 200  {"id": 1, "title": "My Note", ...}

// Supprimée logiquement ou inconnue → même 404
GET /notes/9999    → 404
GET /notes/1 (après DELETE /notes/1)  → 404
```

## Mettre à jour une note

```php
PUT /notes/1
{"title": "Updated", "body": "New body", "is_pinned": true}
→ 200  {"title": "Updated", "is_pinned": true, ...}

// Une note supprimée logiquement ne peut pas être mise à jour
PUT /notes/1  (après DELETE /notes/1)  → 404
```

## Suppression logique

```php
DELETE /notes/1
→ 204  (pas de corps)

// La note disparaît de GET /notes et GET /notes/1
// Mais apparaît dans GET /notes/trash

DELETE /notes/9999  → 404  // non trouvé
```

## Vue corbeille

```php
GET /notes/trash
→ 200
{
  "total": 1,
  "items": [
    {"id": 1, "title": "Gone", "deleted_at": "2026-05-27T10:00:00Z", ...}
  ]
}

// Les notes actives NE sont PAS dans la corbeille
```

`deleted_at` est non nul pour tous les éléments de la corbeille.

## Restaurer

```php
POST /notes/1/restore
→ 200  {"id": 1, "title": "Restore Me", "deleted_at": null, ...}

// La note restaurée réapparaît dans GET /notes
// POST /notes/9999/restore  → 404
```

## Suppression physique (permanente)

```php
DELETE /notes/1/permanent
→ 204  (pas de corps ; la note est supprimée de la DB)

// Disparue de la corbeille aussi
// DELETE /notes/9999/permanent  → 404
```

## Purger la corbeille

```php
POST /notes/trash/purge
→ 200  {"purged": 2}

// Corbeille vide
POST /notes/trash/purge  → 200  {"purged": 0}
```

`purge` émet `DELETE FROM notes WHERE deleted_at IS NOT NULL` et retourne le nombre de lignes supprimées.

---

## Évaluation ATK — Test d'attaque dans l'esprit d'un cracker

### ATK-01 — Suppression physique sans suppression logique préalable 🚫 BLOCKED

**Attaque** : L'attaquant appelle `DELETE /notes/1/permanent` sur une note active (pas encore supprimée logiquement).
**Résultat** : BLOCKED — `DELETE /notes/{id}/permanent` vérifie `deleted_at IS NOT NULL` avant de procéder. L'endpoint de suppression permanente retourne 404 pour les notes actives ; seuls les éléments dans la corbeille peuvent être supprimés physiquement.

---

### ATK-02 — Accès à une note supprimée logiquement via GET direct ✅ SAFE

**Attaque** : L'attaquant sait que la note d'ID 5 a été supprimée logiquement et appelle `GET /notes/5` en espérant lire du contenu protégé.
**Résultat** : SAFE — `GET /notes/{id}` interroge `WHERE id = ? AND deleted_at IS NULL`. Les notes supprimées logiquement donnent le même 404 que les notes inconnues, sans aucun indice de leur existence.

---

### ATK-03 — Purge de la corbeille sans auth (destruction de masse) ⚠️ EXPOSED

**Attaque** : Tout client appelle `POST /notes/trash/purge` pour détruire définitivement toutes les notes dans la corbeille appartenant à tous les utilisateurs.
**Résultat** : EXPOSED — Il n'y a pas de vérification d'authentification sur `POST /notes/trash/purge`. Sans limitation par utilisateur, un client non authentifié peut supprimer irréversiblement toutes les données dans la corbeille pour tous les utilisateurs. Atténuation : exiger l'authentification ; limiter la purge à la corbeille de l'utilisateur authentifié ; exiger le rôle admin pour la purge globale.

---

### ATK-04 — Double suppression logique pour corrompre deleted_at ✅ SAFE

**Attaque** : L'attaquant envoie `DELETE /notes/1` deux fois, espérant que le second appel réinitialise `deleted_at` à un horodatage ultérieur.
**Résultat** : SAFE — La première suppression définit `deleted_at`. La seconde trouve `deleted_at IS NULL = false`, donc la recherche retourne 0 ligne → 404. L'horodatage n'est pas modifié.

---

### ATK-05 — Restaurer une note active (état corrompu) 🚫 BLOCKED

**Attaque** : L'attaquant appelle `POST /notes/1/restore` sur une note active (non supprimée) pour forcer `deleted_at = null` inconditionnellement.
**Résultat** : BLOCKED — `restore` interroge `WHERE id = ? AND deleted_at IS NOT NULL`. Les notes actives ne correspondent pas → 404. Idempotent : restaurer une note déjà active ne change rien et retourne 404.

---

### ATK-06 — Injection SQL via le titre à la création ✅ SAFE

**Attaque** : L'attaquant soumet `{"title": "'; DROP TABLE notes; --"}` pour corrompre la base de données.
**Résultat** : SAFE — Toutes les écritures utilisent des requêtes paramétrées. Le titre est stocké comme chaîne littérale.

---

### ATK-07 — Débordement d'ID de note pour contourner la validation 🚫 BLOCKED

**Attaque** : L'attaquant envoie `GET /notes/99999999999999999999` (20 chiffres) pour provoquer un débordement de l'entier PHP et atteindre des ID non prévus.
**Résultat** : BLOCKED — Les ID de note sont validés avec `ctype_digit` + `strlen <= 18` avant conversion. Les valeurs trop grandes → 422.

---

### ATK-08 — Mettre à jour une note supprimée (écrire sur un fantôme) 🚫 BLOCKED

**Attaque** : L'attaquant détient une référence de session périmée vers une note supprimée et soumet un PUT pour la modifier.
**Résultat** : BLOCKED — `PUT /notes/{id}` interroge `WHERE id = ? AND deleted_at IS NULL`. Les notes supprimées logiquement échouent à cette vérification → 404. La mise à jour est rejetée.

---

### ATK-09 — Course : restaurer puis purger immédiatement 🚫 BLOCKED

**Attaque** : L'attaquant met en concurrence `POST /notes/1/restore` et `POST /notes/trash/purge` pour détruire une note en cours de restauration.
**Résultat** : BLOCKED — Chaque opération est une transaction DB atomique unique. La purge émet `DELETE WHERE deleted_at IS NOT NULL` ; la restauration définit `deleted_at = NULL`. L'une des deux l'emporte et la note se retrouve dans un état cohérent.

---

### ATK-10 — Suppression logique concurrente laisse un orphelin ✅ SAFE

**Attaque** : Deux requêtes appellent simultanément `DELETE /notes/1`. Les deux vérifient `deleted_at IS NULL`, voient toutes deux null, et tentent toutes deux de définir `deleted_at`.
**Résultat** : SAFE — La première mise à jour réussit. La seconde trouve `deleted_at IS NOT NULL` (ou 0 ligne mise à jour) → 404. SQLite sérialise les écritures ; le second appel est idempotent au niveau DB.

---

### ATK-11 — Titre trop long (abus de stockage) ⚠️ EXPOSED

**Attaque** : L'attaquant soumet une chaîne de titre de 10 Mo pour épuiser le stockage de la base de données.
**Résultat** : EXPOSED — Aucune longueur maximale n'est imposée sur `title` ou `body`. Atténuation : ajouter `MAX_TITLE_LENGTH` (ex. 500 caractères) et `MAX_BODY_LENGTH` (ex. 100 000 caractères), et retourner 422 en cas de dépassement. Le middleware de taille de requête fournit une garde secondaire.

---

### ATK-12 — Débordement d'épingles (inondation de notes épinglées) ⚠️ EXPOSED

**Attaque** : L'attaquant crée des milliers de notes épinglées pour chasser toutes les vraies notes du haut de la liste active.
**Résultat** : EXPOSED — Pas de limite sur le nombre de notes épinglées. Toute note peut être créée avec `is_pinned: true`. Atténuation : limiter le nombre maximal de notes épinglées par utilisateur (ex. 10) ; retourner 422 en cas de dépassement.

---

### Résumé ATK

| ID | Attaque | Résultat |
|----|---------|----------|
| ATK-01 | Suppression physique sans suppression logique | 🚫 BLOCKED |
| ATK-02 | Accès à une note supprimée logiquement via GET | ✅ SAFE |
| ATK-03 | Purge de la corbeille sans auth | ⚠️ EXPOSED |
| ATK-04 | Double suppression logique | ✅ SAFE |
| ATK-05 | Restaurer une note active | 🚫 BLOCKED |
| ATK-06 | Injection SQL via le titre | ✅ SAFE |
| ATK-07 | Débordement de l'ID de note | 🚫 BLOCKED |
| ATK-08 | Mettre à jour une note supprimée logiquement | 🚫 BLOCKED |
| ATK-09 | Course : restaurer + purger | 🚫 BLOCKED |
| ATK-10 | Suppression logique concurrente | ✅ SAFE |
| ATK-11 | Titre trop long | ⚠️ EXPOSED |
| ATK-12 | Inondation d'épingles | ⚠️ EXPOSED |

**5 BLOCKED, 4 SAFE, 3 EXPOSED** — Critique : authentifier la purge et la limiter aux données de l'utilisateur concerné ; ajouter des limites de longueur pour le titre et le corps ; limiter le nombre de notes épinglées par utilisateur.

---

## Ce qu'il ne faut PAS faire

| Anti-pattern | Risque |
|---|---|
| Suppression physique au premier DELETE | Pas de chemin de récupération ; la suppression accidentelle est permanente |
| Pas de filtre `deleted_at IS NULL` dans les requêtes liste/get | Les éléments supprimés logiquement réapparaissent comme s'ils étaient encore actifs |
| Autoriser `PUT` sur des notes supprimées logiquement | Écritures fantômes — des utilisateurs modifient des données qu'ils pensaient supprimées |
| Pas d'auth sur `POST /trash/purge` | Tout client détruit irréversiblement toutes les données dans la corbeille |
| Retourner 403 pour GET d'une note supprimée logiquement | Révèle que la note existe ; un 404 empêche d'énumérer les notes existantes |
| Pas de vérification de nombre de lignes après la suppression logique | 200 silencieux quand la note n'est pas trouvée ; toujours vérifier les lignes affectées |
