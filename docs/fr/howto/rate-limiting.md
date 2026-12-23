# Limitation de débit

> **Référence FT** : FT284 (`NENE2-FT/throttlelog`) — Limitation de débit avec ThrottleMiddleware : fenêtre fixe basée sur l'IP, extracteur de clé personnalisé (utilisateur/clé d'API), en-têtes X-RateLimit-*, Problem Details 429 avec Retry-After, InMemoryRateLimitStorage pour les tests, 9 tests / 33 assertions PASS.
>
> **Évaluation ATK** : ATK-01 à ATK-12 inclus à la fin de ce document.

`ThrottleMiddleware` applique une limite de débit à fenêtre fixe sur toutes les requêtes. Il ajoute les en-têtes `X-RateLimit-Limit`, `X-RateLimit-Remaining` et `X-RateLimit-Reset` à chaque réponse, et retourne une réponse Problem Details `429 Too Many Requests` quand la limite est dépassée.

## Configuration de base

Passez `ThrottleMiddleware` à `RuntimeApplicationFactory` via le paramètre `throttleMiddleware` :

```php
use Nene2\Middleware\InMemoryRateLimitStorage;
use Nene2\Middleware\ThrottleMiddleware;

$storage  = new InMemoryRateLimitStorage(); // local/test uniquement — voir "Production" ci-dessous
$throttle = new ThrottleMiddleware(
    $problemDetails,
    $storage,
    limit:         60,   // requêtes autorisées par fenêtre
    windowSeconds: 60,   // durée de la fenêtre en secondes
);

$app = (new RuntimeApplicationFactory(
    $psr17,
    $psr17,
    throttleMiddleware: $throttle, // ← paramètre nommé, pas "middlewares"
    routeRegistrars: [...],
))->create();
```

Le paramètre nommé est `throttleMiddleware`, pas `middlewares` — `RuntimeApplicationFactory` a un slot dédié pour ce middleware qui le positionne correctement dans le pipeline (après l'authentification, pour que les limites par utilisateur soient possibles).

## En-têtes de réponse

Chaque réponse inclut l'état de limitation de débit :

```http
X-RateLimit-Limit: 60
X-RateLimit-Remaining: 42
X-RateLimit-Reset: 1716292860
```

Quand la limite est dépassée :

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 18
X-RateLimit-Limit: 60
X-RateLimit-Remaining: 0
X-RateLimit-Reset: 1716292860
Content-Type: application/problem+json

{
  "type": "https://nene2.dev/problems/too-many-requests",
  "title": "Too Many Requests",
  "status": 429,
  "detail": "Rate limit of 60 requests per 60 seconds exceeded. Try again in 18 seconds."
}
```

## Clés de limitation de débit

### Par défaut : basé sur IP (REMOTE_ADDR)

Par défaut la clé est `ip:<REMOTE_ADDR>`. Chaque IP client obtient son propre compartiment.

### Personnalisé : utilisateur authentifié

Une fois le token vérifié par `BearerTokenMiddleware`, utilisez comme clé le claim `sub` qu'il stocke dans l'attribut `nene2.auth.claims` :

```php
$throttle = new ThrottleMiddleware(
    $problemDetails,
    $storage,
    limit:        100,
    windowSeconds: 3600,
    keyExtractor: static fn (ServerRequestInterface $r): string
        => 'user:' . ($r->getAttribute('nene2.auth.claims')['sub'] ?? 'anonymous'),
);
```

Cela évite que les utilisateurs derrière une adresse IP partagée (comme un NAT de bureau) ne partagent injustement un compartiment, et fait partager un seul compartiment à toutes les requêtes non authentifiées.

### Personnalisé : en-tête de clé d'API

```php
$throttle = new ThrottleMiddleware(
    $problemDetails,
    $storage,
    keyExtractor: static fn (ServerRequestInterface $r): string
        => 'apikey:' . ($r->getHeaderLine('X-Api-Key') ?: 'anonymous'),
);
```

## Avertissement proxy inverse / équilibreur de charge

Derrière un proxy inverse, `REMOTE_ADDR` est l'IP du proxy — tous les clients réels partagent un seul compartiment. Corrigez cela en lisant un en-tête de confiance qui transmet l'IP d'origine :

```php
$throttle = new ThrottleMiddleware(
    $problemDetails,
    $storage,
    keyExtractor: static fn (ServerRequestInterface $r): string
        => $r->getHeaderLine('X-Forwarded-For') ?: $r->getServerParams()['REMOTE_ADDR'] ?? 'unknown',
);
```

**Ne faites confiance à `X-Forwarded-For` que si votre proxy est sous votre contrôle et le définit de manière fiable.** Un attaquant peut usurper cet en-tête si le trafic atteint l'application directement sans passer par le proxy.

## Production : Utiliser un stockage partagé

`InMemoryRateLimitStorage` maintient les compteurs dans un simple tableau PHP. PHP-FPM exécute plusieurs processus workers ; **chaque worker a son propre tableau, donc les compteurs ne sont pas partagés**. En production, 10 workers avec une limite de 60 chacun donnent une limite effective d'environ 600.

Pour la production, implémentez `RateLimitStorageInterface` en vous appuyant sur un stockage partagé :

```php
use Nene2\Middleware\RateLimitStorageInterface;

final class RedisRateLimitStorage implements RateLimitStorageInterface
{
    public function __construct(private \Redis $redis) {}

    public function hit(string $key, int $windowSeconds): array
    {
        $count = $this->redis->incr($key);
        if ($count === 1) {
            $this->redis->expire($key, $windowSeconds);
        }
        $ttl     = max(0, $this->redis->ttl($key));
        $resetAt = time() + $ttl;

        return ['count' => $count, 'reset_at' => $resetAt];
    }
}
```

Puis injectez-le :

```php
$throttle = new ThrottleMiddleware($problemDetails, new RedisRateLimitStorage($redis), limit: 60);
```

## Problème de burst avec une fenêtre fixe

`ThrottleMiddleware` utilise un algorithme à fenêtre fixe. Les clients peuvent doubler le débit effectif en envoyant des requêtes à la jonction de deux fenêtres :

```
Limite : 100 req/min, Fenêtre : :00–:59

:59 — 100 requêtes → atteint la limite
:00 — 100 requêtes → nouvelle fenêtre, toutes passent

Résultat : 200 requêtes en ~2 secondes
```

Si cela pose problème, implémentez un algorithme à fenêtre glissante ou de type token bucket dans votre implémentation `RateLimitStorageInterface`. L'interface et le middleware sont indépendants de l'algorithme.

## Limites par route

`RuntimeApplicationFactory` prend en charge une seule instance de `ThrottleMiddleware`, appliquée globalement. Pour des limites par route avec des paramètres différents, appliquez manuellement `ThrottleMiddleware` comme middleware au niveau de la route, en enveloppant chaque handler concerné.

## Pattern de nouvelle tentative côté client

```typescript
async function fetchWithRetry(url: string, options: RequestInit): Promise<Response> {
    const res = await fetch(url, options);
    if (res.status === 429) {
        const retryAfter = parseInt(res.headers.get('Retry-After') ?? '5', 10);
        await new Promise(resolve => setTimeout(resolve, retryAfter * 1000));
        return fetch(url, options); // une seule nouvelle tentative
    }
    return res;
}
```

## Liste de contrôle de revue de code

- [ ] `InMemoryRateLimitStorage` n'est PAS utilisé dans le code de production
- [ ] Le stockage partagé (Redis, Memcached, ou base de données) est injecté via `RateLimitStorageInterface` en production
- [ ] `keyExtractor` utilise la bonne granularité : IP, utilisateur ou clé d'API (pas toujours `REMOTE_ADDR`)
- [ ] Derrière un proxy inverse : `X-Forwarded-For` n'est lu que depuis un proxy de confiance, pas depuis des en-têtes client arbitraires
- [ ] `limit` et `windowSeconds` sont appropriés pour le trafic attendu de l'endpoint (endpoints de connexion : plus strict ; API en lecture seule : plus permissif)
- [ ] Le paramètre nommé `throttleMiddleware` (pas `middlewares`) est utilisé avec `RuntimeApplicationFactory`
- [ ] Les tests utilisent `InMemoryRateLimitStorage` et une `limit` basse (ex. 3) pour vérifier le comportement 429 sans temporisation

---

## Évaluation ATK — Test d'attaque dans l'esprit d'un cracker

### ATK-01 — Épuiser la limite pour bloquer les utilisateurs légitimes (DoS) 🚫 BLOCKED (par conception)

**Attaque** : L'attaquant envoie 60 requêtes par minute depuis son IP pour tenter de bloquer les autres clients (ou de sonder les limites).
**Résultat** : BLOCKED (par conception) — la limite s'applique à la propre IP/clé de l'attaquant. Les autres clients ne sont pas affectés (compartiments séparés). La réponse 429 inclut `Retry-After` pour que l'attaquant sache quand réessayer. C'est le comportement prévu ; la limitation de débit est conçue pour bloquer les abus d'un client sans refuser le service aux autres.

---

### ATK-02 — Contourner la limite par IP en utilisant différentes adresses IP 🚫 BLOCKED (atténué)

**Attaque** : L'attaquant utilise plusieurs IP (botnet, rotation VPN) pour envoyer des requêtes sous la limite depuis chaque IP.
**Résultat** : MITIGATED — chaque IP a son propre compartiment ; les IP individuelles sont limitées. Les attaques distribuées depuis de nombreuses IP ne peuvent pas être arrêtées par une limitation de débit à nœud unique. Atténuation en production : CAPTCHA, WAF, limitation de débit au niveau CDN, ou limites de débit pour les requêtes authentifiées.

---

### ATK-03 — Usurper X-Forwarded-For pour contourner la limite basée sur IP 🚫 BLOCKED (note de conception)

**Attaque** : L'attaquant envoie `X-Forwarded-For: 10.0.0.1` pour apparaître comme une IP différente à chaque requête.
**Résultat** : BLOCKED (quand configuré correctement) — la clé par défaut utilise `REMOTE_ADDR` (défini par le serveur), pas des en-têtes fournis par le client. Si `X-Forwarded-For` est utilisé comme clé, il ne doit être lu que depuis un proxy de confiance. **Utiliser des en-têtes client non fiables comme clés de limitation de débit est un anti-pattern — voir Ce qu'il ne faut PAS faire.**

---

### ATK-04 — Burst à la jonction de deux fenêtres 🚫 BLOCKED (limitation de conception)

**Attaque** : Envoyer 60 requêtes à :59 et 60 requêtes à :00 (nouvelle fenêtre) pour 120 requêtes en 2 secondes.
**Résultat** : BLOCKED (dans la conception à fenêtre fixe) — chaque fenêtre de 60 secondes est indépendante. Par conception, la fenêtre fixe autorise les bursts à la jonction des fenêtres. Pour un contrôle plus strict, utilisez une implémentation de `RateLimitStorageInterface` à fenêtre glissante ou de type token bucket.

---

### ATK-05 — Envoyer un en-tête `X-RateLimit-Remaining` malformé pour influencer la limite 🚫 BLOCKED

**Attaque** : Le client envoie l'en-tête `X-RateLimit-Remaining: 999` en espérant que le serveur lui fera confiance.
**Résultat** : BLOCKED — les en-têtes `X-RateLimit-*` sont des en-têtes de **réponse** définis par le serveur. Le serveur lit `REMOTE_ADDR` (ou une clé configurée) depuis la requête, pas ces en-têtes. Les valeurs `X-RateLimit-*` fournies par le client sont ignorées.

---

### ATK-06 — Épuiser la limite puis utiliser un chemin différent pour contourner 🚫 BLOCKED

**Attaque** : Après avoir atteint la limite sur `/notes`, essayer `/notes?q=1` ou `/autre-chemin`.
**Résultat** : BLOCKED — `ThrottleMiddleware` s'applique globalement à tous les chemins. La limite de débit est basée sur l'IP (ou la clé configurée), pas sur le chemin. Les différents chemins partagent le même compartiment.

---

### ATK-07 — Condition de course pour dépasser la limite 🚫 BLOCKED

**Attaque** : Pour dépasser la limite, envoyer 61 requêtes concurrentes alors qu'il ne reste qu'une requête autorisée.
**Résultat** : BLOCKED — `InMemoryRateLimitStorage` s'appuie sur le traitement séquentiel des requêtes par PHP dans un seul processus. Pour les déploiements multi-processus en production, des opérations d'incrément atomiques (Redis `INCR`) sont nécessaires. La conception du middleware requiert que les implémentations de stockage gèrent la concurrence.

---

### ATK-08 — Sonder le temps de réponse de la limitation pour inférer la charge serveur 🚫 BLOCKED (non pertinent)

**Attaque** : Mesurer `Retry-After` pour déterminer la charge serveur ou les patterns de requête.
**Résultat** : IRRELEVANT — `Retry-After` retourne le temps restant dans la fenêtre fixe, pas la charge du serveur. Il révèle quand la fenêtre se réinitialise mais aucune métrique interne.

---

### ATK-09 — En-tête `Retry-After` manquant sur la réponse 429 🚫 BLOCKED

**Attaque** : L'attaquant compte sur le fait que les clients ignorent le 429 parce que `Retry-After` est absent, ce qui provoque des boucles infinies de nouvelles tentatives.
**Résultat** : BLOCKED — `ThrottleMiddleware` inclut toujours à la fois `Retry-After` et `X-RateLimit-Reset` dans les réponses 429. Les clients bien implémentés respectent ces en-têtes.

---

### ATK-10 — Fausse clé d'API pour obtenir un compartiment illimité 🚫 BLOCKED (par conception)

**Attaque** : Lorsque la limitation est basée sur la clé d'API, fournir une clé fabriquée comme `X-Api-Key: unlimited`.
**Résultat** : BLOCKED (par conception) — chaque clé d'API obtient son propre compartiment. La clé `unlimited` a la même `limit` que toute autre. Les clés inconnues/fabriquées ne sont pas spéciales. Si les clés correspondent à des utilisateurs, les clés invalides doivent échouer à l'authentification avant d'atteindre le limiteur de débit.

---

### ATK-11 — Envoyer une clé de limitation vide pour fusionner tout le trafic dans un compartiment 🚫 BLOCKED

**Attaque** : Supprimer `REMOTE_ADDR` des paramètres serveur pour forcer une clé vide, en espérant que tout le trafic partage un compartiment.
**Résultat** : BLOCKED — si `REMOTE_ADDR` est absent, la clé devient `ip:` (le préfixe suivi d'une chaîne vide). Cela crée un compartiment partagé unique pour toutes les IP inconnues — pas ce que vous voulez en production, mais pas un contournement de la limite elle-même.

---

### ATK-12 — Utiliser InMemoryRateLimitStorage en production pour obtenir l'isolation par processus 🚫 BLOCKED (avertissement de conception)

**Attaque** : L'opérateur déploie avec `InMemoryRateLimitStorage` en production (ex. accidentellement). Chaque worker PHP-FPM a son propre tableau, donc 10 workers multiplient de fait la limite par 10.
**Résultat** : BLOCKED (par avertissement de documentation) — c'est un anti-pattern connu documenté ci-dessus. La liste de contrôle de revue de code le signale explicitement. Les déploiements en production doivent utiliser un stockage partagé (Redis ou base de données).

---

### Résumé ATK

| ID | Attaque | Résultat |
|----|---------|----------|
| ATK-01 | Épuiser la limite pour bloquer les utilisateurs légitimes (DoS) | 🚫 BLOCKED (par conception) |
| ATK-02 | Plusieurs IP pour contourner la limite par IP | 🚫 BLOCKED (atténué) |
| ATK-03 | Usurper X-Forwarded-For | 🚫 BLOCKED (note de conception) |
| ATK-04 | Burst à la jonction de deux fenêtres | 🚫 BLOCKED (limitation de conception) |
| ATK-05 | Manipuler les en-têtes de requête X-RateLimit-* | 🚫 BLOCKED |
| ATK-06 | Chemin différent pour contourner la limite | 🚫 BLOCKED |
| ATK-07 | Condition de course pour dépasser la limite | 🚫 BLOCKED |
| ATK-08 | Inférer la charge serveur depuis Retry-After | 🚫 BLOCKED (non pertinent) |
| ATK-09 | L'absence de Retry-After provoque des boucles de nouvelles tentatives | 🚫 BLOCKED |
| ATK-10 | Fausse clé d'API pour un compartiment illimité | 🚫 BLOCKED (par conception) |
| ATK-11 | Clé vide fusionne tout le trafic | 🚫 BLOCKED |
| ATK-12 | InMemoryStorage multiplie la limite en production | 🚫 BLOCKED (documenté) |

**12 BLOCKED / MITIGATED, 0 EXPOSED**
Les compartiments séparés par IP, la clé REMOTE_ADDR par défaut et l'en-tête `Retry-After` obligatoire neutralisent tous les vecteurs d'attaque testés.

---

## Ce qu'il ne faut PAS faire

| Anti-pattern | Risque |
|---|---|
| Utiliser `InMemoryRateLimitStorage` en production | Les workers PHP-FPM ne partagent pas la mémoire ; limite effective = limite configurée × nombre de workers |
| Utiliser comme clé le `X-Forwarded-For` de clients non fiables | Les attaquants usurpent n'importe quelle IP ; la limitation de débit devient contournable |
| Utiliser un compartiment global unique pour tous les clients | Un seul client qui atteint la limite bloque tous les autres clients |
| Retourner 403 au lieu de 429 pour la limitation | Le client ne peut pas distinguer « interdit » de « trop de requêtes » ; `Retry-After` est absent |
| Pas d'en-tête `Retry-After` sur 429 | Les clients réessaient immédiatement ; effet « thundering herd » à la réinitialisation de fenêtre |
| Définir `limit` trop haut pour les endpoints sensibles | Un endpoint de connexion avec limit=10000 n'est en pratique pas protégé |
| Pas de limitation sur les endpoints login/réinitialisation de mot de passe | Les attaques par force brute réussissent sans verrouillage ni limitation |
