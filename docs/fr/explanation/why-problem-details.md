# Pourquoi RFC 9457 Problem Details ?

Les erreurs API de NENE2 utilisent le format RFC 9457 Problem Details. Cette page explique le choix.

## À quoi ressemble Problem Details

```http
HTTP/1.1 422 Unprocessable Entity
Content-Type: application/problem+json

{
  "type": "https://nene2.dev/problems/validation-failed",
  "title": "Validation failed",
  "status": 422,
  "errors": [
    { "field": "title", "code": "required", "message": "Title is required." }
  ]
}
```

## Pourquoi un standard plutôt qu'une forme personnalisée ?

### 1. Les clients peuvent gérer les erreurs de façon générique

Un client qui connaît RFC 9457 peut afficher `title` et `status` pour toute erreur de toute API RFC 9457, sans connaître l'application en question. Les champs propres à l'application, comme `errors`, sont des extensions additives : ils ajoutent des détails sans casser les handlers génériques.

### 2. `Content-Type: application/problem+json` est lisible par une machine

Quand une réponse porte `application/problem+json`, un client sait qu'il a reçu un objet d'erreur, et non un succès partiel. Cette distinction importe pour les outils MCP et les autres clients machine qui inspectent le Content-Type avant de désérialiser.

### 3. L'URI `type` donne aux erreurs une identité stable

Chaque type de problème a une URI comme `https://nene2.dev/problems/validation-failed`. Cette URI est :

- Stable — elle identifie toujours l'erreur même lorsque différentes erreurs partagent le même code de statut HTTP
- Documentable — l'URI peut pointer vers une documentation lisible par un humain
- Exploitable côté client — un client peut choisir son traitement d'après la chaîne `type` plutôt que d'analyser le `title`

### 4. C'est un standard publié

RFC 9457 (successeur de RFC 7807) est un standard IETF publié. L'utiliser signifie que le format d'erreur n'est pas une invention maison qu'il faudrait expliquer à chaque consommateur d'API.

## Compromis

| Bénéfice | Coût |
|---------|------|
| Type d'erreur lisible par une machine | Exige de choisir un schéma d'URI `type` |
| Contrats client stables | Plus verbeux que `{"error": "..."}` |
| Modèle d'extension additif | Les clients doivent comprendre le standard de base |

## Les URI `nene2.dev`

Les URI `type` de NENE2 utilisent `https://nene2.dev/problems/...` comme URL de base par défaut. Avant la mise en production, la personne chargée du déploiement doit :

- soit conserver la valeur par défaut, qui pointe vers les pages de types d'erreurs du framework,
- soit remplacer l'URL de base par un domaine propre au projet via `PROBLEM_DETAILS_BASE_URL`.

Cette décision est suivie dans le cadre de la phase 26 (Guide de déploiement en production).
