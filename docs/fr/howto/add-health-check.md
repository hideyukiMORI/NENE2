# Ajouter un health check

Ce guide montre comment étendre l'endpoint `GET /health` avec des health checks portant sur les dépendances
en utilisant `HealthCheckInterface`.

**Prérequis** : Vous avez une application NENE2 fonctionnelle. Sinon, commencez par le [Tutoriel](../tutorial/first-api.md).

---

## Fonctionnement des health checks

`GET /health` retourne toujours un payload de base :

```json
{ "service": "NENE2", "status": "ok", "timestamp": "2026-05-18T12:00:00+00:00" }
```

Lorsque vous enregistrez des implémentations de `HealthCheckInterface`, l'endpoint ajoute une map `checks` :

- Tous les checks réussissent → `200 OK`, `"status": "ok"`, chaque check affiche `"ok"`
- Un check échoue → `503 Service Unavailable`, `"status": "degraded"`, le check en échec affiche `"error"`

---

## Démarrage rapide

Implémentez `HealthCheckInterface` et passez-la à `RuntimeApplicationFactory` :

```php
use Nene2\Http\HealthCheckInterface;
use Nene2\Http\HealthStatus;
use Nene2\Http\RuntimeApplicationFactory;
use Nyholm\Psr7\Factory\Psr17Factory;

final class CacheHealthCheck implements HealthCheckInterface
{
    // La valeur retournée par name() devient la clé dans la map "checks".
    public function name(): string { return 'cache'; }

    public function check(): HealthStatus
    {
        return $this->ping() ? HealthStatus::Ok : HealthStatus::Error;
    }

    private function ping(): bool { /* ... */ return true; }
}

$psr17 = new Psr17Factory();
$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    healthChecks: [new CacheHealthCheck()],
))->create();
```

**Réponse saine** (`200 OK`) :

```json
{
  "service": "NENE2",
  "status": "ok",
  "timestamp": "2026-05-18T12:00:00+00:00",
  "checks": { "cache": "ok" }
}
```

**Réponse dégradée** (`503 Service Unavailable`) :

```json
{
  "service": "NENE2",
  "status": "degraded",
  "timestamp": "2026-05-18T12:00:00+00:00",
  "checks": { "cache": "error" }
}
```

---

## Utiliser l'implémentation de référence DatabaseHealthCheck

`src/Example/Health/DatabaseHealthCheck` est un check prêt à l'emploi pour la connectivité PDO.
Il fait partie de `src/Example/` — copiez-le et adaptez-le à votre propre projet.

```php
use Nene2\Example\Health\DatabaseHealthCheck;

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    healthChecks: [new DatabaseHealthCheck($pdoConnection)],
))->create();
```

Le check exécute `SELECT 1` et retourne `HealthStatus::Ok` en cas de succès et `HealthStatus::Error` en cas d'exception.

> **Remarque** : `DatabaseHealthCheck` se trouve dans `src/Example/` — c'est une implémentation de référence,
> pas une surface d'API stable. Copiez-la dans votre application et adaptez-la à vos besoins.

---

## Plusieurs health checks

Passez autant de checks que nécessaire. Chacun s'exécute indépendamment ; tout échec dégrade le statut global.

```php
$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    healthChecks: [
        new DatabaseHealthCheck($pdoConnection),
        new CacheHealthCheck($redis),
        new ExternalApiHealthCheck($httpClient),
    ],
))->create();
```

Réponse lorsque la base de données est saine mais que le check du cache échoue :

```json
{
  "service": "NENE2",
  "status": "degraded",
  "timestamp": "2026-05-18T12:00:00+00:00",
  "checks": {
    "database": "ok",
    "cache": "error",
    "external-api": "ok"
  }
}
```

---

## Gérer les exceptions dans les checks

Si `check()` lève une exception, le framework la traite comme un retour de `HealthStatus::Error` — le statut devient `"degraded"`,
le check affiche `"error"`. Vous n'avez pas besoin de capturer les exceptions dans `check()`.

---

## Étape suivante

Consultez [Endpoints HTTP](../reference/http-endpoints.md) pour le schéma complet de la réponse de `/health`,
ou [Ajouter la limitation de débit](./add-rate-limiting.md) pour vous protéger contre un nombre excessif de requêtes.
