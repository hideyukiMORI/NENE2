# HTTP-Endpunkte

Alle Endpunkte der NENE2-Beispielanwendung.
Jede JSON-Antwort folgt den Schemas in `docs/openapi/openapi.yaml`.

## Systemzustand und Diagnose

| Methode | Pfad | Auth | Antwort |
|---|---|---|---|
| `GET` | `/health` | Keine | `200` `{ service, status[, checks] }` · `503`, wenn eine Prüfung fehlschlägt |
| `GET` | `/examples/ping` | Keine | `200` `{ message }` |
| `GET` | `/` | Keine | `200` `{ name, description, status }` JSON-Smoke-Antwort |

## Notes (Notizen)

| Methode | Pfad | Auth | Erfolg | Fehler |
|---|---|---|---|---|
| `GET` | `/examples/notes` | Keine | `200` | `422` |
| `POST` | `/examples/notes` | Keine | `201` | `400`, `413`, `422` |
| `GET` | `/examples/notes/{id}` | Keine | `200` | `404`, `413` |
| `PUT` | `/examples/notes/{id}` | Keine | `200` | `400`, `404`, `413`, `422` |
| `DELETE` | `/examples/notes/{id}` | Keine | `204` | `404` |

## Tags (Schlagwörter)

| Methode | Pfad | Auth | Erfolg | Fehler |
|---|---|---|---|---|
| `GET` | `/examples/tags` | Keine | `200` | `422` |
| `POST` | `/examples/tags` | Keine | `201` | `400`, `413`, `422` |
| `GET` | `/examples/tags/{id}` | Keine | `200` | `404` |
| `PUT` | `/examples/tags/{id}` | Keine | `200` | `400`, `404`, `422` |
| `DELETE` | `/examples/tags/{id}` | Keine | `204` | `404` |

## Geschützt (Machine-Client)

| Methode | Pfad | Auth | Erfolg | Fehler |
|---|---|---|---|---|
| `GET` | `/examples/protected` | `Bearer`-Token | `200` | `401` |

Anfragen an den geschützten Endpunkt müssen einen gültigen `Authorization: Bearer <token>`-Header mit einem JWT enthalten, das mit `NENE2_LOCAL_JWT_SECRET` signiert ist.

## Antwortstrukturen

**Collection-Envelope** (von Notes und Tags gemeinsam verwendet):

```json
{ "items": [...], "limit": 20, "offset": 0 }
```

**Note-Objekt**:

```json
{ "id": 1, "title": "My note", "body": "Content here" }
```

**Tag-Objekt**:

```json
{ "id": 1, "name": "backend" }
```

Fehlerantworten folgen [RFC 9457 Problem Details](./problem-details-types).
