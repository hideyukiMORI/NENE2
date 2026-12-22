# Warum RFC 9457 Problem Details?

NENE2-API-Fehler verwenden das Problem-Details-Format nach RFC 9457. Diese Seite erklärt die Wahl.

## Wie Problem Details aussehen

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

## Warum ein Standard statt einer eigenen Form?

### 1. Clients können Fehler generisch behandeln

Ein Client, der RFC 9457 kennt, kann `title` und `status` für jeden Fehler einer beliebigen RFC-9457-API anzeigen, ohne die spezifische Anwendung zu kennen. Anwendungsspezifische Felder wie `errors` sind additive Erweiterungen: Sie liefern zusätzliche Details, ohne generische Handler zu beeinträchtigen.

### 2. `Content-Type: application/problem+json` ist maschinenlesbar

Wenn eine Antwort den Content-Type `application/problem+json` hat, weiß ein Client, dass er ein Fehlerobjekt erhalten hat und keinen Teilerfolg. Diese Unterscheidung ist wichtig für MCP-Tools und andere Maschinen-Clients, die den Content-Type vor dem Deserialisieren prüfen.

### 3. Die `type`-URI gibt Fehlern eine stabile Identität

Jeder Problemtyp hat eine URI wie `https://nene2.dev/problems/validation-failed`. Diese URI ist:

- Stabil — sie identifiziert den Fehler auch dann, wenn verschiedene Fehler denselben HTTP-Statuscode haben
- Dokumentierbar — sie kann auf eine für Menschen lesbare Dokumentation verweisen
- Auswertbar — ein Client kann anhand des `type`-Strings verzweigen, statt den `title` zu parsen

### 4. Es ist ein veröffentlichter Standard

RFC 9457 (Nachfolger von RFC 7807) ist ein veröffentlichter IETF-Standard. Wer ihn nutzt, muss nicht jedem API-Konsumenten ein selbst erfundenes Fehlerformat erklären.

## Kompromisse

| Vorteil | Kosten |
|---------|--------|
| Maschinenlesbarer Fehlertyp | Erfordert eine Entscheidung zum URI-Schema für `type` |
| Stabile Client-Verträge | Ausführlicher als `{"error": "..."}` |
| Additives Erweiterungsmodell | Clients müssen den Basisstandard verstehen |

## Die `nene2.dev`-URIs

Die `type`-URIs in NENE2 verwenden `https://nene2.dev/problems/...` als Standard-Basis-URL. Bevor ein Projekt in Produktion geht, sollten die Verantwortlichen für das Deployment entweder:

- den Standardwert beibehalten, der auf die Fehlertyp-Seiten des Frameworks verweist, oder
- die Basis-URL über `PROBLEM_DETAILS_BASE_URL` durch eine projektspezifische Domain ersetzen.

Diese Entscheidung wird im Rahmen von Phase 26 (Production Deployment Guide) verfolgt.
