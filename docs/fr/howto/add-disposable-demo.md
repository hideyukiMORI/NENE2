# How-to : Ajouter une démo jetable

Ce guide montre comment doter votre produit d'une **démo jetable** : un visiteur
ouvre `GET /demo/{template}`, l'application provisionne une toute nouvelle organisation éphémère,
la remplit avec des données sectorielles réalistes, installe une session authentifiée et redirige
en 302 vers le tenant fraîchement créé. Un sweeper lancé par cron détruit les organisations de démo après un
TTL. « Réinitialiser la démo » consiste simplement à rouvrir l'URL — une nouvelle organisation à
chaque fois.

Le module du framework est `Nene2\Demo`. Il prend en charge l'orchestration indépendante du produit
(gate → throttle/capacité → allocation de slug avec nouvelle tentative en cas de conflit → provision → seed → session)
et la décision de balayage (TTL + dépassement). Vous implémentez cinq petites interfaces qui portent
tout ce qui est spécifique au produit.

**Prérequis** : une application NENE2 fonctionnelle avec un modèle d'organisation multi-tenant
(organisations identifiées par slug) et un moyen de créer et supprimer une organisation.

---

## Ce que le framework fournit vs ce que vous implémentez

| Framework (`Nene2\Demo`) | Vous (le produit) |
|---|---|
| `StartDisposableDemoHandler` — l'orchestration HTTP | `DisposableOrgProvisionerInterface` — créer une organisation de démo + admin |
| `DisposableDemoSweeper` — décision TTL / dépassement, `SweepReport` | `DisposableOrgReaperInterface` — détruire une organisation **et ses enfants** |
| `CountingDemoCapacityGuard` — plafond à la création + throttle par IP | `DemoSessionSeaterInterface` — transmission de l'authentification + redirection |
| `DemoConfig` — réglages `DEMO_*` typés sur `AppConfig::$demo` | `DemoDataSeederInterface` — données seed sectorielles |
| `DemoRouteRegistrar` — enregistre `GET /demo/{template}` | `DemoTemplateKeyInterface` — votre enum de templates |
| `MinimalDemoErrorPageRenderer` — page d'erreur navigateur sans marque | `DemoErrorPageRendererInterface` — page d'erreur à votre marque (facultative) |

---

## 1. Configurer

Les variables `DEMO_*` sont chargées par `ConfigLoader` dans `AppConfig::$demo`
(un `Nene2\Demo\DemoConfig` typé) — ne les lisez jamais avec `getenv()` :

```bash
DEMO_MODE=1            # analyse stricte : seuls 1/true/yes l'activent ; désactivé par défaut
# DEMO_SLUG_PREFIX=demo-
# DEMO_TTL_HOURS=3
# DEMO_MAX_ORGS=200
# DEMO_SLUG_ATTEMPTS=5
```

Si `DEMO_MODE` n'est pas défini, l'endpoint répond par un simple 404 — vous pouvez livrer le câblage
inactif et l'activer déploiement par déploiement.

## 2. Définir la clé de template

Un enum adossé à des chaînes, qui liste les préréglages sectoriels disponibles pour le seed :

```php
enum DemoTemplate: string implements DemoTemplateKeyInterface
{
    case Kensetsu = 'kensetsu';   // le segment d'URL {template}
    case Seisaku = 'seisaku';

    public function value(): string
    {
        return $this->value;
    }

    public static function tryFromValue(string $value): ?static
    {
        return self::tryFrom($value);
    }
}
```

## 3. Implémenter le provisioner

Une fine enveloppe autour de votre cas d'usage « créer une organisation » existant. Levez
`SlugConflictException` si le slug est déjà pris (le handler réessaie avec un nouveau slug aléatoire),
générez les identifiants admin éphémères en interne et retournez l'id de l'admin — le
framework ne recherche jamais l'admin à partir d'un nom de rôle codé en dur :

```php
final readonly class DemoOrgProvisioner implements DisposableOrgProvisionerInterface
{
    public function __construct(private CreateOrganizationUseCaseInterface $createOrg)
    {
    }

    public function provision(string $slug, string $template): ProvisionedDemoOrg
    {
        try {
            $org = $this->createOrg->execute(null, new CreateOrganizationInput(
                name: $this->companyName($template),
                slug: $slug,
                adminEmail: 'admin@' . $slug . '.demo.local',
                adminPassword: SecureTokenHelper::generate(16),
            ));
        } catch (OrganizationSlugConflictException $e) {
            throw new SlugConflictException($slug, previous: $e);
        }

        return new ProvisionedDemoOrg($org->id, $org->slug, $org->adminUserId);
    }
}
```

## 4. Implémenter le seeder

Le contenu du seed vous appartient entièrement. Deux règles strictes :

- **Écrivez via UNE SEULE connexion injectée** — le même exécuteur que la requête utilise déjà.
  Une seconde connexion PDO vers la même base de données provoque un deadlock sous SQLite (`database is locked`).
- **Chaque ligne porte le `$orgId` explicite** — la route de démo est sans organisation à l'entrée,
  le seed est donc une écriture cross-tenant délibérée dans l'organisation que vous venez de créer.
  Ne vous appuyez jamais ici sur un holder de tenant propre à la requête.

```php
final class DemoDataSeeder implements DemoDataSeederInterface
{
    public function __construct(
        private readonly DatabaseQueryExecutorInterface $query,
        private readonly ClockInterface $clock,
    ) {
    }

    public function seed(int $orgId, DemoTemplateKeyInterface $template): void
    {
        // insérer clients, articles, documents ... ancrés sur $this->clock->now()
    }
}
```

Ancrez les dates du seed sur l'horloge injectée (des dates relatives « ce mois-ci » gardent la démo
à jour en apparence) et ne placez aucun événement historique après la date du jour.

## 5. Implémenter le seater

C'est ici que réside l'authentification de votre produit, totalement isolée. Un produit à session
par cookie émet ses cookies de connexion limités au nouveau tenant et redirige en 302 vers la SPA ;
un produit à JWT Bearer passe la main à la SPA à sa manière :

```php
final readonly class DemoSessionSeater implements DemoSessionSeaterInterface
{
    public function seatAndRedirect(ServerRequestInterface $request, ProvisionedDemoOrg $org): ResponseInterface
    {
        $token = $this->refreshTokens->issue($org->adminUserId, $org->orgId);

        return $this->responseFactory->createResponse(302)
            ->withHeader('Location', '/' . $org->slug . '/dashboard')
            ->withHeader('Cache-Control', 'no-store')
            ->withAddedHeader('Set-Cookie', /* cookie de session limité au tenant */);
    }
}
```

Gardez la sémantique de session spécifique au produit (par ex. un cookie à usage unique avec lequel un
rechargement renvoie à l'écran de connexion) à l'intérieur de cette classe — elle ne doit pas
fuir dans l'orchestration.

## 6. Implémenter le reaper

> **Avertissement** : le cas d'usage « supprimer une organisation » typique ne se propage **pas** en cascade vers
> les tables enfants — supprimer uniquement la ligne d'organisation laisse des lignes enfants orphelines
> pour toujours. Le reaper est responsable du démantèlement complet, et le framework s'abstient
> délibérément de deviner votre schéma.

Supprimez d'abord les lignes enfants (y compris les petits-enfants accessibles uniquement via un
parent), puis l'organisation, puis tout résidu hors base de données (fichiers, caches). `reap()`
doit être **idempotent** : trouver une organisation déjà balayée par une exécution concurrente compte comme un
succès, pas une erreur — `DisposableDemoSweeper` s'appuie dessus et n'intercepte pas vos exceptions.

```php
final readonly class DemoOrgReaper implements DisposableOrgReaperInterface
{
    public function reap(int $orgId): void
    {
        foreach (self::CHILD_TABLES as $table) {
            $this->query->execute("DELETE FROM {$table} WHERE organization_id = ?", [$orgId]);
        }

        try {
            $this->deleteOrg->execute(null, $orgId);
        } catch (OrganizationNotFoundException) {
            // déjà supprimée (balayage concurrent) — succès idempotent
        }
    }
}
```

## 7. Câbler le handler et la route

```php
$config = $container->get(AppConfig::class);

$guard = new CountingDemoCapacityGuard(
    // Injectez le comptage — le framework ne connaît rien de votre schéma de tenants.
    demoOrgCount: fn (): int => (int) $query->fetchValue(
        'SELECT COUNT(*) FROM organizations WHERE slug LIKE ?',
        [$config->demo->slugPrefix . '%'],
    ),
    config: $config->demo,
    throttleStorage: $rateLimitStorage,   // stockage partagé en production !
);

$handler = new StartDisposableDemoHandler(
    $config->demo,
    $guard,
    new DemoOrgProvisioner($createOrg),
    new DemoDataSeeder($query, $clock),
    new DemoSessionSeater(...),
    $problemDetails,
    DemoTemplate::class,
);

(new DemoRouteRegistrar($handler))($router);   // GET /demo/{template}
```

L'endpoint est public et sans organisation par conception (il *crée* des organisations). Si votre
produit a un middleware de résolution de tenant, exemptez `/demo/...` de la résolution d'organisation.

> **Avertissement** : les mêmes mises en garde que dans [Ajouter la limitation de débit](add-rate-limiting.md)
> s'appliquent au throttle du guard : `InMemoryRateLimitStorage` ne partage pas son état entre les
> workers PHP-FPM (utilisez Redis/Memcached/DB en production), et derrière un reverse proxy injectez
> un `keyExtractor` qui lit votre en-tête de confiance contenant l'IP cliente transmise — sinon tous les clients
> partagent un seul compteur.

Le throttle du guard vaut par défaut **30 démarrages de démo par heure et par IP cliente**.
Si vous ajustez `throttleLimit`, gardez à l'esprit que ce style de démo est à usage unique
par conception — « réinitialiser la démo » signifie recliquer sur le lien, et chaque clic
consomme un démarrage — et que le NAT des bureaux et des opérateurs mobiles place de
nombreux visiteurs légitimes derrière une seule IP. Une limite de 10/h a étouffé l'usage
normal en production ; ne descendez pas aussi bas.

## 8. Facultatif : personnaliser la page d'erreur navigateur

La route de démarrage de démo est la seule route que de vraies personnes ouvrent dans un
**navigateur** (un prospect commercial cliquant sur un lien de recommandation). Le handler
négocie donc le contenu de ses erreurs : lorsque l'en-tête `Accept` de la requête contient
`text/html`, le JSON Problem Details 4xx/5xx est remplacé par une page HTML issue du
`DemoErrorPageRendererInterface` que vous injectez. Par défaut il s'agit du
`MinimalDemoErrorPageRenderer` fourni — une carte minimale, sans marque, en anglais —
donc cela fonctionne d'emblée ; remplacez-le pour fournir les textes, la langue et la
marque de votre produit :

```php
final readonly class BrandedDemoErrorPageRenderer implements DemoErrorPageRendererInterface
{
    public function render(int $statusCode, ?int $retryAfterSeconds): ResponseInterface
    {
        // Textes fixes par statut ; convertissez $retryAfterSeconds en « réessayez dans ~N minutes ».
    }
}

$handler = new StartDisposableDemoHandler(
    // ... comme à l'étape 7 ...
    errorPageRenderer: new BrandedDemoErrorPageRenderer($responseFactory),
);
```

Le framework impose les invariants de transport quel que soit le renderer câblé : la page
conserve le statut d'erreur d'origine et l'en-tête `Retry-After` d'origine (429), et reçoit
`X-Robots-Tag: noindex`. Les réponses aux clients API (pas de `text/html` dans `Accept`) et la
redirection de succès restent inchangées octet pour octet.

Deux règles strictes pour les renderers personnalisés :

- **Ne mettez jamais d'entrée de requête dans la page.** L'interface ne reçoit
  délibérément que le code de statut et les secondes avant nouvel essai — tous les textes
  doivent être du texte fixe plus des nombres calculés côté serveur, sinon la page
  d'erreur devient un vecteur XSS. Incluez aussi `<meta name="robots" content="noindex">`
  et ne référencez aucune ressource externe.
- **Attention à la Content-Security-Policy.** Votre application exécute presque
  certainement `SecurityHeadersMiddleware` avec un `default-src 'self'` global, qui
  **bloque les `<style>`/`<script>` inline dont une page d'erreur autonome a besoin** —
  la page s'affiche alors en texte brut sans style. Ce middleware n'ajoute que les
  en-têtes absents, donc embarquez une CSP propre à la page sur la réponse du renderer :

  ```
  Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'
  ```

  N'ajoutez `script-src 'unsafe-inline'` que si la page contient réellement un script
  (ex. un compte à rebours de nouvel essai). Les autorisations inline sont sûres ici
  précisément parce que la page ne contient aucune entrée de requête. Le renderer fourni
  embarque déjà cette CSP.

S'il vous faut plus qu'une page d'erreur différente — contrôles supplémentaires,
journalisation, post-traitement des réponses — `DemoRouteRegistrar` accepte n'importe
quel `RequestHandlerInterface` PSR-15 : vous pouvez donc envelopper
`StartDisposableDemoHandler` dans un décorateur au lieu de réimplémenter
l'enregistrement de la route.

## 9. Balayer via cron

```php
// tools/sweep-demo.php — exécuter toutes les heures
$sweeper = new DisposableDemoSweeper($config->demo, new DemoOrgReaper(...), new UtcClock());

$rows = $query->fetchAll(
    'SELECT id, created_at FROM organizations WHERE slug LIKE ?',
    [$config->demo->slugPrefix . '%'],
);
$report = $sweeper->sweep(array_map(
    static fn (array $row): DemoOrgRecord => new DemoOrgRecord(
        (int) $row['id'],
        new DateTimeImmutable((string) $row['created_at']),
    ),
    $rows,
));

echo count($report->reapedOrgIds) . " demo orgs swept\n";
```

Deux critères se combinent : les organisations plus anciennes que `DEMO_TTL_HOURS` expirent, et
seules les `DEMO_MAX_ORGS` plus récentes parmi les restantes sont conservées, pour éviter une croissance incontrôlée.
Le sweeper ne voit jamais que les enregistrements que vous lui passez — le filtre `LIKE 'demo-%'`
de votre requête est ce qui protège les organisations réelles, ne l'élargissez donc jamais.

---

## Surface HTTP

| Situation | Réponse |
|---|---|
| `DEMO_MODE` désactivé | 404 `not-found` (indiscernable d'une route absente) |
| `{template}` inconnu | 404 `not-found` |
| Throttle par IP dépassé | 429 `too-many-requests` + `Retry-After` |
| Plafond d'organisations de démo atteint | 503 `demo-capacity-exceeded` |
| Toutes les tentatives de slug en conflit | `SlugConflictException` n'est pas interceptée → 500 via le middleware d'erreur |
| Succès | ce que retourne votre seater (typiquement 302 + `Cache-Control: no-store`) |

Les clients API reçoivent des Problem Details RFC 9457 ; les clients navigateur
(`Accept` contenant `text/html`) reçoivent la page d'erreur de l'étape 8, avec le même
statut et le même `Retry-After`.

## Pourquoi contrôler dès la création alors que le sweeper plafonne déjà le nombre d'organisations ?

Le balayage seul plafonne le **régime permanent**. Entre deux balayages, un crawler ou un attaquant
peut faire croître la table des tenants sans limite — chaque démarrage de démo écrit une organisation
plus toutes ses données seed. `CountingDemoCapacityGuard` comble cette faille en vérifiant le plafond
et le débit par client **avant que quoi que ce soit ne soit créé**.
