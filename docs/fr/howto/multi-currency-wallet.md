# How-to : Portefeuille multi-devises

Soldes de devises par utilisateur avec opérations de dépôt/retrait/transfert.
Field Trial : FT198 (`../NENE2-FT/walletlog/`). Inclut un audit de sécurité (VULN-A à VULN-L).

## Patterns clés
- Solde stocké en unités mineures (centimes) — évite les problèmes de précision float
- Transfert vers soi-même rejeté avant toute opération DB (422)
- Fonds insuffisants vérifiés avant UPDATE (409)
- IDOR : `WHERE user_id = :uid` sur chaque requête de portefeuille et transaction
- Devise validée par rapport à une liste blanche définie côté serveur

## VULN-A à VULN-L : TOUS PASS
