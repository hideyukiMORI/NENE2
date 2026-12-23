# Types Problem Details

NENE2 retourne `application/problem+json` pour toutes les réponses d'erreur, conformément à la [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457). Chaque réponse d'erreur comprend les champs `type` (URI), `title`, `status` et `instance`, et généralement un champ `detail`.

## Catalogue des types

| `type` | Statut HTTP | `title` | Produit par |
|---|---|---|---|
| `…/not-found` | 404 | Not Found | Route introuvable ; Note ou Tag avec l'id donné introuvable |
| `…/method-not-allowed` | 405 | Method Not Allowed | Mauvaise méthode HTTP pour une route connue ; l'en-tête `Allow` liste les méthodes valides |
| `…/invalid-json` | 400 | Invalid JSON | Corps de requête vide, syntaxiquement invalide ou qui n'est pas un objet JSON |
| `…/validation-failed` | 422 | Validation Failed | Corps de requête invalide ou champs obligatoires manquants |
| `…/unauthorized` | 401 | Unauthorized | Token Bearer ou clé d'API absent ou invalide sur un endpoint protégé |
| `…/too-many-requests` | 429 | Too Many Requests | Limite de débit dépassée (`ThrottleMiddleware`) ; en-tête `Retry-After` inclus |
| `…/payload-too-large` | 413 | Payload Too Large | Corps de requête dépassant la limite de taille configurée |
| `…/internal-server-error` | 500 | Internal Server Error | Exception non gérée ; les détails ne sont pas exposés au client |

Préfixe URI de base : `https://nene2.dev/problems/`

## Exemples de réponse

**404 Not Found :**

```json
{
  "type": "https://nene2.dev/problems/not-found",
  "title": "Not Found",
  "status": 404,
  "detail": "The requested resource was not found.",
  "instance": "/examples/notes/99"
}
```

**422 Validation Failed :**

```json
{
  "type": "https://nene2.dev/problems/validation-failed",
  "title": "Validation Failed",
  "status": 422,
  "detail": "The request contains invalid values.",
  "instance": "/examples/notes",
  "errors": [
    { "field": "title", "message": "Title must not be empty.", "code": "required" }
  ]
}
```

**400 Invalid JSON :**

```json
{
  "type": "https://nene2.dev/problems/invalid-json",
  "title": "Invalid JSON",
  "status": 400,
  "detail": "Request body must be a JSON object, got array.",
  "instance": "/examples/notes"
}
```

**405 Method Not Allowed :**

```json
{
  "type": "https://nene2.dev/problems/method-not-allowed",
  "title": "Method Not Allowed",
  "status": 405,
  "detail": "The requested resource does not support this HTTP method.",
  "instance": "/examples/notes"
}
```

**429 Too Many Requests :**

```json
{
  "type": "https://nene2.dev/problems/too-many-requests",
  "title": "Too Many Requests",
  "status": 429,
  "detail": "Rate limit exceeded. Try again in 42 seconds.",
  "instance": "/examples/notes"
}
```

## Ajouter un type personnalisé

1. Créez une classe d'exception de domaine (ex. `ProductNotFoundException`).
2. Implémentez `DomainExceptionHandlerInterface` en appelant `ProblemDetailsResponseFactory::create()` avec le slug de votre type.
3. Enregistrez le handler via l'argument `domainExceptionHandlers` de `RuntimeApplicationFactory`.

Consultez `NoteNotFoundExceptionHandler` et `TagNotFoundExceptionHandler` pour des exemples concrets.
