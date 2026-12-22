# How-to : Réservation de billets d'événement

Démontre la gestion de la capacité d'un événement avec achat de billets par utilisateur.
Essai sur le terrain : FT196 (`../NENE2-FT/ticketlog/`). Inclut les tests d'attaque cracker ATK-01 à ATK-12.

## Résumé des patterns

| Problématique | Approche |
|---|---|
| Suivi de capacité | `remaining = capacity - COUNT(tickets)` calculé à la lecture |
| Complet | 409 Conflict quand `remaining <= 0` |
| Achat en double | `UNIQUE(event_id, user_id)` → détecte les doubles achats concurrents |
| IDOR lors de l'annulation | Vérification de propriété `user_id` → 403 en cas de non-correspondance |
| Clé admin | `hash_equals()`, refus en cas d'échec (fail-closed) |

## Résultats ATK-01~12 : TOUS PASS
