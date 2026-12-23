# How-to : Isolation de tenant et prévention IDOR cross-tenant

**FT179 — isolationlog**

Ce guide montre comment prévenir les fuites de données cross-tenant dans les API multi-tenant :
requêtes SQL limitées au tenant, identité basée sur les en-têtes, et prévention d'injection dans le corps.

---

## La menace : IDOR cross-tenant

Dans un système multi-tenant, chaque ressource appartient à un tenant.
Un attaquant qui contrôle un compte tenant sonde des ID appartenant à d'autres tenants :

```
GET /notes/42          X-Tenant-Id: 2   ← l'attaquant est le tenant 2
                                         la note 42 appartient au tenant 1
```

Si le serveur retourne la note, l'attaquant a lu les données d'un autre tenant —
une **Insecure Direct Object Reference (IDOR)** à la frontière entre tenants.

---

## Le pattern d'isolation

### 1. Limiter toutes les lectures au tenant au niveau SQL

Ne jamais interroger par ID seul. Toujours ajouter `AND tenant_id = ?` :

```php
// ❌ INCORRECT — ID seul, lisible cross-tenant
'SELECT * FROM notes WHERE id = ?'

// ✅ CORRECT — ID + tenant imposé en SQL
'SELECT * FROM notes WHERE id = ? AND tenant_id = ?'
```

Cela retourne `null` pour un accès cross-tenant, ce qui se traduit par un 404.
L'attaquant n'apprend rien sur la note 42 — pas même si elle existe.

### 2. Les requêtes de liste sont toujours limitées au tenant

```php
// ❌ INCORRECT — pourrait être augmenté par injection ?tenant_id=...
'SELECT * FROM notes ORDER BY id DESC LIMIT ?'

// ✅ CORRECT — WHERE tenant_id = ? n'est jamais facultatif
'SELECT * FROM notes WHERE tenant_id = ? ORDER BY id DESC LIMIT ?'
```

### 3. DELETE utilise le même pattern

```sql
DELETE FROM notes WHERE id = ? AND tenant_id = ?
```

`rowCount()` retourne 0 si la note n'appartient pas au tenant → 404.

---

## Identité de tenant basée sur les en-têtes

Utiliser les en-têtes `X-Tenant-Id` + `X-User-Id` pour les endpoints limités au tenant.
Valider les deux avec `V::userId()` (ctype_digit + garde de débordement + > 0) :

```php
private function resolveTenantUser(ServerRequestInterface $request): array
{
    $tenantId = V::userId($request->getHeaderLine('X-Tenant-Id'));
    $userId   = V::userId($request->getHeaderLine('X-User-Id'));

    return [$tenantId, $userId];
}
```

`V::userId()` rejette :
- La chaîne vide (`ctype_digit('') === false`)
- Zéro (`id <= 0`)
- Les négatifs (`'-'` échoue au test `ctype_digit`)
- Les chaînes représentant un flottant (`'1.5'` échoue au test `ctype_digit`)
- Les débordements : 19 chiffres ou plus (garde strlen > 18)
- Les tentatives d'injection SQL (`'1 OR 1=1'` échoue au test `ctype_digit`)

---

## Prévention de l'injection dans le corps

Les attaquants peuvent inclure `tenant_id` dans le corps POST pour tenter
d'assigner une ressource à un tenant différent :

```json
POST /notes
X-Tenant-Id: 1
{ "content": "Injection", "tenant_id": 99 }
```

**Ne jamais lire `tenant_id` depuis le corps.** Toujours utiliser l'en-tête validé par le serveur :

```php
// ATK-04 : body['tenant_id'] n'est jamais lu — toujours utiliser $tenantId depuis l'en-tête
$note = $this->notes->create($tenantId, $userId, $content, date('c'));
//                            ^^^^^^^^^
//                            depuis V::userId(X-Tenant-Id), pas depuis $body
```

---

## Vérification d'existence du tenant à l'écriture

Avant de créer une ressource, vérifier que le tenant existe :

```php
if (!$this->tenants->exists($tenantId)) {
    return $this->responseFactory->create(['error' => 'Tenant not found.'], 422);
}
```

Sans cette vérification, des notes seraient créées pour des ID de tenant fantômes qui n'existent pas
dans la table tenants, rompant l'intégrité référentielle.

---

## Liste de contrôle d'attaque (ATK-01 à ATK-12)

| # | Test | Résultat attendu |
|---|------|---------|
| ATK-01 | Aucun en-tête d'authentification | 401 |
| ATK-02 | GET cross-tenant (IDOR) | 404 — la note existe mais pas pour ce tenant |
| ATK-03 | X-Tenant-Id : `"1"`, `1.5`, `+1`, `1 OR 1=1` | 401 — V::userId rejette |
| ATK-04 | Corps POST contient `tenant_id: 99` | 201 — tenant_id du corps ignoré |
| ATK-05 | DELETE cross-tenant | 404 — note non supprimée |
| ATK-06 | X-Tenant-Id : `0`, `-1` | 401 |
| ATK-07 | X-Tenant-Id : débordement 20 chiffres | 401 |
| ATK-08 | Création de tenant sans X-Admin-Key | 401 |
| ATK-09 | Mauvais X-Admin-Key | 401 |
| ATK-10 | Note pour un ID de tenant inexistant | 422 |
| ATK-11 | Liste : T1 voit uniquement ses propres notes, pas celles de T2 | Imposé par SQL WHERE tenant_id |
| ATK-12 | `?limit=-1`, `?limit=10.5`, limit 20 chiffres | 422 — gardes V::queryInt |

---

## Stratégie de réponse : 404 et non 403

En cas de tentative d'accès cross-tenant, retourner **404** — pas 403 Forbidden.

- `403` révèle l'existence de la ressource : « la ressource existe mais vous ne pouvez pas y accéder »
- `404` ne révèle rien : « cette ressource n'existe pas pour ce tenant »

Cela empêche les attaquants d'énumérer les ressources des autres tenants.
