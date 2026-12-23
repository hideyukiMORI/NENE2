# How-to : Recherche plein texte SQLite FTS5

> **Référence FT** : FT254 (`NENE2-FT/ftslog`) — Recherche plein texte avec SQLite FTS5

Ce guide présente la recherche plein texte (FTS) avec l'extension FTS5 intégrée à SQLite. Une table virtuelle
`posts_fts` reflète la table `posts` et est maintenue synchronisée via des déclencheurs.
La recherche utilise `MATCH` avec des résultats classés par pertinence via `fts.rank`.

---

## Endpoints

| Méthode | Chemin | Description |
|---------|--------|-------------|
| `POST` | `/posts` | Créer un post (indexé automatiquement) |
| `GET` | `/posts` | Lister tous les posts |
| `GET` | `/posts/search` | Recherche plein texte (`?q=`) |

> **Ordre des routes** : `/posts/search` et `/posts/{id}` peuvent être enregistrées dans n'importe quel ordre. Le routeur essaie d'abord les routes ayant le moins de paramètres de chemin ;
> `GET /posts/search` atteint donc toujours son propre handler.

---

## Schéma : table virtuelle FTS5 + déclencheurs

```sql
CREATE TABLE IF NOT EXISTS posts (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL DEFAULT '',
    tags       TEXT    NOT NULL DEFAULT '',  -- chaîne de tags séparés par des espaces
    created_at TEXT    NOT NULL
);

-- Table virtuelle FTS5 : reflète posts pour la recherche plein texte
CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(
    title,
    body,
    tags,
    content='posts',      -- table de contenu externe
    content_rowid='id'    -- colonne rowid dans la table de contenu
);

-- Maintenir l'index FTS synchronisé avec posts
CREATE TRIGGER IF NOT EXISTS posts_ai AFTER INSERT ON posts BEGIN
    INSERT INTO posts_fts(rowid, title, body, tags)
    VALUES (new.id, new.title, new.body, new.tags);
END;

CREATE TRIGGER IF NOT EXISTS posts_ad AFTER DELETE ON posts BEGIN
    INSERT INTO posts_fts(posts_fts, rowid, title, body, tags)
    VALUES ('delete', old.id, old.title, old.body, old.tags);
END;

CREATE TRIGGER IF NOT EXISTS posts_au AFTER UPDATE ON posts BEGIN
    INSERT INTO posts_fts(posts_fts, rowid, title, body, tags)
    VALUES ('delete', old.id, old.title, old.body, old.tags);
    INSERT INTO posts_fts(rowid, title, body, tags)
    VALUES (new.id, new.title, new.body, new.tags);
END;
```

**`content='posts'`** déclare `posts_fts` comme table à contenu externe — elle stocke les tokens FTS
mais délègue le stockage réel du texte à `posts`. Cela évite de dupliquer le texte complet.

**`content_rowid='id'`** indique à FTS5 quelle colonne dans `posts` est le rowid à utiliser pour les jointures.

**Les déclencheurs** maintiennent l'index FTS synchronisé. Sans eux, les insertions, mises à jour et suppressions dans `posts`
ne seraient pas reflétées dans `posts_fts`. Le déclencheur de suppression utilise la syntaxe de commande spéciale
`'delete'` pour supprimer une ligne de l'index FTS.

---

## Tags comme chaîne séparée par des espaces

```php
$tags = isset($body['tags']) && is_string($body['tags']) ? trim($body['tags']) : '';
// ex. "php api backend"
$post = $this->repo->create($title, $postBody, $tags, $now);
```

Les tags sont stockés comme chaîne séparée par des espaces (ex. `"php api backend"`) plutôt que comme
tableau JSON ou table de jointure M:N. Cela rend les tags recherchables par FTS5 sans aucun JOIN —
une recherche de `kubernetes` correspond à un post tagué `"docker kubernetes devops"`.

**Compromis** :

| Approche | Recherchable par FTS | Filtre de tag exact | Entité de tag canonique |
|---|---|---|---|
| Chaîne séparée par espaces | ✅ | ❌ (LIKE nécessaire) | ❌ |
| Table de jointure M:N | ❌ (JOIN requis) | ✅ (clause IN) | ✅ |
| Colonne de type tableau JSON | Limité (`json_each`) | Limité | ❌ |

Utiliser l'approche de table de jointure M:N (voir [`multi-value-tag-filter.md`](multi-value-tag-filter.md))
quand le filtrage exact par tag est le cas d'usage principal.

---

## Requête de recherche plein texte : `MATCH` + `rank`

```php
public function search(string $query): array
{
    if (trim($query) === '') {
        return [];
    }

    $rows = $this->executor->fetchAll(
        'SELECT p.*, fts.rank
         FROM posts_fts fts
         JOIN posts p ON p.id = fts.rowid
         WHERE posts_fts MATCH ?
         ORDER BY fts.rank',
        [$query],
    );

    return array_map(
        static fn (array $row): SearchResult => new SearchResult(
            new Post(...),
            (float) $row['rank'],
        ),
        $rows,
    );
}
```

`WHERE posts_fts MATCH ?` recherche dans toutes les colonnes indexées (`title`, `body`, `tags`).
Le placeholder `?` est une valeur paramétrée — la chaîne de requête n'est pas interpolée
dans le SQL, donc elle ne peut pas altérer la structure de la requête.

`fts.rank` est un flottant négatif — les valeurs inférieures (plus négatives) indiquent une pertinence plus élevée.
`ORDER BY fts.rank` trie par ordre croissant, de sorte que les meilleures correspondances arrivent en premier.

---

## Syntaxe de requête FTS5

FTS5 supporte un langage de requête riche passé comme valeur MATCH :

| Requête | Correspond à |
|---------|-------------|
| `php` | Tout post contenant "php" |
| `php api` | Posts contenant **à la fois** "php" ET "api" (défaut : AND implicite) |
| `php AND api` | Posts contenant "php" et "api" (explicite, identique à la ligne ci-dessus) |
| `php OR api` | Posts contenant "php" ou "api" |
| `"quick brown"` | Posts contenant la phrase exacte "quick brown" |
| `php*` | Posts où n'importe quel token commence par "php" (recherche de préfixe) |
| `title:php` | Posts où la colonne title contient "php" |
| `php NOT python` | Posts avec "php" mais pas "python" |

La recherche de phrase (`"..."`) correspond aux séquences exactes de tokens.
La recherche par colonne (`title:php`) limite la correspondance à une seule colonne.

> **Piège** : l'opérateur par défaut de FTS5 entre des termes nus est **AND**, et non OR — `php api`
> exige les *deux* termes. Utiliser l'opérateur explicite `OR` (`php OR api`) pour une sémantique OR.

---

## Gestion des requêtes invalides : try-catch → 400

Une syntaxe de requête invalide provoque une `PDOException` (ou une exception qui l'encapsule) :

```php
private function searchPosts(ServerRequestInterface $request): ResponseInterface
{
    $query = isset($params['q']) && is_string($params['q']) ? trim($params['q']) : '';

    if ($query === '') {
        return $this->json->create(['error' => 'q query parameter is required'], 422);
    }

    try {
        $results = $this->repo->search($query);
    } catch (\Exception $e) {
        // FTS5 lève sur les erreurs de syntaxe (ex. guillemets non fermés : '"unclosed')
        return $this->json->create(['error' => 'invalid search query'], 400);
    }

    return $this->json->create([...]);
}
```

Les requêtes FTS invalides (guillemets non fermés, opérateurs mal formés) provoquent une exception DB.
La capturer et retourner `400 Bad Request` évite de retourner un `500` au client.

---

## Insensibilité à la casse

FTS5 est insensible à la casse par défaut. Une recherche de `php` correspond à
des posts contenant `PHP`, `Php`, ou `php`. Le tokenizer par défaut, `unicode61`, normalise aussi la casse
(case folding) des caractères non-ASCII. Le stemming pour les mots anglais nécessite le tokenizer facultatif `porter`
(`tokenize='porter'`).

---

## Réponse de recherche

```json
GET /posts/search?q=php

{
    "query": "php",
    "total": 2,
    "items": [
        {
            "id": 1,
            "title": "PHP Framework",
            "body": "Building APIs with PHP",
            "tags": "php backend",
            "created_at": "2026-05-27T10:00:00Z",
            "rank": -1.234
        }
    ]
}
```

`rank` est inclus dans chaque résultat à des fins d'affichage ou de tri côté client.
Plus `rank` est bas (plus négatif), plus la pertinence est élevée.

---

## Comparaison : FTS5 vs recherche LIKE

| Fonctionnalité | FTS5 MATCH | LIKE `%terme%` |
|---|---|---|
| Indexé | ✅ | ❌ (scan complet) |
| Classement par pertinence | ✅ (`rank`) | ❌ |
| Recherche multi-mots | ✅ (naturel) | ❌ (plusieurs LIKE requis) |
| Recherche de phrase | ✅ (`"..."`) | Partiel (`%quick brown%`) |
| Insensible à la casse | ✅ (Unicode) | ✅ (ASCII uniquement) |
| Recherche de préfixe | ✅ (`php*`) | ✅ (`php%`) |
| Limité à une colonne | ✅ (`title:php`) | ❌ |
| Coût de configuration | Table virtuelle FTS + déclencheurs | Aucun |

FTS5 est préférable pour les grands jeux de données où la recherche est une fonctionnalité principale. LIKE est
suffisant pour les petites tables ou la simple autocomplétion par préfixe.

---

## Guides associés

- [`use-fts5-search.md`](use-fts5-search.md) — Ajouter FTS5 à une table existante
- [`search-autocomplete.md`](search-autocomplete.md) — Autocomplétion par préfixe basée sur LIKE (searchlog FT157)
- [`multi-value-tag-filter.md`](multi-value-tag-filter.md) — Filtrage de tags M:N avec sémantique AND/OR
- [`event-analytics-api.md`](event-analytics-api.md) — `json_extract()` pour la recherche de propriétés JSON
