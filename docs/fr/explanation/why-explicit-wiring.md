# Pourquoi le câblage explicite des dépendances ?

NENE2 utilise un câblage de dépendances explicite et écrit à la main plutôt que l'autowiring ou la magie de container basée sur des conventions. Cette page explique pourquoi.

## Ce que signifie le câblage explicite

```php
// RuntimeServiceProvider.php — chaque dépendance est écrite explicitement
$container->bind(NoteRepositoryInterface::class, function (ContainerInterface $c) {
    return new PdoNoteRepository($c->get(DatabaseQueryExecutorInterface::class));
});
```

Comparez avec l'autowiring, où le container inspecte les types déclarés dans le constructeur et les résout automatiquement.

## Les raisons du câblage explicite

### 1. Le câblage est toujours trouvable

Avec l'autowiring, répondre à « comment cette classe est-elle construite ? » nécessite de comprendre les règles de résolution du container, de savoir quelles interfaces sont liées et si des décorateurs sont appliqués. Avec le câblage explicite, `grep -r 'NoteRepository'` dans les fichiers de service provider donne la réponse complète.

### 2. Les erreurs échouent au démarrage, pas à l'exécution

Un binding explicite référençant une classe manquante échoue quand le container est construit. Une erreur d'autowiring peut n'apparaître que lorsqu'un chemin de code spécifique est exercé en production.

### 3. Les agents IA et l'analyse statique peuvent suivre le graphe

Le câblage explicite produit un graphe de dépendances que grep, PHPStan et les agents LLM peuvent parcourir sans exécuter le container. C'est important pour un framework conçu pour la livraison assistée par IA.

### 4. Pas de couplage via annotations ou attributs

Certains containers DI utilisent des attributs `#[Inject]` ou des annotations docblock `@inject` pour guider la résolution. Cela couple les classes de domaine à la bibliothèque du container. Les classes de domaine de NENE2 ne portent aucune annotation de container.

## Compromis

| Câblage explicite | Autowiring |
|-----------------|------------|
| Toujours lisible | Moins de boilerplate |
| Échec rapide au démarrage | Pratique pour le scaffolding rapide |
| Pas de magie | Nécessite d'apprendre les règles du container |
| Verbeux pour beaucoup de classes | S'adapte automatiquement |

NENE2 vise de petits projets d'API ciblés, où le nombre de bindings explicites reste gérable. Si un projet devient trop grand pour un service provider écrit à la main, c'est le signal qu'il faut évaluer si NENE2 reste la bonne base, et non ajouter l'autowiring.

## Ce que cela signifie en pratique

Les service providers sont regroupés par responsabilité (`RuntimeServiceProvider`, `DatabaseServiceProvider`). Chaque provider enregistre un petit ensemble de services liés. Les fichiers de providers font foi quant à ce que le container connaît.

Voir `docs/development/endpoint-scaffold.md` pour la procédure pas à pas d'ajout d'un nouvel endpoint.
