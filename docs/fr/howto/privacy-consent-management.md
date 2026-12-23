# Comment implémenter la gestion du consentement en matière de vie privée

> **Pattern éprouvé par FT189 consentlog** — Suivi du consentement de type RGPD avec historique immuable, prévention IDOR et résistance à l'énumération d'utilisateurs. VULN-A à VULN-L tous Pass.

---

## Vue d'ensemble

Un flux de gestion du consentement en matière de vie privée :

1. **Accorder le consentement** — l'utilisateur accorde son consentement pour une finalité nommée
2. **Retirer le consentement** — l'utilisateur retire son consentement
3. **Lister les consentements** — état actuel des consentements pour toutes les finalités
4. **Historique** — journal d'audit immuable en ajout seul par finalité

Garanties de sécurité :

| Préoccupation | Technique |
|---|---|
| IDOR — consentements d'un autre utilisateur | Toutes les requêtes sont limitées par `WHERE user_id = :user_id` |
| Mass assignment (champ granted) | `granted` est contrôlé par le serveur ; le corps ne peut pas le remplacer |
| Injection SQL dans purpose | `ctype_alnum()` — alphanumérique uniquement |
| ReDoS dans purpose | `ctype_alnum()` O(n) — pas de regex |
| Confusion de type | `is_string()` avant `ctype_alnum()` |
| Énumération d'utilisateurs | Pour un utilisateur inconnu, retourner un tableau vide, pas 404 |
| Condition de course sur grant/withdraw | Atomicité de l'UPSERT sur `UNIQUE(user_id, purpose)` |
| Rejeu de consentement | L'historique est en ajout seul ; chaque changement est une nouvelle entrée |

---

## Schéma

```sql
CREATE TABLE consents (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    purpose    TEXT    NOT NULL,  -- slug alphanumérique : 'marketing', 'analytics', etc.
    granted    INTEGER NOT NULL DEFAULT 1,  -- 1=accordé, 0=retiré
    created_at TEXT    NOT NULL,
    updated_at TEXT    NOT NULL,
    UNIQUE(user_id, purpose)
);

CREATE TABLE consent_history (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    purpose    TEXT    NOT NULL,
    granted    INTEGER NOT NULL,   -- 1=accordé, 0=retiré
    created_at TEXT    NOT NULL    -- quand ce changement s'est produit
);
```

`UNIQUE(user_id, purpose)` permet un UPSERT atomique. `consent_history` est en ajout seul — jamais mis à jour.

---

## Endpoints

| Méthode | Chemin | En-tête | Description |
|---|---|---|---|
| `POST` | `/consents` | `X-User-Id` | Accorder le consentement (201) |
| `DELETE` | `/consents/{purpose}` | `X-User-Id` | Retirer le consentement (200) |
| `GET` | `/consents` | `X-User-Id` | Lister les consentements actuels |
| `GET` | `/consents/{purpose}/history` | `X-User-Id` | Historique d'audit (ajout seul) |

---

## Pattern de base : UPSERT idempotent

```php
// Grant — idempotent : re-accorder une finalité déjà accordée est sûr
INSERT INTO consents (user_id, purpose, granted, created_at, updated_at)
VALUES (:user_id, :purpose, 1, :now, :now)
ON CONFLICT(user_id, purpose) DO UPDATE
SET granted = 1, updated_at = :now

// Withdraw — même pattern
INSERT INTO consents (user_id, purpose, granted, created_at, updated_at)
VALUES (:user_id, :purpose, 0, :now, :now)
ON CONFLICT(user_id, purpose) DO UPDATE
SET granted = 0, updated_at = :now
```

L'UPSERT sur `UNIQUE(user_id, purpose)` est atomique, ce qui évite les conditions de course où un grant et un withdraw simultanés pourraient créer une ligne en double.

---

## Pattern de base : Historique immuable

```php
// Toujours ajouter à l'historique — même un re-grant est enregistré
INSERT INTO consent_history (user_id, purpose, granted, created_at)
VALUES (:user_id, :purpose, 1, :now)
```

L'historique n'est **jamais mis à jour** — c'est un journal d'audit de chaque changement de consentement. Cela permet aux régulateurs de vérifier quand le consentement a été donné et quand il a été retiré.

---

## Pattern de base : Validation de la finalité

```php
private function resolvePurpose(mixed $raw): ?string
{
    // VULN-G : confusion de type — doit être une chaîne
    if (!is_string($raw)) {
        return null;
    }

    $len = strlen($raw);

    if ($len === 0 || $len > self::MAX_PURPOSE_LEN) {
        return null;
    }

    // VULN-I : ctype_alnum est O(n) — pas de regex, pas de ReDoS
    // VULN-D : alphanumérique uniquement — pas de HTML, pas de caractères spéciaux SQL
    if (!ctype_alnum($raw)) {
        return null;
    }

    return $raw;
}
```

`ctype_alnum()` accepte uniquement `[a-zA-Z0-9]` et rejette les espaces, les tirets, les métacaractères SQL et les balises HTML en un seul passage O(n).

---

## Pattern principal : Prévention de l'énumération d'utilisateurs

```php
// VULN-F : retourner un tableau vide pour un utilisateur inconnu — pas 404
public function listForUser(int $userId): array
{
    $stmt = $this->pdo->prepare(
        'SELECT ... FROM consents WHERE user_id = :user_id ORDER BY purpose ASC',
    );
    $stmt->execute(['user_id' => $userId]);

    return array_map(fn(array $r) => $this->hydrateConsent($r), $stmt->fetchAll(PDO::FETCH_ASSOC));
}
```

Retourner 404 pour un utilisateur inconnu révèle que cet ID utilisateur n'existe pas. Toujours retourner 200 avec des données vides.

---

## Pattern principal : Prévention IDOR

```php
// VULN-B : toutes les lectures et écritures scopent à l'utilisateur authentifié
// Même si un attaquant envoie X-User-Id: 999, il ne voit que les données de l'utilisateur 999
WHERE user_id = :user_id AND purpose = :purpose
```

Aucune requête ne touche jamais l'enregistrement d'un autre utilisateur.

---

## Pattern de base : Champ granted contrôlé par le serveur

```php
// VULN-C/E : granted est contrôlé par l'endpoint — jamais depuis le corps
// POST /consents → accorde toujours (granted = 1)
// DELETE /consents/{purpose} → retire toujours (granted = 0)
// Body { "granted": false } sur POST est silencieusement ignoré
```

L'endpoint lui-même détermine la valeur de `granted`. Un champ dans le corps ne peut jamais la remplacer.

---

## Conception des réponses

| Scénario | Statut | Corps |
|---|---|---|
| Grant réussi | 201 | `{consent: {id, purpose, granted: true, updated_at}}` |
| Withdraw réussi | 200 | `{consent: {id, purpose, granted: false, updated_at}}` |
| Lister les consentements | 200 | `{data: [...], total: N}` |
| Historique | 200 | `{data: [{id, purpose, granted, created_at}, ...], total: N}` |
| Utilisateur inconnu | 200 | `{data: [], total: 0}` — pas 404 |

`user_id` n'est **jamais** inclus dans une réponse — il est déduit de `X-User-Id`.

---

## VULN-A à VULN-L : tous Pass

| VULN | Attaque | Défense |
|---|---|---|
| A | Injection SQL dans X-User-Id | `ctype_digit()` + garde strlen > 18 |
| B | IDOR — manipulation du consentement d'un autre utilisateur | Toutes les requêtes avec `WHERE user_id = :user_id` |
| C | Mass assignment (falsification du champ granted) | granted est déterminé par l'endpoint — corps non utilisé |
| D | XSS dans purpose | `ctype_alnum()` — alphanumérique uniquement |
| E | Réécriture directe de l'état de consentement | grant/withdraw sont des endpoints indépendants |
| F | Énumération d'utilisateurs | pour un user_id inconnu, réponse 200 avec un tableau vide |
| G | Confusion de type (purpose comme int/array/null) | `is_string()` + `ctype_alnum()` |
| H | Rejeu de consentement | l'historique est en ajout seul, un nouvel octroi crée une nouvelle entrée |
| I | ReDoS dans purpose | `ctype_alnum()` O(n) |
| J | Dépassement d'entier dans X-User-Id | garde strlen > 18 |
| K | Condition de course entre grant et withdraw simultanés | Atomicité de l'UPSERT `UNIQUE(user_id, purpose)` |
| L | Injection CRLF dans les en-têtes | PSR-7 la rejette au niveau HTTP |

---

## Résultats des tests (FT189)

```
51 tests / 142 assertions — tout PASS
PHPStan level 8 — pas d'erreurs
PHP CS Fixer — propre
VULN-A à L tous Pass
```

Source : [`../NENE2-FT/consentlog/`](https://github.com/hideyukiMORI/NENE2-examples/tree/main/consentlog)
