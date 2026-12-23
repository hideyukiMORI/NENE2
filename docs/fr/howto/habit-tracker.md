# How-to : Suivi des habitudes

> **Référence FT** : FT24 (`NENE2-FT/habitlog`) — API de suivi des habitudes avec calcul de streak
> **ATK** : FT224 — test d'attaque dans l'esprit d'un cracker (ATK-01 à ATK-12)

Ce guide présente une API REST de suivi des habitudes avec calcul de la série en cours (« streak »), protection contre les complétions en double (409 Conflict) et liste blanche de fréquences. La section ATK documente chaque surface d'attaque trouvée en raisonnant comme un attaquant et indique si elle est défendue ou exposée.

---

## Endpoints

| Méthode  | Chemin                        | Description                                   |
|----------|-------------------------------|-----------------------------------------------|
| `GET`    | `/habits`                     | Lister toutes les habitudes (`?frequency=`)   |
| `POST`   | `/habits`                     | Créer une habitude                            |
| `GET`    | `/habits/{id}`                | Obtenir une habitude                          |
| `DELETE` | `/habits/{id}`                | Supprimer une habitude (en cascade)           |
| `POST`   | `/habits/{id}/completions`    | Enregistrer une complétion (une par date)     |
| `GET`    | `/habits/{id}/completions`    | Lister les complétions d'une habitude         |
| `GET`    | `/habits/{id}/streak`         | Streak actuelle (`?today=YYYY-MM-DD`)         |

---

## Créer des habitudes

```php
// POST /habits
$body = [
    'name'        => 'Morning Run',        // obligatoire, chaîne non vide
    'description' => 'Run 5 km',           // facultatif
    'frequency'   => 'daily',              // 'daily' | 'weekly' | 'monthly'
];
```

`frequency` est validé par rapport à une liste blanche explicite. Toute autre valeur retourne 422.

```php
private function createHabit(ServerRequestInterface $req): mixed
{
    $body      = JsonRequestBodyParser::parse($req);
    $name      = isset($body['name']) ? trim((string) $body['name']) : '';
    $frequency = isset($body['frequency']) ? (string) $body['frequency'] : 'daily';

    $errors = [];
    if ($name === '') {
        $errors[] = new ValidationError('name', 'Name must not be empty.', 'required');
    }

    $validFrequencies = ['daily', 'weekly', 'monthly'];
    if (!in_array($frequency, $validFrequencies, true)) {
        $errors[] = new ValidationError('frequency', 'Frequency must be daily, weekly, or monthly.', 'invalid_value');
    }

    if ($errors !== []) {
        throw new ValidationException($errors);
    }
    // ...
}
```

---

## Enregistrer les complétions avec protection contre les doublons

Les complétions sont identifiées par `(habit_id, completed_on)` via une contrainte `UNIQUE`. Un second POST pour la même date retourne **409 Conflict** sans modifier la ligne existante.

```sql
-- schema.sql
UNIQUE(habit_id, completed_on)
```

```php
public function complete(int $habitId, string $completedOn, string $note): Completion
{
    try {
        $this->executor->execute(
            'INSERT INTO completions (habit_id, completed_on, note) VALUES (?, ?, ?)',
            [$habitId, $completedOn, $note],
        );
    } catch (DatabaseConnectionException $e) {
        $previous = $e->getPrevious();
        if ($previous !== null && str_contains($previous->getMessage(), 'UNIQUE constraint failed')) {
            throw new AlreadyCompletedException($habitId, $completedOn);
        }
        throw $e;
    }

    return new Completion($this->executor->lastInsertId(), $habitId, $completedOn, $note);
}
```

Le contrôleur traduit `AlreadyCompletedException` en 409 avant que le gestionnaire d'erreurs global de NENE2 ne la voie ; la réponse utilise donc correctement Problem Details.

---

## Calcul de streak

La streak est comptée en remontant à partir de `$today` à travers les complétions quotidiennes consécutives.

```php
public function currentStreak(int $habitId, string $today): int
{
    $rows = $this->executor->fetchAll(
        'SELECT completed_on FROM completions WHERE habit_id = ? ORDER BY completed_on DESC',
        [$habitId],
    );

    $streak   = 0;
    $expected = new \DateTimeImmutable($today);

    foreach ($rows as $row) {
        $date = new \DateTimeImmutable((string) $row['completed_on']);
        if ($date->format('Y-m-d') !== $expected->format('Y-m-d')) {
            break;
        }
        $streak++;
        $expected = $expected->modify('-1 day');
    }

    return $streak;
}
```

`?today=YYYY-MM-DD` remplace la date de référence, ce qui rend les tests déterministes sans avoir à mocker `date()`.

---

## Validation du format de date

Le champ `completed_on` est validé par regex, et non par analyse sémantique :

```php
if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $completedOn)) {
    throw new ValidationException([
        new ValidationError('completed_on', 'Date must be in YYYY-MM-DD format.', 'invalid_format'),
    ]);
}
```

Cela rejette correctement `"not-a-date"` mais accepte `"2026-02-30"`. Pour une validation sémantique stricte, ajouter une vérification aller-retour avec `DateTimeImmutable` :

```php
// Validation plus stricte (recommandée en production) :
$dt = DateTimeImmutable::createFromFormat('Y-m-d', $completedOn);
if ($dt === false || $dt->format('Y-m-d') !== $completedOn) {
    throw new ValidationException([...]);
}
```

---

## Sécurité du paramètre de chemin

Le paramètre de chemin `{id}` est converti en `int` avec zéro comme valeur de repli :

```php
$id = (int) ($req->getAttribute(Router::PARAMETERS_ATTRIBUTE, [])['id'] ?? 0);
```

Les chaînes non numériques deviennent `0`. Aucune habitude avec `id = 0` n'existe ; le handler arrive donc à une vérification de `null` et retourne 404. Cela évite d'avoir besoin de `ctype_digit()` ici, mais attention : `(int) "9abc"` donne `9` — une route qui doit rejeter les chemins non numériques devrait plutôt utiliser `ctype_digit()`.

---

## Schéma : suppression en cascade

```sql
CREATE TABLE completions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    habit_id     INTEGER NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
    completed_on TEXT    NOT NULL,
    note         TEXT    NOT NULL DEFAULT '',
    UNIQUE(habit_id, completed_on)
);
```

`ON DELETE CASCADE` garantit que les complétions sont supprimées quand l'habitude parente est supprimée. Avec SQLite, activer l'application des clés étrangères avec `PRAGMA foreign_keys = ON` (`PdoConnectionFactory` le fait automatiquement).

---

## Évaluation ATK — Test d'attaque dans l'esprit d'un cracker (FT224)

Chaque constat ci-dessous documente un vecteur d'attaque, le résultat observé et le verdict : **BLOCKED** (sécurisé), **EXPOSED** (vulnérabilité réelle), **PARTIALLY EXPOSED** (certains cas non gérés) ou **ACCEPTED BY DESIGN** (compromis intentionnel et documenté).

### ATK-01 — Aucune authentification sur les endpoints

**Attaque** : Créer, lire ou supprimer des habitudes sans aucun identifiant.

```http
POST /habits
Content-Type: application/json

{"name": "Attacker habit", "frequency": "daily"}
```

**Observé** : `201 Created` — succès sans token, session ni clé.

**Verdict** : **EXPOSED** (par conception pour la démo FT24).
En production, un tracker d'habitudes DOIT protéger les mutations par une authentification. Le `MachineApiKeyMiddleware` de NENE2 ou le middleware JWT Bearer couvre ce besoin.

---

### ATK-02 — Pas de propriété : lire / supprimer n'importe quelle habitude

**Attaque** : Sans savoir à qui appartient une habitude, énumérer et supprimer toutes les habitudes.

```http
GET /habits         → liste toutes les habitudes du système
DELETE /habits/1    → supprime l'habitude n° 1, quel que soit son créateur
```

**Observé** : `200 OK` sur la liste, `200 OK` sur la suppression.

**Verdict** : **EXPOSED** (par conception pour la démo FT24).
Ajouter une colonne `user_id`, une vérification de propriété sur les chemins d'écriture, et un 404 (pas 403) en cas d'accès non autorisé (protection IDOR — voir FT222 `notificationlog`).

---

### ATK-03 — Injection SQL via les requêtes paramétrées

**Attaque** : Injecter du SQL via `name`, `frequency` ou `completed_on`.

```json
{"name": "x' OR '1'='1", "frequency": "daily"}
{"completed_on": "2026-01-01' OR '1'='1"}
```

**Observé** : Le nom est stocké verbatim. La complétion est rejetée par la regex de format de date avant d'atteindre la couche DB.

**Verdict** : **BLOCKED** — toutes les requêtes utilisent des instructions paramétrées PDO. La liste blanche de fréquences bloque l'injection via ce champ au niveau de l'application.

---

### ATK-04 — Date sémantiquement invalide acceptée

**Attaque** : Soumettre une date de structure correcte mais inexistante dans le calendrier.

```json
{"completed_on": "2026-02-30"}
{"completed_on": "2026-04-31"}
{"completed_on": "0000-00-00"}
```

**Observé** : `201 Created` — la regex `^\d{4}-\d{2}-\d{2}$` passe ; PDO stocke la chaîne verbatim ; `DateTimeImmutable` la normalise silencieusement (ex. `2026-02-30` devient `2026-03-02`), ce qui fausse le décompte de la streak.

**Verdict** : **EXPOSED** — ajouter une vérification aller-retour :
```php
$dt = DateTimeImmutable::createFromFormat('Y-m-d', $completedOn);
if ($dt === false || $dt->format('Y-m-d') !== $completedOn) {
    throw new ValidationException([...]);
}
```

---

### ATK-05 — ID de chemin non numériques

**Attaque** : Envoyer des valeurs non numériques ou négatives comme `{id}`.

```http
GET  /habits/abc
GET  /habits/-1
GET  /habits/0
GET  /habits/1.5
```

**Observé** : Toutes retournent `404 Not Found`. `(int) "abc"` = `0`, `(int) "-1"` = `-1`, `(int) "1.5"` = `1`. Aucune habitude n'existe avec l'ID 0 ou -1, donc `findById()` retourne `null` ; `/habits/1.5` ne retourne 404 que lorsque l'habitude 1 n'existe pas.

**Verdict** : **BLOCKED** en pratique (aucune habitude avec un ID ≤ 0 n'existe). Cependant, `(int) "9abc"` = `9` — si une habitude avec l'ID 9 existe, elle sera retournée. Utiliser `ctype_digit()` pour une validation stricte des ID de chemin quand la différence compte.

---

### ATK-06 — Complétion en double à la même date

**Attaque** : Envoyer deux fois en POST le même `(habit_id, completed_on)` pour gonfler les streaks.

```http
POST /habits/1/completions {"completed_on": "2026-05-20"}
POST /habits/1/completions {"completed_on": "2026-05-20"}
```

**Observé** : La seconde requête retourne `409 Conflict` — la contrainte UNIQUE se déclenche au niveau de la DB, `AlreadyCompletedException` est interceptée et une réponse Problem Details est retournée.

**Verdict** : **BLOCKED** — la contrainte DB est le garde-fou qui fait autorité ; la couche applicative la traduit en un 409 bien formé.

---

### ATK-07 — Payload XSS dans name/note

**Attaque** : Stocker une balise script dans `name` ou `note`.

```json
{"name": "<script>alert(document.cookie)</script>", "frequency": "daily"}
```

**Observé** : `201 Created`. Le payload est stocké verbatim et retourné tel quel dans les réponses JSON.

**Verdict** : **ACCEPTED BY DESIGN** — il s'agit d'une API JSON ; l'échappement relève de la responsabilité du client qui effectue le rendu. Le serveur ne produit pas de HTML à partir de ces champs. Documenter clairement ce contrat dans la spécification de l'API.

---

### ATK-08 — Nom d'habitude extrêmement long

**Attaque** : Envoyer un nom de plusieurs dizaines de milliers de caractères pour épuiser le stockage ou ralentir la sérialisation.

```php
'name' => str_repeat('A', 50_000)
```

**Observé** : `201 Created` — aucune limite de longueur n'est appliquée au niveau de l'application. Le type TEXT de SQLite n'est pas borné ; la ligne est insérée.

**Verdict** : **EXPOSED** — ajouter une vérification de longueur maximale (ex. 200 caractères) dans le bloc de validation du contrôleur et retourner 422 :
```php
if (mb_strlen($name) > 200) {
    $errors[] = new ValidationError('name', 'Name must not exceed 200 characters.', 'max_length');
}
```

---

### ATK-09 — Nom d'habitude composé uniquement d'espaces

**Attaque** : Envoyer un nom entièrement composé d'espaces.

```json
{"name": "   "}
```

**Observé** : `422 Unprocessable Entity` — `trim()` réduit la valeur à `''`, ce qui déclenche l'erreur de validation `required`.

**Verdict** : **BLOCKED** — `trim()` avant la vérification de chaîne vide couvre ce cas.

---

### ATK-10 — Manipulation de la streak via le paramètre de requête `?today=`

**Attaque** : Remplacer la date de référence pour revendiquer une streak historique.

```http
GET /habits/1/streak?today=2099-12-31
GET /habits/1/streak?today=not-a-date
```

**Observé** : `today=2099-12-31` → streak = 0 (aucune complétion dans le futur). `today=not-a-date` → le `DateTimeImmutable` de PHP lève une exception interne sur la valeur mal formée (que le gestionnaire d'erreurs par défaut transforme en 500).

**Verdict** : **PARTIALLY EXPOSED** — valider `today` avec une regex ou une vérification aller-retour avant de le passer à `currentStreak()` :
```php
$today = QueryStringParser::string($req, 'today') ?? date('Y-m-d');
$dt    = DateTimeImmutable::createFromFormat('Y-m-d', $today);
if ($dt === false || $dt->format('Y-m-d') !== $today) {
    $today = date('Y-m-d'); // repli sur la date du serveur
}
```

---

### ATK-11 — Compléter une habitude inexistante

**Attaque** : Envoyer en POST une complétion pour un ID d'habitude qui n'existe pas.

```http
POST /habits/99999/completions
{"completed_on": "2026-05-20"}
```

**Observé** : `404 Not Found` — `findById(99999)` retourne `null` et le contrôleur retourne la réponse not-found avant de tenter l'INSERT.

**Verdict** : **BLOCKED** — la vérification d'existence a lieu avant l'écriture en DB.

---

### ATK-12 — Traversée de chemin / injection dans les paramètres de requête

**Attaque** : Injecter des chaînes de traversée de chemin ou d'injection shell via le filtre `frequency`.

```http
GET /habits?frequency=../../../etc/passwd
GET /habits?frequency='; DROP TABLE habits; --
```

**Observé** : Les deux retournent `200 OK` avec un tableau `habits` vide. La valeur de `frequency` n'est utilisée que dans `array_filter`, avec une comparaison stricte `===` aux valeurs stockées. Aucune requête DB n'est construite à partir d'elle.

**Verdict** : **BLOCKED** — le filtre issu du paramètre de requête est appliqué en mémoire par PHP, et non comme une clause SQL `WHERE` brute. Aucune E/S fichier ni exécution shell n'est déclenchée.

---

## Résumé ATK

| # | Vecteur | Verdict |
|---|---------|---------|
| ATK-01 | Pas d'authentification | EXPOSED (par conception) |
| ATK-02 | Pas de propriété / IDOR | EXPOSED (par conception) |
| ATK-03 | Injection SQL | BLOCKED |
| ATK-04 | Date sémantiquement invalide | EXPOSED |
| ATK-05 | ID de chemin non numérique | BLOCKED |
| ATK-06 | Complétion en double | BLOCKED |
| ATK-07 | Stockage de payload XSS | ACCEPTED BY DESIGN |
| ATK-08 | Longueur de nom non bornée | EXPOSED |
| ATK-09 | Nom composé uniquement d'espaces | BLOCKED |
| ATK-10 | Manipulation de `?today=` | PARTIALLY EXPOSED |
| ATK-11 | Complétion d'une habitude inexistante | BLOCKED |
| ATK-12 | Traversée de chemin / injection dans la chaîne de requête | BLOCKED |

**Vulnérabilités réelles à corriger avant la production** :
1. **ATK-01/02** — Ajouter l'authentification et la propriété
2. **ATK-04** — Ajouter une validation sémantique des dates (aller-retour via `DateTimeImmutable`)
3. **ATK-08** — Ajouter une vérification de longueur maximale avec `mb_strlen()` sur `name`/`note`
4. **ATK-10** — Valider `?today=` avant de le passer à la logique métier

---

## Guides associés

- [`notification-inbox.md`](notification-inbox.md) — pattern de protection IDOR (404 sur lecture non autorisée)
- [`expense-tracker.md`](expense-tracker.md) — vérifications de type strictes avec `is_int()` et validation aller-retour des dates ISO
- [`session-management.md`](session-management.md) — couche d'authentification à ajouter par-dessus ce pattern
