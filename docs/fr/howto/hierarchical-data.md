# How-to : Données hiérarchiques avec chemin matérialisé

> **Référence FT** : FT171 (`NENE2-FT/hierarchylog`) — Catégories hiérarchiques avec FK auto-référentielle et chemin matérialisé pour des requêtes de sous-arbre O(1).

Stocker un arbre de catégories (ou toute autre hiérarchie) dans une seule table SQL à l'aide d'une **clé étrangère auto-référentielle** (`parent_id`) et d'un **chemin matérialisé** (`/1/3/7/`), afin de permettre des requêtes de sous-arbre O(1).

---

## Quand utiliser ce pattern

| À utiliser quand… | Envisager des alternatives quand… |
|---|---|
| La profondeur est bornée (≤ 5–10 niveaux) | La profondeur est illimitée et les changements de parent sont fréquents |
| Les lectures de sous-arbres sont courantes | L'arbre subit beaucoup d'écritures, avec de nombreux déplacements |
| Une solution à base de données unique est préférée | Les relations forment un graphe (plusieurs parents) |

---

## Schéma

```sql
CREATE TABLE categories (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL,
    parent_id  INTEGER,                      -- NULL = nœud racine
    path       TEXT    NOT NULL UNIQUE,      -- chemin matérialisé : "/1/", "/1/3/", "/1/3/7/"
    depth      INTEGER NOT NULL DEFAULT 0,  -- 0 = racine
    created_at TEXT    NOT NULL,
    FOREIGN KEY (parent_id) REFERENCES categories(id)
);
```

### Convention de chemin

- Nœud racine : `/1/` (correspond à `/{id}/`)
- Enfant de la racine, niveau 1 : `/1/3/`
- Petit-enfant, niveau 2 : `/1/3/7/`
- Commence et se termine toujours par `/`.
- Après l'INSERT, calculer `path = parentPath . newId . '/'` et mettre à jour la ligne par un UPDATE.

---

## Opérations principales

### Création (avec calcul du chemin)

```php
// 1. INSERT avec une valeur temporaire
$id = $this->db->insert(
    'INSERT INTO categories (name, parent_id, path, depth, created_at) VALUES (?, ?, ?, ?, ?)',
    [$name, $parentId, '__tmp__', $depth, $now],
);
// 2. Corriger le chemin maintenant que l'id est connu
$path = $parentPath . $id . '/';
$this->db->execute('UPDATE categories SET path = ? WHERE id = ?', [$path, $id]);
```

### Requête de sous-arbre (O(1) sur la colonne path indexée)

```php
// Tous les descendants du nœud de chemin "/1/3/"
$rows = $this->db->fetchAll(
    "SELECT * FROM categories WHERE path LIKE ? AND id != ? ORDER BY path",
    [$root->path . '%', $rootId],
);
```

### Ancêtres

```php
// Chemin "/1/3/7/" → ids des ancêtres [1, 3]
$parts = array_filter(explode('/', $node->path));
$ancestorIds = array_filter(
    array_map('intval', $parts),
    fn(int $pid) => $pid !== $node->id,
);
```

### Déplacement (cascade vers les descendants)

```php
$oldPath = $node->path;
$newPath = $newParentPath . $id . '/';

// Mettre à jour le nœud lui-même
$this->db->execute(
    'UPDATE categories SET parent_id = ?, path = ?, depth = ? WHERE id = ?',
    [$newParentId, $newPath, $newDepth, $id],
);

// Répercuter en cascade sur tous les descendants
foreach ($this->subtree($id) as $desc) {
    $updatedPath  = $newPath . substr($desc->path, strlen($oldPath));
    $updatedDepth = $desc->depth - $node->depth + $newDepth;
    $this->db->execute(
        'UPDATE categories SET path = ?, depth = ? WHERE id = ?',
        [$updatedPath, $updatedDepth, $desc->id],
    );
}
```

---

## Règles de validation

| Règle | Implémentation |
|---|---|
| Profondeur max | `if ($parent->depth >= MAX_DEPTH - 1) throw CategoryDepthException` |
| Circulaire (déplacement sur soi-même) | `if ($newParentId === $id) throw CategoryCircularException` |
| Circulaire (descendant) | `if (str_starts_with($newParent->path, $node->path)) throw CategoryCircularException` |
| Suppression des feuilles seulement | `if ($children !== []) throw CategoryHasChildrenException` |
| Dépassement de profondeur au déplacement | Vérifier `$newDepth + maxSubtreeRelativeDepth >= MAX_DEPTH` avant de déplacer |

---

## Endpoints

| Méthode | Chemin | Description |
|---|---|---|
| `GET` | `/categories` | Lister les catégories racines (`?parent_id=N` pour les enfants) |
| `POST` | `/categories` | Créer une catégorie |
| `GET` | `/categories/{id}` | Obtenir une catégorie avec sa chaîne d'ancêtres |
| `GET` | `/categories/{id}/subtree` | Obtenir tous les descendants |
| `PUT` | `/categories/{id}` | Renommer une catégorie |
| `PATCH` | `/categories/{id}/move` | Déplacer vers un nouveau parent (`parent_id: null` pour la racine) |
| `DELETE` | `/categories/{id}` | Supprimer une feuille (rejeté avec 409 si elle a des enfants) |

---

## Formes de réponse

### Objet catégorie

```json
{
  "id": 7,
  "name": "PHP Frameworks",
  "parent_id": 3,
  "path": "/1/3/7/",
  "depth": 2,
  "created_at": "2026-01-01T00:00:00+00:00"
}
```

### GET /categories/{id} avec ancêtres

```json
{
  "data": { ... },
  "ancestors": [
    { "id": 1, "name": "Technology", "depth": 0, ... },
    { "id": 3, "name": "Programming", "depth": 1, ... }
  ]
}
```

---

## Structure de la couche domaine

```
src/Category/
├── Category.php                    # entité readonly
├── CategoryRepository.php          # opérations sur l'arbre (create / list / subtree / ancestors / move / delete)
├── RouteRegistrar.php              # relie les handlers HTTP au Router
├── CategoryNotFoundException.php
├── CategoryDepthException.php
├── CategoryCircularException.php
└── CategoryHasChildrenException.php
```

---

## Compromis face aux ensembles imbriqués / tables de fermeture

| Approche | Lecture de sous-arbre | Insertion | Déplacement |
|---|---|---|---|
| **Chemin matérialisé** (ce guide) | Rapide (`LIKE`) | O(1) | O(taille du sous-arbre) |
| Table de fermeture | Rapide (jointure) | O(ancêtres) | O(sous-arbre × ancêtres) |
| Ensembles imbriqués | Rapide (`BETWEEN`) | O(table) | O(table) |

Le chemin matérialisé est le meilleur compromis pour les arbres de profondeur bornée où les déplacements sont rares. Utiliser une table de fermeture quand les requêtes d'ancêtres doivent se faire uniquement sur l'index et que les déplacements sont fréquents.

---

## Voir aussi

- [Ajouter un endpoint avec base de données](./add-database-endpoint.md)
- [Ajouter la pagination](./add-pagination.md)
- [Suppression logique](./soft-delete.md)
