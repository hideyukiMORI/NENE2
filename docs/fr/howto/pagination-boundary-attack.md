# How-to : Attaque sur les bornes de pagination et injection de limite

**FT177 — limitlog**

Validation infaillible des paramètres entiers pour la pagination par offset et par curseur —
pour prévenir les dumps de DB, les dépassements, la confusion de types et les ReDoS.

---

## La surface d'attaque

Tout endpoint de pagination expose au moins deux paramètres entiers (`limit`, `page` / `after`).
Les attaquants sondent couramment ces paramètres avec :

| Attaque | Exemple | Risque |
|---------|---------|--------|
| Limite excessive | `limit=999999` | Dump de la table entière |
| Zéro/négatif | `limit=0`, `limit=-1` | LIMIT négatif → erreur DB ou nombre de lignes illimité |
| Injection float | `limit=10.5`, `limit=1e2` | Cast silencieux : `(int)"10.5" === 10` |
| Avec espaces / signé | `limit=+10`, `limit= 10` | Trim silencieux : `(int)" 10" === 10` |
| Dépassement entier | `limit=99999999999999999999` | Devient silencieusement `PHP_INT_MAX` |
| Non numérique | `limit=abc`, `limit=1;DROP TABLE` | Erreur de type ou injection |
| Hex / octal | `limit=0x10`, `limit=010` | `0x` → rejeté par ctype ; `010` passe ! |
| Paramètre dupliqué | `?limit=5&limit=1000` | La dernière valeur masque celle validée |
| Payload ReDoS | `limit=111...1x` | Retour arrière exponentiel de regex |

---

## Le pattern `clampInt()`

```php
/**
 * @param array<string, mixed> $params
 */
private function clampInt(array $params, string $key, ?int $default, int $min, int $max): ?int
{
    if (!array_key_exists($key, $params)) {
        return $default;  // absent → utiliser le défaut (pas null = invalide)
    }

    $raw = $params[$key];

    // ctype_digit : O(n), immunisé contre ReDoS, rejette '' / '-' / '.' / '+' / ' ' / 'e'
    // ctype_digit('') === false  →  chaîne vide déjà rejetée
    if (!is_string($raw) || !ctype_digit($raw)) {
        return null;  // signal : l'appelant doit retourner 422
    }

    // Prévenir le dépassement silencieux PHP : (int)"99999999999999999999" devient PHP_INT_MAX
    if (strlen($raw) > 18) {
        return null;
    }

    $value = (int) $raw;

    if ($value < $min || $value > $max) {
        return null;
    }

    return $value;
}
```

### Pourquoi `ctype_digit`, pas de regex

| Validateur | Résistant ReDoS ? | Rejette `010` ? | Rejette `+10` ? |
|------------|------------------|-----------------|-----------------|
| `/^\d+$/` | ✅ linéaire | ❌ | ✅ |
| `ctype_digit()` | ✅ O(n) | ❌ (le préfixe `0` passe, mais la valeur reste soumise au contrôle de plage) | ✅ |
| `is_numeric()` | ✅ | ❌ | ❌ |
| `filter_var(FILTER_VALIDATE_INT)` | ✅ | ✅ | ❌ (`+10` passe !) |

**Utiliser `ctype_digit()`** — c'est le plus strict et le plus rapide.

### Le piège de `010`

`ctype_digit('010')` → `true` (passe la vérification de chiffres), `(int)'010'` → `10` (décimal, pas octal).
C'est sûr car PHP n'interprète pas un zéro initial comme un préfixe octal lorsqu'il convertit une chaîne en entier
(contrairement à `010` comme littéral PHP). En cas de doute, le confirmer par des tests.

---

## Pagination par curseur

```php
// Récupérer une ligne supplémentaire pour déterminer has_more — pas de requête COUNT nécessaire
$rows = $this->db->fetchAll(
    'SELECT * FROM articles WHERE id < ? ORDER BY id DESC LIMIT ?',
    [$afterId, $limit + 1],
);

$hasMore = count($rows) > $limit;
if ($hasMore) {
    array_pop($rows);  // supprimer la ligne sentinelle
}

$nextCursor = $hasMore && count($rows) > 0 ? end($rows)->id : null;
```

### Sentinelle de curseur pour la "première page"

```php
private const int NO_CURSOR = PHP_INT_MAX;

// GET /articles/cursor (pas de paramètre ?after) → afterId vaut par défaut PHP_INT_MAX
// WHERE id < PHP_INT_MAX  ==>  effectivement toutes les lignes
```

---

## Pagination par offset — garde page zéro

`page=0` produit `OFFSET = (0-1) * limit = -limit` — un OFFSET négatif provoque une erreur SQL
dans certaines bases de données (MySQL le rejette) ou déborde silencieusement dans d'autres.

```php
$page  = $this->clampInt($params, 'page', 1, 1, PHP_INT_MAX);
// min=1 → page=0 retourne null → 422
```

---

## Garde contre le dépassement d'entier

Le cast `(int)` de PHP sur une chaîne de 20 chiffres sature silencieusement à `PHP_INT_MAX` :

```php
(int)'99999999999999999999'  // === PHP_INT_MAX sur PHP 64 bits
```

La garde `strlen($raw) > 18` prévient cela avant le cast. Toute valeur d'au plus 18 chiffres est inférieure à
`PHP_INT_MAX` (19 chiffres), le cast est donc toujours sûr.

---

## Liste de vérification VULN-A à VULN-L

| # | Test | Résultat attendu |
|---|------|---------|
| VULN-A | `limit` au-dessus de MAX (100) | 422 — rejet explicite, et non une troncature silencieuse |
| VULN-B | `limit=0`, `limit=-1` | 422 — `0` ne respecte pas min=1 ; `-` est rejeté par ctype_digit |
| VULN-C | Chaîne float `10.5`, `1e2`, `1.0` | 422 — `.` et `e` sont rejetés par ctype_digit |
| VULN-D | Avec espaces `%2010`, `10%20`, `%2B10` | 422 — l'espace et `+` sont rejetés par ctype_digit |
| VULN-E | Dépassement `9999...` (20 chiffres) | 422 — garde strlen > 18 |
| VULN-F | Non numérique, hex `0x10`, injection SQL | 422 — ctype_digit rejette tout |
| VULN-G | `page=0` (pagination par offset) | 422 — garde min=1 |
| VULN-H | Borne du curseur : `after=0` est valide ; un curseur en dépassement retourne 422 | Mixte |
| VULN-I | `author_id=0`, `-1`, `abc`, `1.5` | 422 |
| VULN-J | Très grande page (page=999999) | 200 vide — ne doit pas planter |
| VULN-K | Paramètre dupliqué `?limit=5&limit=1000` | 200 (sûr) ou 422 — jamais > MAX |
| VULN-L | Payload ReDoS `111...1x` (50 chiffres + x) | 422 en < 100ms |

---

## Note de test : VULN-J vs VULN-A

Ces cas semblent contradictoires mais servent des objectifs différents :

- **VULN-A** : `limit=999999` → **422** — rejeter un nombre de lignes déraisonnablement grand
- **VULN-J** : `page=999999&limit=10` → **200 vide** — une page valide qui n'a simplement pas de données

Le serveur ne doit ni planter ni générer d'erreur sur une page sémantiquement valide mais pratiquement vide.
`OFFSET = (999999-1) * 10 = 9999980` est un OFFSET SQL valide ; le résultat est simplement vide.
