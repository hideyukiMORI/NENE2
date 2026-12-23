# How-to : Suppression logique, corbeille et purge permanente

> **Référence FT** : FT257 (`NENE2-FT/softdeletelog`) — Pattern de suppression logique / corbeille / purge permanente avec colonne `deleted_at`

Ce guide présente un cycle de vie en trois étapes pour les enregistrements : actif → supprimé logiquement (corbeille) → purgé définitivement.
Les listes actives excluent automatiquement les enregistrements supprimés. Un endpoint corbeille dédié liste uniquement les enregistrements supprimés.
La restauration ramène un enregistrement de la corbeille à l'état actif. La purge supprime physiquement l'enregistrement de la base de données (autorisée uniquement depuis la corbeille).

---

## Endpoints

| Méthode | Chemin | Description |
|---------|--------|-------------|
| `POST` | `/notes` | Créer une note |
| `GET` | `/notes` | Lister les notes actives (exclut celles supprimées logiquement) |
| `GET` | `/notes/trash` | Lister uniquement les notes dans la corbeille |
| `GET` | `/notes/{id}` | Obtenir une note active |
| `DELETE` | `/notes/{id}` | Supprimer logiquement une note (déplacer vers la corbeille) |
| `POST` | `/notes/{id}/restore` | Restaurer de la corbeille vers l'état actif |
| `DELETE` | `/notes/{id}/purge` | Supprimer définitivement (uniquement depuis la corbeille) |

> **Ordre des routes** : `/notes/trash` et `/notes/{id}` peuvent être enregistrées dans n'importe quel ordre. Le routeur essaie d'abord les routes ayant le moins de paramètres de chemin ; `GET /notes/trash` atteint donc toujours son propre handler.

---

## Schéma

```sql
CREATE TABLE IF NOT EXISTS notes (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL,
    body       TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    deleted_at TEXT NULL
);
```

`deleted_at TEXT NULL` est le marqueur de suppression logique. Quand `NULL`, l'enregistrement est actif ; quand la colonne contient un horodatage ISO, l'enregistrement est dans la corbeille. Aucun booléen `is_deleted` séparé n'est nécessaire — l'horodatage enregistre également _quand_ la suppression s'est produite, ce qui est utile pour les pistes d'audit et les jobs de purge basés sur TTL.

---

## Objet de domaine

```php
final readonly class Note
{
    public function __construct(
        public int     $id,
        public string  $title,
        public string  $body,
        public string  $createdAt,
        public string  $updatedAt,
        public ?string $deletedAt,     // null = actif, non-null = dans la corbeille
    ) {}

    public function isDeleted(): bool
    {
        return $this->deletedAt !== null;
    }
}
```

`isDeleted()` encapsule la comparaison à null pour que les appelants n'aient pas besoin de connaître le détail d'implémentation.

---

## Repository : le flag `includeTrashed`

```php
public function findById(int $id, bool $includeTrashed = false): ?Note
{
    $sql = $includeTrashed
        ? 'SELECT * FROM notes WHERE id = ?'
        : 'SELECT * FROM notes WHERE id = ? AND deleted_at IS NULL';

    $rows = $this->executor->fetchAll($sql, [$id]);
    return $rows === [] ? null : $this->hydrate($rows[0]);
}
```

La valeur par défaut (`includeTrashed: false`) applique le filtre `deleted_at IS NULL` pour que les appelants obtiennent automatiquement le comportement sûr. Seules la restauration et la purge ont besoin de voir les enregistrements dans la corbeille et passent `includeTrashed: true` explicitement.

**Pourquoi pas une méthode `findByIdIncludingTrashed()` séparée ?**

Un paramètre booléen nommé se documente de lui-même à l'endroit de l'appel :
- `findById($id)` — clairement limité aux notes actives
- `findById($id, includeTrashed: true)` — tient clairement compte de la corbeille

Une méthode séparée dupliquerait la logique d'hydratation ou nécessiterait un helper interne partagé.

---

## Listing : actif vs corbeille

```php
public function listActive(): array
{
    return $this->executor->fetchAll(
        'SELECT * FROM notes WHERE deleted_at IS NULL ORDER BY created_at DESC',
        [],
    );
}

public function listTrashed(): array
{
    return $this->executor->fetchAll(
        'SELECT * FROM notes WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC',
        [],
    );
}
```

Les notes actives sont triées par date de création (les plus récentes en premier). Les notes dans la corbeille sont triées par date de suppression (les plus récemment supprimées en premier), ce qui est naturel pour une UI « récemment supprimé ».

---

## Suppression logique

```php
public function softDelete(int $id, string $now): ?Note
{
    $note = $this->findById($id);   // recherche actif uniquement
    if ($note === null) {
        return null;   // introuvable OU déjà dans la corbeille → 404
    }

    $this->executor->execute(
        'UPDATE notes SET deleted_at = ? WHERE id = ?',
        [$now, $id],
    );

    return new Note($note->id, $note->title, $note->body, $note->createdAt, $note->updatedAt, $now);
}
```

`findById($id)` sans `includeTrashed` signifie que l'appel de `DELETE /notes/{id}` sur une note déjà dans la corbeille retourne `null` → 404. Une seconde suppression est donc sans effet, et le 404 ne permet pas au client de savoir si la note n'a jamais existé ou si elle était déjà dans la corbeille.

---

## Restaurer

```php
public function restore(int $id): ?Note
{
    $note = $this->findById($id, includeTrashed: true);
    if ($note === null || !$note->isDeleted()) {
        return null;   // introuvable OU déjà actif → 404
    }

    $this->executor->execute(
        'UPDATE notes SET deleted_at = NULL WHERE id = ?',
        [$id],
    );

    return new Note($note->id, $note->title, $note->body, $note->createdAt, $note->updatedAt, null);
}
```

`includeTrashed: true` est requis ici — la note EST supprimée, donc le filtre par défaut la cacherait.
La garde `!$note->isDeleted()` rejette une note active : appeler restore sur une note active retourne `null` → 404. Un appel répété à restore est ainsi sans conséquence : un client qui appelle restore deux fois obtient 200 au premier appel et 404 au second.

---

## Purge (suppression permanente)

```php
public function purge(int $id): bool
{
    $note = $this->findById($id, includeTrashed: true);
    if ($note === null || !$note->isDeleted()) {
        return false;   // introuvable OU encore actif → 404
    }

    $this->executor->execute('DELETE FROM notes WHERE id = ?', [$id]);
    return true;
}
```

`purge()` ne fonctionne que sur les enregistrements dans la corbeille (`isDeleted()` doit être true). Appeler `DELETE /notes/{id}/purge` sur une note active retourne `false` → 404. Cela protège contre la destruction accidentelle de données via le mauvais endpoint — un client doit explicitement supprimer la note logiquement avant de pouvoir la purger.

---

## Machine à états

```
           POST /notes
               │
               ▼
           [actif]  ←──────── POST /notes/{id}/restore ────────┐
               │                                                  │
    DELETE /notes/{id}                                           │
               │                                                  │
               ▼                                                  │
           [corbeille]  ────────────────────────────────────────┘
               │
    DELETE /notes/{id}/purge
               │
               ▼
          [disparu — DELETE physique]
```

`actif → corbeille` est réversible. `corbeille → disparu` est irréversible. Il n'y a pas de chemin direct de `actif → disparu` : la purge nécessite une étape préalable de suppression logique.

---

## Contrôleur : ordre d'enregistrement des routes

```php
public function register(Router $router): void
{
    $router->post('/notes',              $this->create(...));
    $router->get('/notes',               $this->listActive(...));
    $router->get('/notes/trash',         $this->listTrashed(...));   // ← essayée avant {id}
    $router->get('/notes/{id}',          $this->get(...));
    $router->delete('/notes/{id}',       $this->softDelete(...));
    $router->post('/notes/{id}/restore', $this->restore(...));
    $router->delete('/notes/{id}/purge', $this->purge(...));
}
```

L'ordre de `/notes/trash` et `/notes/{id}` n'a pas d'importance. Le routeur essaie d'abord les routes ayant le moins de paramètres de chemin ; une requête `GET /notes/trash` retourne donc la liste de la corbeille et ne correspond jamais à `{id}` avec `id = "trash"`.

---

## Sémantique HTTP

| Action | Méthode | Pourquoi |
|--------|---------|---------|
| Suppression logique | `DELETE` | Le client entend supprimer la ressource de sa vue |
| Restauration | `POST` | Pas idempotent (un second appel retourne 404) ; `POST` est approprié |
| Purge | `DELETE` | Le client entend une suppression permanente |

`PATCH /notes/{id}` avec `{"deleted_at": null}` est une alternative pour la restauration, mais `POST /restore` est plus explicite et évite d'exposer le nom de colonne interne dans le contrat d'API.

---

## Comparaison des conceptions

| Approche | Filtre actif | Marqueur de suppression | Restauration | Purge |
|---|---|---|---|---|
| Horodatage `deleted_at` | `WHERE deleted_at IS NULL` | Horodatage + piste d'audit | `SET deleted_at = NULL` | `DELETE` physique |
| Booléen `is_deleted` | `WHERE is_deleted = 0` | Booléen uniquement | `SET is_deleted = 0` | `DELETE` physique |
| Table `deleted_notes` séparée | Pas de filtre nécessaire | Déplacer la ligne vers une autre table | Remettre la ligne dans la table d'origine | Supprimer de `deleted_notes` |

`deleted_at` est le pattern le plus courant : une colonne, changement de schéma minimal, et un horodatage d'audit intégré sans coût supplémentaire.

---

## Guides associés

- [`article-versioning-api.md`](article-versioning-api.md) — historique des versions pour le contenu (pattern de piste d'audit)
- [`mass-assignment-defence.md`](mass-assignment-defence.md) — liste blanche explicite via DTO pour empêcher l'injection de champs
- [`transaction-scope-pattern.md`](transaction-scope-pattern.md) — opérations multi-écritures atomiques
