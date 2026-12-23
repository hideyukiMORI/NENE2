# How-to : API de suivi budgétaire

> **Référence FT** : FT244 (`NENE2-FT/budgetlog`) — API de suivi budgétaire
> **ATK** : FT244 — test d'attaque dans l'esprit d'un cracker (ATK-01 à ATK-12)

Montre une API de suivi budgétaire multi-comptes avec les types de transaction `income`/`expense`/`transfer`, `TransferFundsUseCase` avec vérification du solde dans une transaction DB, liste de transactions à filtres multiples avec `QueryStringParser` et agrégation par catégorie.

---

## Routes

| Méthode | Chemin | Description |
|---------|--------|-------------|
| `GET` | `/accounts` | Lister tous les comptes |
| `POST` | `/accounts` | Créer un compte (solde initial optionnel) |
| `GET` | `/accounts/{id}` | Obtenir un compte spécifique |
| `POST` | `/accounts/{id}/transactions` | Enregistrer une transaction income ou expense |
| `GET` | `/accounts/{id}/transactions` | Lister les transactions (filtrable, paginé) |
| `GET` | `/accounts/{id}/summary` | Solde + income/expense par catégorie |
| `POST` | `/transfers` | Transférer des fonds entre deux comptes |

---

## Schéma

```sql
CREATE TABLE IF NOT EXISTS accounts (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    name    TEXT    NOT NULL,
    balance INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS transactions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    account_id  INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    amount      INTEGER NOT NULL,
    type        TEXT    NOT NULL CHECK(type IN ('income','expense','transfer')),
    category    TEXT    NOT NULL,
    description TEXT    NOT NULL DEFAULT '',
    recurring   INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL
);
```

`balance` et `amount` sont stockés comme entiers (plus petite unité monétaire, ex. centimes). `type` est contraint par `CHECK(type IN ('income','expense','transfer'))` au niveau DB. `recurring` est stocké comme `INTEGER` (`0`/`1`), mappé sur un `bool` PHP.

---

## Liste d'autorisation des types de transaction

Le contrôleur valide `type` à l'aide d'une liste d'autorisation explicite :

```php
if (!in_array($type, ['income', 'expense'], true)) {
    $errors[] = new ValidationError('type', 'Type must be income or expense.', 'invalid_value');
}
```

Seuls `income` et `expense` sont acceptés via l'API. Le type `transfer` est défini en interne par `TransferFundsUseCase` — les appelants ne peuvent pas l'injecter directement via `POST /accounts/{id}/transactions`.

---

## Mise à jour du solde : pattern lecture-puis-mise-à-jour

`POST /accounts/{id}/transactions` met à jour le solde du compte après avoir enregistré la transaction :

```php
$delta = $type === 'income' ? $amount : -$amount;
$this->accounts->updateBalance($id, $account->balance + $delta);
```

Le solde est d'abord lu (`findById`), le delta est appliqué en PHP, puis le résultat est réécrit (`updateBalance`). Ceci **n'est pas atomique** — les requêtes concurrentes peuvent créer une condition de course (voir ATK-09).

---

## TransferFundsUseCase : vérification du solde + transaction DB

Les transferts sont enveloppés dans une transaction DB pour assurer la cohérence :

```php
public function execute(int $fromId, int $toId, int $amount, string $description): void
{
    if ($amount <= 0) {
        throw new ValidationException([
            new ValidationError('amount', 'Amount must be greater than zero.', 'out_of_range'),
        ]);
    }

    $this->txManager->transactional(function (DatabaseQueryExecutorInterface $tx) use ($fromId, $toId, $amount, $description): void {
        // Instancier les repos dans le callback avec l'exécuteur de transaction
        $accounts     = new SqliteAccountRepository($tx);
        $transactions = new SqliteTransactionRepository($tx);

        $from = $accounts->findById($fromId);
        $to   = $accounts->findById($toId);

        if ($from === null) {
            throw new ValidationException([new ValidationError('from_account_id', 'Source account not found.', 'not_found')]);
        }
        if ($to === null) {
            throw new ValidationException([new ValidationError('to_account_id', 'Destination account not found.', 'not_found')]);
        }
        if ($from->balance < $amount) {
            throw new ValidationException([new ValidationError('amount', 'Insufficient balance.', 'insufficient_balance')]);
        }

        $accounts->updateBalance($fromId, $from->balance - $amount);
        $accounts->updateBalance($toId, $to->balance + $amount);

        $transactions->create($fromId, $amount, 'transfer', 'transfer', $description, false, $now);
        $transactions->create($toId, $amount, 'transfer', 'transfer', $description, false, $now);
    });
}
```

Les repositories sont instanciés **à l'intérieur** de la closure de transaction avec l'exécuteur `$tx` — cela assure que toutes les lectures et écritures partagent la même connexion et frontière de transaction. Si une étape lève une exception, toute la transaction est annulée.

La garde interdisant un transfert vers le même compte se trouve dans le contrôleur :
```php
if ($fromId === $toId && $fromId > 0) {
    $errors[] = new ValidationError('to_account_id', 'Cannot transfer to the same account.', 'invalid_value');
}
```

---

## Listing de transactions multi-filtres

`GET /accounts/{id}/transactions` prend en charge plusieurs filtres simultanés :

```php
$category  = QueryStringParser::string($req, 'category');
$minAmount = QueryStringParser::int($req, 'min_amount');
$maxAmount = QueryStringParser::int($req, 'max_amount');
$recurring = QueryStringParser::bool($req, 'recurring');
```

`QueryStringParser::int()` retourne `null` quand le paramètre est absent : aucun filtre n'est alors appliqué. `QueryStringParser::bool()` retourne `null` quand absent, `true` pour `"true"/"1"`, `false` pour `"false"/"0"`.

Le repository construit la clause `WHERE` dynamiquement :

```php
if ($category !== null)  { $where[] = 'category = ?'; $params[] = $category; }
if ($minAmount !== null) { $where[] = 'amount >= ?';  $params[] = $minAmount; }
if ($maxAmount !== null) { $where[] = 'amount <= ?';  $params[] = $maxAmount; }
if ($recurring !== null) { $where[] = 'recurring = ?'; $params[] = (int) $recurring; }
```

---

## Agrégation du résumé par catégorie

`GET /accounts/{id}/summary` retourne le solde et les totaux groupés par catégorie :

```php
return $this->json->create([
    'balance'             => $account->balance,
    'income_by_category'  => $incomeByCategory,
    'expense_by_category' => $expenseByCategory,
]);
```

Le repository utilise `GROUP BY category` avec `SUM(amount)` :

```sql
SELECT category, SUM(amount) AS total
FROM transactions
WHERE account_id = ? AND type = ?
GROUP BY category
ORDER BY total DESC
```

---

## ATK — Test d'attaque dans l'esprit d'un cracker (FT244)

### ATK-01 — Pas d'authentification : comptes et transactions sont publics

**Attaque** : Lister tous les comptes sans aucun identifiant.

```bash
curl -s http://localhost:8200/accounts
curl -s http://localhost:8200/accounts/1/transactions
```

**Observé** : Les deux endpoints retournent des données sans authentification. N'importe quel appelant peut énumérer tous les comptes et leurs soldes.

**Verdict** : **EXPOSED** — ajouter une authentification (clé API, JWT, ou session) à tous les endpoints. Les comptes devraient être cloisonnés par utilisateur.

---

### ATK-02 — Créer un compte avec un solde initial négatif

**Attaque** : Contourner la vérification de solde négatif.

```json
{"name": "Attack", "initial_balance": -99999}
```

**Observé** : La vérification `$initialBalance < 0` se déclenche → `422 Unprocessable Entity` avec erreur `out_of_range`.

**Verdict** : **BLOCKED** — la garde explicite rejette les soldes initiaux négatifs.

---

### ATK-03 — Une dépense rend le solde du compte négatif

**Attaque** : Enregistrer une dépense supérieure au solde du compte via une transaction directe.

```bash
# Le compte a un solde de 100
curl -X POST /accounts/1/transactions \
  -d '{"amount": 99999, "type": "expense", "category": "food"}'
```

**Observé** : Le gestionnaire `createTransaction` lit le solde puis soustrait le montant sans vérifier que le solde est suffisant. `100 - 99999 = -99899` — le solde est écrit comme entier négatif.

**Verdict** : **EXPOSED** — `POST /accounts/{id}/transactions` n'applique pas de contrainte de solde non négatif. Seul `POST /transfers` (via `TransferFundsUseCase`) vérifie `if ($from->balance < $amount)`. Ajouter une vérification de suffisance du solde dans `createTransaction` pour les transactions de dépense.

---

### ATK-04 — Injection SQL via category ou description

**Attaque** : Incorporer des métacaractères SQL dans `category` ou `description`.

```json
{"amount": 1, "type": "income", "category": "'; DROP TABLE transactions; --"}
```

**Observé** : Toutes les valeurs sont liées à des paramètres `?`. Aucune chaîne n'est concaténée au SQL. Le payload d'injection est stocké comme texte littéral.

**Verdict** : **BLOCKED** — les requêtes paramétrées empêchent l'injection SQL.

---

### ATK-05 — Montant float : troncation par cast `(int)`

**Attaque** : Envoyer un montant en virgule flottante.

```json
{"amount": 1.9, "type": "income", "category": "x"}
```

**Observé** : `(int) $body['amount']` tronque `1.9` en `1`. Le montant `1.9` est silencieusement accepté et stocké comme `1`. Un appelant s'attendant à ce que `1.9` soit rejeté (ou arrondi à `2`) serait surpris.

**Verdict** : **PARTIALLY BLOCKED** — les floats non entiers sont acceptés et silencieusement tronqués. Utiliser `is_int($body['amount'])` pour rejeter explicitement les types non entiers et retourner `422` pour `1.9`.

---

### ATK-06 — Montant nul ou négatif

**Attaque** : Soumettre `amount: 0` ou `amount: -100`.

```json
{"amount": 0, "type": "income", "category": "x"}
{"amount": -100, "type": "income", "category": "x"}
```

**Observé** : La vérification `$amount <= 0` se déclenche pour les deux → `422 Unprocessable Entity`.

**Verdict** : **BLOCKED** — la garde explicite rejette les montants nuls et négatifs.

---

### ATK-07 — Transfert vers le même compte

**Attaque** : Transférer des fonds d'un compte vers lui-même.

```json
{"from_account_id": 1, "to_account_id": 1, "amount": 100}
```

**Observé** : `$fromId === $toId && $fromId > 0` se déclenche → `422 Unprocessable Entity` avec erreur `invalid_value` sur `to_account_id`.

**Verdict** : **BLOCKED** — le transfert vers le même compte est explicitement rejeté.

---

### ATK-08 — Transfert avec des fonds insuffisants

**Attaque** : Transférer plus que le solde du compte source.

```json
{"from_account_id": 1, "to_account_id": 2, "amount": 99999}
```

**Observé** : Dans la transaction, `$from->balance < $amount` se déclenche → `ValidationException` avec `insufficient_balance` → la transaction est annulée → `422`. Aucun solde ne change.

**Verdict** : **BLOCKED** — `TransferFundsUseCase` vérifie le solde dans la transaction DB. L'annulation assure l'atomicité.

---

### ATK-09 — Condition de course sur une transaction de dépense directe

**Attaque** : Soumettre deux requêtes de dépense concurrentes qui passeraient chacune une vérification du solde (inexistante à ce jour) mais qui, ensemble, dépassent le solde.

**Observé** : `createTransaction` utilise un pattern lecture-puis-mise-à-jour sans transaction :
1. Thread A lit `balance = 100`
2. Thread B lit `balance = 100`
3. Thread A enregistre une dépense de 80 → écrit `balance = 20`
4. Thread B enregistre une dépense de 80 → écrit `balance = 20` (devrait être -60)

La colonne `balance` se retrouve à `20` au lieu de la valeur correcte `-60` — mais, plus grave encore, la contrainte métier (solde non négatif) n'est jamais appliquée pour les transactions directes, de sorte que ce chemin peut mettre un compte à découvert même sans condition de course.

**Verdict** : **EXPOSED** — le chemin `createTransaction` ne vérifie pas le solde et ne s'exécute pas dans une transaction. Pour corriger : (1) ajouter `if ($type === 'expense' && $account->balance < $amount) → 422`, et (2) envelopper la lecture-puis-mise-à-jour dans une transaction DB.

---

### ATK-10 — Accéder aux transactions d'un autre compte (pas de propriété)

**Attaque** : Lire les transactions appartenant au compte d'un autre utilisateur.

```bash
curl -s http://localhost:8200/accounts/2/transactions
```

**Observé** : L'endpoint retourne toutes les transactions du compte 2 sans vérification de propriété. Comme il n'y a pas d'authentification, n'importe quel appelant peut lire n'importe quel compte.

**Verdict** : **EXPOSED** (même cause racine qu'ATK-01). Les comptes doivent être rattachés à un utilisateur authentifié — `WHERE account_id = ? AND owner_id = ?`.

---

### ATK-11 — Champ `recurring` : coercition truthy

**Attaque** : Envoyer des valeurs non booléennes pour `recurring`.

```json
{"amount": 1, "type": "income", "category": "x", "recurring": "yes"}
{"amount": 1, "type": "income", "category": "x", "recurring": 1}
{"amount": 1, "type": "income", "category": "x", "recurring": 0}
```

**Observé** : `(bool) $body['recurring']` convertit `"yes"` → `true`, `1` → `true`, `0` → `false`. Toute chaîne évaluée comme vraie (truthy) définit `recurring = true`. Il n'y a pas de vérification stricte `is_bool()`.

**Verdict** : **PARTIALLY BLOCKED** — les types non booléens sont silencieusement convertis. Utiliser `is_bool($body['recurring'])` pour imposer strictement le type et retourner `422` pour une entrée non booléenne.

---

### ATK-12 — ID de compte non numérique dans le chemin

**Attaque** : Passer un ID sous forme de chaîne dans le paramètre de chemin.

```
GET /accounts/abc/transactions
GET /accounts/1.5/transactions
```

**Observé** : `(int) 'abc'` = `0`, `(int) '1.5'` = `1`.
- `abc` → `findById(0)` → retourne `null` → `404 Not Found`.
- `1.5` → `findById(1)` → si le compte 1 existe, le retourne silencieusement.

**Verdict** : **PARTIALLY BLOCKED** — les chaînes non numériques aboutissent à un 404. Les chaînes représentant un float sont silencieusement tronquées. Ajouter la validation `ctype_digit()` pour une vérification stricte des paramètres de chemin.

---

## Récapitulatif ATK

| # | Vecteur d'attaque | Verdict |
|---|-------------------|---------|
| ATK-01 | Pas d'authentification (tous les endpoints publics) | EXPOSED |
| ATK-02 | Solde initial négatif | BLOCKED |
| ATK-03 | Une dépense rend le solde négatif | EXPOSED |
| ATK-04 | Injection SQL via category/description | BLOCKED |
| ATK-05 | Montant float silencieusement tronqué | PARTIALLY BLOCKED |
| ATK-06 | Montant nul ou négatif | BLOCKED |
| ATK-07 | Transfert vers le même compte | BLOCKED |
| ATK-08 | Transfert avec des fonds insuffisants | BLOCKED |
| ATK-09 | Condition de course sur une dépense directe | EXPOSED |
| ATK-10 | Accès aux données d'un autre compte (pas de propriété) | EXPOSED |
| ATK-11 | Conversion des valeurs non booléennes de `recurring` | PARTIALLY BLOCKED |
| ATK-12 | ID de compte non numérique | PARTIALLY BLOCKED |

**Vraies vulnérabilités à corriger avant la production** :
1. **ATK-01 / ATK-10** — Ajouter l'authentification et la propriété des comptes par utilisateur
2. **ATK-03 / ATK-09** — Ajouter une vérification de la suffisance du solde et une transaction DB dans `createTransaction`
3. **ATK-05** — Remplacer le cast `(int)` par la vérification `is_int()` pour l'application stricte des types
4. **ATK-11** — Remplacer le cast `(bool)` par la vérification `is_bool()`
5. **ATK-12** — Ajouter une garde `ctype_digit()` pour les paramètres de chemin ID

---

## Guides associés

- [`credit-ledger.md`](credit-ledger.md) — grand livre en ajout seul avec direction ±1 et InsufficientCreditsException
- [`multi-currency-wallet.md`](multi-currency-wallet.md) — gestion de solde multi-devises
- [`transactions.md`](transactions.md) — patterns DatabaseTransactionManagerInterface
- [`note-management-ownership.md`](note-management-ownership.md) — propriété de ressource par utilisateur avec prévention IDOR
