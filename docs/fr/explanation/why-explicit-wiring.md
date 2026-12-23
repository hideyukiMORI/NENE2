# Pourquoi le câblage explicite des dépendances ?

NENE2 utilise un câblage de dépendances explicite et écrit à la main plutôt que l'autowiring ou la magie d'un conteneur fondé sur des conventions. Cette page explique pourquoi.

## Ce que signifie le câblage explicite

```php
// RuntimeServiceProvider.php — chaque dépendance est écrite explicitement
$container->bind(NoteRepositoryInterface::class, function (ContainerInterface $c) {
    return new PdoNoteRepository($c->get(DatabaseQueryExecutorInterface::class));
});
```

Comparez avec l'autowiring, où le conteneur inspecte les types déclarés dans le constructeur et les résout automatiquement.

## Les raisons du câblage explicite

### 1. Le câblage est toujours trouvable

Avec l'autowiring, répondre à « comment cette classe est-elle construite ? » nécessite de comprendre les règles de résolution du conteneur, de savoir quelles interfaces sont liées et si des décorateurs sont appliqués. Avec le câblage explicite, `grep -r 'NoteRepository'` dans les fichiers de service provider donne la réponse complète.

### 2. Les erreurs se manifestent au démarrage, pas à l'exécution

Un binding explicite référençant une classe manquante est visible pour l'analyse statique et échoue à la résolution du service ; le contrôleur frontal résout le runtime et ses routes avant de dispatcher une requête. Une erreur d'autowiring peut n'apparaître que lorsqu'un chemin de code spécifique est exécuté en production.

### 3. Les agents IA et l'analyse statique peuvent suivre le graphe

Le câblage explicite produit un graphe de dépendances que grep, PHPStan et les agents LLM peuvent parcourir sans exécuter le conteneur. C'est important pour un framework conçu pour la livraison assistée par IA.

### 4. Pas de couplage via annotations ou attributs

Certains conteneurs DI utilisent des attributs `#[Inject]` ou des annotations docblock `@inject` pour guider la résolution. Cela couple les classes de domaine à la bibliothèque du conteneur. Les classes de domaine de NENE2 ne portent aucune annotation de conteneur.

## Compromis

| Câblage explicite | Autowiring |
|-----------------|------------|
| Toujours lisible | Moins de boilerplate |
| Échec rapide au démarrage | Pratique pour le scaffolding rapide |
| Pas de magie | Nécessite d'apprendre les règles du conteneur |
| Verbeux lorsque les classes sont nombreuses | Passe à l'échelle automatiquement |

NENE2 vise de petits projets d'API ciblés, où le nombre de bindings explicites reste gérable. Si un projet devient trop grand pour un service provider écrit à la main, c'est le signal qu'il faut évaluer si NENE2 reste la bonne base, et non ajouter l'autowiring.

## Ce que cela signifie en pratique

Les service providers sont regroupés par responsabilité (`RuntimeServiceProvider`, `NoteServiceProvider`). Chaque provider enregistre un petit ensemble de services liés. Les fichiers de providers font foi quant à ce que le conteneur connaît.

Voir `docs/development/endpoint-scaffold.md` pour la procédure pas à pas d'ajout d'un nouvel endpoint.
