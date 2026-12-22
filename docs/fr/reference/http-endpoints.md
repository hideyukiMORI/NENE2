# Endpoints HTTP

Tous les endpoints exposés par l'application d'exemple NENE2.
Chaque réponse JSON suit les schémas définis dans `docs/openapi/openapi.yaml`.

## Santé et diagnostics

| Méthode | Chemin | Auth | Réponse |
|---|---|---|---|
| `GET` | `/health` | Aucune | `200` `{ service, status[, checks] }` · `503` si une vérification échoue |
| `GET` | `/examples/ping` | Aucune | `200` `{ message }` |
| `GET` | `/` | Aucune | `200` `{ name, description, status }` réponse JSON de smoke test |

## Notes

| Méthode | Chemin | Auth | Succès | Erreurs |
|---|---|---|---|---|
| `GET` | `/examples/notes` | Aucune | `200` | `422` |
| `POST` | `/examples/notes` | Aucune | `201` | `400`, `413`, `422` |
| `GET` | `/examples/notes/{id}` | Aucune | `200` | `404`, `413` |
| `PUT` | `/examples/notes/{id}` | Aucune | `200` | `400`, `404`, `413`, `422` |
| `DELETE` | `/examples/notes/{id}` | Aucune | `204` | `404` |

## Tags

| Méthode | Chemin | Auth | Succès | Erreurs |
|---|---|---|---|---|
| `GET` | `/examples/tags` | Aucune | `200` | `422` |
| `POST` | `/examples/tags` | Aucune | `201` | `400`, `413`, `422` |
| `GET` | `/examples/tags/{id}` | Aucune | `200` | `404` |
| `PUT` | `/examples/tags/{id}` | Aucune | `200` | `400`, `404`, `422` |
| `DELETE` | `/examples/tags/{id}` | Aucune | `204` | `404` |

## Protégé (client machine)

| Méthode | Chemin | Auth | Succès | Erreurs |
|---|---|---|---|---|
| `GET` | `/examples/protected` | Jeton `Bearer` | `200` | `401` |

Les requêtes vers l'endpoint protégé doivent inclure un en-tête `Authorization: Bearer <token>` valide contenant un JWT signé avec `NENE2_LOCAL_JWT_SECRET`.

## Formes de réponse

**Enveloppe de collection** (commune aux Notes et aux Tags) :

```json
{ "items": [...], "limit": 20, "offset": 0 }
```

**Objet Note** :

```json
{ "id": 1, "title": "My note", "body": "Content here" }
```

**Objet Tag** :

```json
{ "id": 1, "name": "backend" }
```

Les réponses d'erreur suivent la [RFC 9457 Problem Details](./problem-details-types).
