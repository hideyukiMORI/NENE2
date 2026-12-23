# How-to: Mehrwährungs-Wallet

Benutzerspezifische Währungsguthaben mit Einzahlungs-/Abhebungs-/Überweisungsoperationen.
Field Trial: FT198 (`../NENE2-FT/walletlog/`). Enthält ein Sicherheitsaudit (VULN-A bis VULN-L).

## Wichtige Muster
- Guthaben als Kleinsteinheiten (Cent) gespeichert — vermeidet Float-Präzisionsprobleme
- Selbstüberweisung vor jedem DB-Vorgang abgelehnt (422)
- Unzureichendes Guthaben vor UPDATE geprüft (409)
- IDOR: `WHERE user_id = :uid` bei jeder Wallet- und Transaktionsabfrage
- Währung gegen eine serverseitig definierte Allow-List validiert

## VULN-A bis VULN-L: ALLE PASS
