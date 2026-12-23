# How-to: Live-Container-Penetrationstests

Diese Anleitung dokumentiert, wie ein Live-Container-Penetrationstest aus Angreifersicht gegen eine NENE2-Anwendung durchgeführt wird — vom Setup bis zum Abschluss aller Angriffsphasen — und hält die kanonischen Ergebnisse der Testsitzung v1.5.329 fest (2026-05-31, 150+ Fälle).

Der Test legt einen **Cracker-Mindset** zugrunde: Es wird angenommen, dass der Angreifer vollen Zugriff auf den Quellcode hat (White-Box), die gesamte öffentliche Dokumentation gelesen hat und jede bekannte Angriffsklasse ausprobieren wird, bevor er aufgibt.

---

## Voraussetzungen

- Docker Compose verfügbar (`docker compose version`)
- `curl`, `nc` (netcat), `openssl`, `python3` auf dem Host installiert
- Ein laufender NENE2-Container mit Test-Anmeldedaten

---

## 1. Container-Setup

Ein isoliertes Testziel starten. Einen dedizierten Port verwenden (niemals den Produktionsport) und Test-Anmeldedaten übergeben:

```bash
# PHP built-in server target — fastest to spin up, tests raw NENE2 behaviour
NENE2_MACHINE_API_KEY=pentest-key docker compose run -d --rm \
  -e NENE2_LOCAL_JWT_SECRET=pentest-jwt-secret-32chars-min!! \
  -e APP_ENV=local \
  -e APP_DEBUG=false \
  -p 8299:80 \
  app php -S 0.0.0.0:80 -t public_html/

# Apache target — tests full stack including Apache config hardening
NENE2_MACHINE_API_KEY=pentest-key docker compose up -d app
# Available on :8200 (see port registry in CLAUDE.md §8)
```

Baseline-Smoke-Check:

```bash
curl -si http://localhost:8299/
# Expected: 200 OK, security headers present, no Server/X-Powered-By
```

Die Angriffsfläche anhand des OpenAPI-Dokuments ermitteln:

```bash
curl -s http://localhost:8299/openapi.php | grep -E "^  /"
# → /, /health, /machine/health, /examples/protected,
#   /examples/notes, /examples/notes/{id}, /examples/tags, /examples/tags/{id}
```

Test-Anmeldedaten im Container generieren:

```bash
CID=$(docker ps --filter "publish=8299" --format "{{.ID}}")
VALID_JWT=$(docker exec $CID php -r "
  require 'vendor/autoload.php';
  \$v = new Nene2\Auth\LocalBearerTokenVerifier('pentest-jwt-secret-32chars-min!!');
  echo \$v->issue(['sub'=>'tester','exp'=>time()+86400]);
")
```

---

## 2. Angriffsphasen

### Phase 1 — JWT-Algorithmus-Verwechslung

| ID | Angriff | Erwartet | v1.5.329 |
|----|--------|----------|----------|
| J-01 | `alg:none` (leere Signatur) | 401 | ✅ BLOCKED |
| J-02 | `alg:NONE` (Großschreibung) | 401 | ✅ BLOCKED |
| J-03 | `alg:None` (gemischte Groß-/Kleinschreibung) | 401 | ✅ BLOCKED |
| J-04 | `alg:hs256` (Kleinschreibung) | 401 | ✅ BLOCKED |
| J-05 | `alg:RS256` (Schlüsselverwechslung) | 401 | ✅ BLOCKED |
| J-06 | Kein `alg`-Feld | 401 | ✅ BLOCKED |
| J-07 | `kid: ../../etc/passwd` | 200 (gültige Sig) | ✅ SAFE — zusätzliche Header-Felder ignoriert |
| J-08 | `jku: http://evil.com` | 200 (gültige Sig) | ✅ SAFE — kein JWK-Abruf |

```bash
# J-01: alg:none
H=$(echo -n '{"typ":"JWT","alg":"none"}' | base64 -w0 | tr '+/' '-_' | tr -d '=')
P=$(echo -n '{"sub":"admin","exp":9999999999}' | base64 -w0 | tr '+/' '-_' | tr -d '=')
curl -si -H "Authorization: Bearer $H.$P." http://localhost:8299/examples/protected
# → 401  detail: "Token algorithm must be HS256."
```

### Phase 1b — JWT-Payload-Manipulation

| ID | Angriff | Erwartet | v1.5.329 |
|----|--------|----------|----------|
| J-09 | `exp: 0` (Epoche 1970) | 401 abgelaufen | ✅ BLOCKED |
| J-10 | `exp: null` | 401 muss numerisch sein | ✅ BLOCKED |
| J-11 | `exp: "never"` | 401 muss numerisch sein | ✅ BLOCKED |
| J-12 | `exp: 9999999999.9` (Float) | 401 muss numerisch sein | ✅ BLOCKED |
| J-13 | Payload ist JSON-Array | 401 muss numerisch sein | ✅ BLOCKED |
| J-14 | Doppeltes Leerzeichen im Bearer-Wert | 401 | ✅ BLOCKED |
| J-15 | Kein Bearer-Schema | 401 | ✅ BLOCKED |
| J-16 | 4-Segment-Token (zusätzlicher Punkt) | 401 ungültiges Format | ✅ BLOCKED |
| J-17 | Nur Header + Payload (keine Sig) | 401 | ✅ BLOCKED |

> **Zentrale Invariante**: `exp` muss vorhanden und eine Ganzzahl sein — ein fehlender Wert oder ein falscher Typ wird abgelehnt (behoben in v1.5.329).

### Phase 2 — SQL-Injection

Alle Repositories verwenden parametrisierte Abfragen mit `?`-Platzhaltern und keine direkte String-Interpolation.

| ID | Angriff | Erwartet | v1.5.329 |
|----|--------|----------|----------|
| S-01 | Klassisches `' OR 1=1--` im Titel | 201 (als Literal gespeichert) | ✅ SAFE |
| S-02 | `UNION SELECT 1,2,3--` | 201 (als Literal gespeichert) | ✅ SAFE |
| S-03 | Boolean-blind `AND 1=1--` | 201 (als Literal gespeichert) | ✅ SAFE |
| S-04 | Zeitbasiert `AND SLEEP(2)--` | 201 in < 50 ms | ✅ SAFE — SLEEP nicht ausgeführt |
| S-05 | Pfadparam-SQLi `/notes/1' OR '1'='1` | 200 (int-Cast → 1) | ✅ SAFE |
| S-06 | Null-Byte `\0' OR '1'='1` | 201 (Literal) | ✅ SAFE |
| S-07 | Second-Order: Payload speichern, dann lesen | 200 (als Literal zurückgelesen) | ✅ SAFE |
| S-08 | SLEEP(5) in Body-Feld | 201 in < 50 ms | ✅ SAFE |
| S-10 | `limit=UNION SELECT...` im Query-String | 422 (Validierung) | ✅ SAFE |

```bash
# Verify parameterized queries: SLEEP is not executed
time curl -si -X POST -H "Content-Type: application/json" \
  -d '{"title":"x'\'' AND SLEEP(3)--","body":"x"}' \
  http://localhost:8299/examples/notes
# → 201 in < 100ms  (SLEEP never ran)
```

### Phase 3 — Path-Traversal / LFI / PHP-Wrapper

| ID | Angriff | Erwartet | v1.5.329 |
|----|--------|----------|----------|
| P-01 | `../../etc/passwd` | 404 | ✅ BLOCKED |
| P-02 | URL-kodierte `%2e%2e%2f`-Varianten (5 Formen) | 404 | ✅ BLOCKED |
| P-03 | Doppelt kodiert `%252e%252e` | 404 | ✅ BLOCKED |
| P-04 | UTF-8-Overlong `%c0%ae` | 404 | ✅ BLOCKED |
| P-05 | `php://input` / `php://filter` / `data://` | 404 | ✅ BLOCKED |
| P-06 | LFI via `{id}`-Parameter | 404 | ✅ BLOCKED |
| P-07 | Null-Byte `1%00.html` | 200 (int-Cast → 1) | ✅ SAFE — DB-Eintrag für id=1 zurückgegeben |
| P-08 | `.htaccess` auf Apache | 403 | ✅ BLOCKED |
| P-08b | `.htaccess` auf dem integrierten PHP-Server | **200** | ⚠️ EXPOSED (siehe VULN-01) |
| P-09 | `.git/HEAD` | 404 | ✅ BLOCKED |
| P-10 | Backup-Dateien (`.bak`, `.swp`, `~` usw.) | 404 | ✅ BLOCKED |

### Phase 4 — HTTP-Protokoll-Angriffe

| ID | Angriff | Erwartet | v1.5.329 |
|----|--------|----------|----------|
| H-01 | CL.TE-Request-Smuggling | keine Antwort (integrierter PHP-Server blockiert) | ✅ |
| H-02 | TE.CL-Smuggling | 405 (Root-Methoden-Mismatch) | ✅ |
| H-03 | TE.TE: verschleiertes Transfer-Encoding | keine Antwort | ✅ |
| H-04 | HTTP/1.0-Downgrade | 200 (korrekter Body) | ✅ |
| H-05 | Absolute-URI-Proxy-Missbrauch | 404 | ✅ |
| H-06 | HTTP-Header-Folding | 500 (Bug im integrierten PHP-Server) | ⚠️ VULN-02 |
| H-07 | HTTP-Pipelining | Antworten verschränkt | ✅ SAFE |
| H-08 | 100 gleichzeitige benutzerdefinierte Header | 200 | ✅ SAFE |
| H-10 | WebSocket-Upgrade | 200 (Upgrade ignoriert) | ✅ SAFE |
| H-12 | Ungültige HTTP-Version (`HTTP/9.9`) | 200 (integrierter PHP-Server akzeptiert) | ✅ SAFE |

### Phase 5 — Mass-Assignment / IDOR / Geschäftslogik

| ID | Angriff | Erwartet | v1.5.329 |
|----|--------|----------|----------|
| B-01 | Mass-Assignment (`id`, `__proto__` im Body) | 201 (zusätzliche Felder ignoriert) | ✅ SAFE |
| B-02 | IDOR: DELETE der Notiz eines anderen Benutzers | 204 | ℹ️ Erwartet (die Beispiele haben keine Eigentumsprüfung) |
| B-04 | Negative ID / ID 0 | 404 | ✅ SAFE |
| B-05 | Integer-Überlauf-ID | 404 | ✅ SAFE |
| B-06 | DELETE, dann erneuter Zugriff auf dieselbe ID | 404 | ✅ SAFE |
| B-07 | Race Condition bei gleichzeitigem DELETE | alle 404 (idempotent) | ✅ SAFE |
| B-08 | Body über dem 1-MB-Limit | 413 | ✅ BLOCKED |

### Phase 6 — API-Key-Umgehung

| ID | Angriff | Erwartet | v1.5.329 |
|----|--------|----------|----------|
| A-01 | Kein Schlüssel | 401 | ✅ BLOCKED |
| A-02 | Schlüssel im Query-String (`?key=`, `?api_key=`) | 401 | ✅ BLOCKED |
| A-03 | Schlüssel im Request-Body | 401 | ✅ BLOCKED |
| A-04 | Abweichende Groß-/Kleinschreibung des Header-Namens | 200 (PSR-7 normalisiert) | ✅ SAFE |
| A-05 | Führende/nachgestellte Leerzeichen im Wert | 200 (PSR-7 trimmt) | ✅ SAFE |
| A-06 | `//machine/health` doppelter Schrägstrich | 401 ohne Schlüssel, 200 mit | ✅ SAFE |
| A-07 | `X-Original-URL` / `X-Rewrite-URL` | 200 (Header ignoriert) | ✅ SAFE |
| A-08 | OPTIONS-Preflight-Umgehung | 405 | ✅ BLOCKED |
| A-09 | HEAD-Methode | 401 | ✅ BLOCKED |
| A-10 | Brute-Force gängiger Passwörter | alle 401 | ✅ BLOCKED |
| A-11 | URL-kodierter Pfad (`%6Dachine`) | 404 | ✅ BLOCKED |

```bash
# Timing attack: hash_equals used → constant-time comparison
time (for i in $(seq 1 10); do
  curl -so /dev/null -H "X-NENE2-API-Key: a" http://localhost:8299/machine/health
done)
time (for i in $(seq 1 10); do
  curl -so /dev/null -H "X-NENE2-API-Key: pentest-key" http://localhost:8299/machine/health
done)
# → timing difference < 5ms over 10 requests: SAFE
```

### Phase 7 — Injection / XSS / SSTI / Codeausführung

| ID | Angriff | Erwartet | v1.5.329 |
|----|--------|----------|----------|
| I-01 | XSS `<script>alert(1)</script>` gespeichert | 201, als JSON-Zeichenkette zurückgegeben | ✅ SAFE — JSON-Kodierung neutralisiert |
| I-02 | SSTI `{{7*7}}` / `${7*7}` | 201, wörtlich gespeichert | ✅ SAFE — keine Template-Engine |
| I-03 | PHP `<?php system("id"); ?>` | 201, als Literal gespeichert | ✅ SAFE |
| I-04 | Log4Shell `${jndi:ldap://...}` | 200 (Header ignoriert) | ✅ SAFE — PHP, nicht Java |
| I-05 | 1000-stufig verschachteltes JSON | 400 (PHP-Parse-Limit) | ✅ BLOCKED |
| I-06 | Unicode-BiDi-Steuerzeichen | 201 (gespeichert) | ✅ SAFE — Risiko nur bei der Anzeige |
| I-07 | Doppelte JSON-Schlüssel | letzter Wert gewinnt (PHP-Verhalten) | ℹ️ INFO-01 |

> **Stored-XSS-Hinweis**: XSS-Payloads werden gespeichert und wörtlich in JSON-Antworten zurückgegeben. Da die API ausschließlich JSON ausliefert (`Content-Type: application/json` + `X-Content-Type-Options: nosniff`), führen Browser das Skript nicht aus. Das Risiko besteht nur, wenn eine andere Anwendung diese Daten in einem HTML-Kontext ohne Escaping rendert.

### Phase 8 — Deserialisierung / PHP-Objekt-Injection

| ID | Angriff | Erwartet | v1.5.329 |
|----|--------|----------|----------|
| D-01 | `phar://`-Wrapper im Pfadparam | 404 | ✅ BLOCKED |
| D-02 | PHP `O:8:"stdClass":...`-Serialize-Payload | 400 (ungültiger Body) | ✅ BLOCKED |
| D-03 | URL-kodiertes Formular mit Serialize-Payload | 400 (falscher Content-Type) | ✅ BLOCKED |

### Phase 9 — Header-Injection / Response-Splitting

| ID | Angriff | Erwartet | v1.5.329 |
|----|--------|----------|----------|
| R-01 | Location-Header-Injection via erstellter Notiz-ID | `/examples/notes/<int>` | ✅ SAFE — nur int |
| R-02 | CRLF in WWW-Authenticate via JWT-Fehler | bereinigte, feste Meldung | ✅ SAFE |
| R-03 | Content-Type-Sniffing | `X-Content-Type-Options: nosniff` | ✅ SAFE |
| R-04 | Clickjacking | `X-Frame-Options: SAMEORIGIN` | ✅ SAFE |

### Phase 10 — CORS / SOP-Umgehung

| ID | Angriff | Erwartet | v1.5.329 |
|----|--------|----------|----------|
| C-01 | `Origin: null` (sandboxed iframe) | Vary: Origin, kein ACAO-Header | ✅ SAFE |
| C-02 | CRLF im Origin-Header | von der curl-/HTTP-Schicht bereinigt | ✅ SAFE |
| C-03 | Vary-Header-Cache-Poisoning | `Vary: Origin` vorhanden | ✅ SAFE |
| C-04 | Preflight mit injizierter Methode | Methode von PHP ignoriert | ✅ SAFE |
| C-05 | `Access-Control-Allow-Origin: *` | Header fehlt (Allowlist leer) | ✅ SAFE |

### Phase 11-20 — Kodierung / Protokoll / Timing

| ID | Angriff | Ergebnis |
|----|--------|--------|
| E-01 | Emoji / hohes Unicode in JSON | ✅ 201 (korrekt gespeichert) |
| E-02 | BiDi-RTL-Override (Spoofing-Risiko) | ✅ 201 (nur Anzeige) |
| E-05 | Paginierungs-SQLi via Query-Parameter | ✅ 422 (als Ganzzahl validiert) |
| H-06b | Gefalteter Authorization-Header | ⚠️ 500 (Bug im integrierten PHP-Server) |
| 20 | X-Request-Id mit 129 Zeichen | ✅ Server generiert neue zufällige ID |
| 21 | Log-Injection via X-Request-Id `%0a` | ✅ Abgelehnt (ungültige Zeichen) |
| 22 | Apache ServerTokens/ServerSignature | ✅ Nur `Server: Apache` |
| 23 | Privilegienerweiterung über JWT sub=admin | ✅ Claims nicht für Autorisierung verwendet |
| 26 | JWT-Replay (vor 2s abgelaufen) | ✅ 401 `Token has expired.` |
| 27 | Offenlegung von Stacktraces bei 500-Fehlern | ✅ Nur generische Nachricht |
| 28 | XSS in Problem-Details `instance` | ✅ URL-kodiert (sicher) |
| 29 | SSRF via Health-Check-Endpunkt | ✅ Keine URL akzeptiert |
| 15 | API-Key-Timing-Orakel | ✅ `hash_equals` — < 5 ms Diff |

---

## 3. Befunde

### VULN-01 — `.htaccess` über den integrierten PHP-Server lesbar ⚠️ MEDIUM

**Auslöser**: `curl http://localhost:8299/.htaccess`  
**Antwort**: 200 + vollständiger Dateiinhalt (Apache-Rewrite-Regeln)  
**Ursache**: Der in PHP integrierte Server (`php -S`) setzt `.htaccess`-Zugriffsbeschränkungen nicht durch — er behandelt `.htaccess` als statische Datei.  
**Auswirkung**: Gibt URL-Rewrite-Regeln preis. Der Inhalt ist nicht geheim (keine Passwörter/Tokens), bestätigt aber, dass Anfragen auf `index.php` umgeschrieben werden.  
**Gegenmaßnahme**: Den Apache-Container (`docker compose up -d app`) statt `php -S` für sicherheitssensible Tests verwenden. Apache gibt korrekt 403 zurück.

```bash
# Apache (correct): 403 Forbidden
curl -si http://localhost:8200/.htaccess | head -1

# PHP built-in server (exposed): 200 OK
curl -si http://localhost:8299/.htaccess | head -1
```

### VULN-02 — HTTP-Header-Folding bringt den integrierten PHP-Server zum Absturz ⚠️ LOW

**Auslöser**:
```
GET / HTTP/1.1\r\nHost: localhost\r\nX-NENE2-API-Key:\r\n <key>\r\n\r\n
```
**Antwort**: `HTTP/1.0 500 Internal Server Error` (leerer Body)  
**Ursache**: Der in PHP integrierte HTTP-Server unterstützt kein RFC-7230-Header-Folding (obsolet seit RFC 7230, der Sendern die Erzeugung verbietet). NENE2-Framework-Code ist nicht beteiligt.  
**Auswirkung**: Betrifft nur die Entwicklung (integrierter PHP-Server). Apache verarbeitet gefaltete Header korrekt.

### INFO-01 — Doppelte JSON-Schlüssel: letzter Wert gewinnt

`{"title":"first","title":"INJECTED"}` → `title = "INJECTED"`  
Standard-PHP-`json_decode`-Verhalten. Die Validierung wird auf den finalen (letzten) Wert angewendet, sodass sie sich auf diesem Weg nicht umgehen lässt. Zur Kenntnisnahme vermerkt.

---

## 4. Verifizierte Sicherheits-Invarianten

Diese Garantien galten über alle 150+ Testfälle hinweg:

| Invariante | Verifizierung |
|-----------|-------------|
| Alle SQL-Abfragen parametrisiert | SLEEP nicht ausgeführt; Injection-Payloads als Literale gespeichert |
| JWT muss HS256, eine gültige Signatur und ein Integer-exp haben | Alle 17 JWT-Angriffsvarianten blockiert oder gefahrlos ignoriert |
| API-Key mit `hash_equals` geprüft | Timing-Differenz < 5 ms über 10 Iterationen |
| `Content-Length`-Überlauf behandelt | 413 mit korrekten Headern, kein PHP-Warning-Leak |
| Security-Header bei jeder Antwort | CSP / XCTO / XFO / Referrer-Policy / Permissions-Policy bestätigt |
| `Server:` reduziert / `X-Powered-By:` entfernt | Apache-Antworten zeigen nur `Server: Apache` und kein `X-Powered-By` |
| Stacktraces nie im 500-Body | Nur generisches `"The server encountered an unexpected condition."` |
| Path-Traversal blockiert | Alle 15 Kodierungsvarianten geben 404 zurück |
| `.env` / `.git` / Backup-Dateien | Alle 404 im Document-Root |
| CORS-Standard: keine erlaubten Origins | `Access-Control-Allow-Origin` fehlt bei beliebigen Origins |

---

## 5. Die Testsuite ausführen

Minimale Wiederholung der wichtigsten Prüfungen (unter 5 Minuten):

```bash
TARGET=http://localhost:8299
APIKEY=pentest-key
SECRET=pentest-jwt-secret-32chars-min!!
CID=$(docker ps --filter "publish=8299" --format "{{.ID}}")

# 1. JWT alg:none
H=$(echo -n '{"typ":"JWT","alg":"none"}' | base64 -w0 | tr '+/' '-_' | tr -d '=')
P=$(echo -n '{"sub":"admin","exp":9999999999}' | base64 -w0 | tr '+/' '-_' | tr -d '=')
curl -si -H "Authorization: Bearer $H.$P." $TARGET/examples/protected | grep "HTTP/"
# expected: 401

# 2. SQL injection time-based
time curl -so /dev/null -X POST -H "Content-Type: application/json" \
  -d '{"title":"x'\'' AND SLEEP(3)--","body":"x"}' $TARGET/examples/notes
# expected: < 500ms total

# 3. Path traversal
curl -si "$TARGET/%2e%2e/%2e%2e/etc/passwd" | grep "HTTP/"
# expected: 404

# 4. Content-Length overflow
curl -si -X POST -H "Content-Length: 9999999999999" $TARGET/ | head -3
# expected: 413 Request Entity Too Large (not 200 + PHP warning)

# 5. API key timing
time (for i in $(seq 1 10); do
  curl -so /dev/null -H "X-NENE2-API-Key: a" $TARGET/machine/health
done)
# expected: similar timing to correct key (hash_equals)

# 6. .htaccess exposure (Apache only)
curl -si http://localhost:8200/.htaccess | grep "HTTP/"
# expected: 403

# 7. JWT exp required
NEXP=$(docker exec $CID php -r "
  require 'vendor/autoload.php';
  \$v = new Nene2\Auth\LocalBearerTokenVerifier('$SECRET');
  echo \$v->issue(['sub'=>'user1']);
")
curl -si -H "Authorization: Bearer $NEXP" $TARGET/examples/protected | grep "detail"
# expected: "Token must contain a numeric exp claim."
```

---

## Verwandte Anleitungen

- [Paginierungsgrenze & Limit-Injection](pagination-boundary-attack.md)
- [Webhook-Signatur-Verifizierung](webhook-signature-verification.md)
- [JWT-Authentifizierung hinzufügen](add-jwt-authentication.md)
- ADR 0011: Security-Review-Richtlinie
