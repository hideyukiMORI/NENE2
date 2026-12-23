# How-to: Event-Ticket-Buchung

Demonstriert die Kapazitätsverwaltung für Events mit Ticketkauf pro Benutzer.
Field Trial: FT196 (`../NENE2-FT/ticketlog/`). Enthält die Cracker-Angriffstests ATK-01 bis ATK-12.

## Muster-Zusammenfassung

| Thema | Ansatz |
|---|---|
| Kapazitätsverfolgung | `remaining = capacity - COUNT(tickets)` wird beim Lesen berechnet |
| Ausverkauft | 409 Conflict, wenn `remaining <= 0` |
| Doppelkauf | `UNIQUE(event_id, user_id)` → fängt gleichzeitige Doppelkäufe ab |
| IDOR bei der Stornierung | `user_id`-Eigentümerprüfung → 403 bei Nichtübereinstimmung |
| Admin-Schlüssel | `hash_equals()` fail-closed |

## Ergebnisse ATK-01 bis ATK-12: ALLE PASS
