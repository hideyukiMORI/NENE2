# How-to: Abonnement-Plan-Verwaltung

> **FT-Referenz**: FT328 (`NENE2-FT/planlog`) — Plan-Katalog, Abonnement-Lebenszyklus pro Benutzer
> (abonnieren / wechseln / kündigen), Zugriff nur für Eigentümer, ATK-Bewertung; 20 Tests / 69 Assertions PASS.

Diese Anleitung zeigt, wie eine Abonnement-Verwaltungs-API aufgebaut wird, bei der Benutzer einen von
mehreren vordefinierten Plänen abonnieren, den Plan wechseln und kündigen können.

## Schema

```sql
CREATE TABLE plans (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    slug       TEXT    NOT NULL UNIQUE,
    name       TEXT    NOT NULL,
    price_cents INTEGER NOT NULL,
    created_at TEXT    NOT NULL
);

CREATE TABLE subscriptions (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id      INTEGER NOT NULL UNIQUE,  -- eine Zeile pro Benutzer; POST reaktiviert ein gekündigtes Abonnement
    plan_slug    TEXT    NOT NULL REFERENCES plans(slug),
    status       TEXT    NOT NULL DEFAULT 'active',  -- 'active' | 'cancelled'
    cancelled_at TEXT,
    created_at   TEXT    NOT NULL,
    updated_at   TEXT    NOT NULL
);
```

Vorab angelegte Pläne (Preise in Cent): `free` (0), `pro` (980), `enterprise` (9800).

## Authentifizierungsmodell

Alle Abonnement-Endpunkte erfordern `X-Actor-Id: {userId}`. Der Zugriff auf das Abonnement eines
anderen Benutzers gibt **403** zurück.

## Endpunkte

| Methode   | Pfad | Beschreibung |
|-----------|------|-------------|
| `GET`     | `/plans` | Alle Pläne auflisten (öffentlich) |
| `POST`    | `/users/{id}/subscription` | Abonnieren |
| `GET`     | `/users/{id}/subscription` | Abonnement abrufen (nur Eigentümer) |
| `PUT`     | `/users/{id}/subscription` | Plan wechseln (nur Eigentümer) |
| `DELETE`  | `/users/{id}/subscription` | Kündigen (nur Eigentümer) |

## Pläne auflisten

```php
GET /plans
→ 200
{
  "count": 3,
  "items": [
    {"slug": "free",       "name": "Free",       "price_cents": 0},
    {"slug": "pro",        "name": "Pro",         "price_cents": 980},
    {"slug": "enterprise", "name": "Enterprise",  "price_cents": 9800}
  ]
}
// Nach price_cents ASC geordnet
```

## Abonnieren

```php
POST /users/1/subscription  X-Actor-Id: 1
{"plan": "pro"}
→ 201
{"plan_slug": "pro", "status": "active", "cancelled_at": null}

// Bereits abonniert
POST /users/1/subscription  X-Actor-Id: 1  {"plan": "free"}
→ 409 Conflict

// Unbekannter Plan
POST /users/1/subscription  X-Actor-Id: 1  {"plan": "platinum"}
→ 404

// Endpunkt eines anderen Benutzers
POST /users/1/subscription  X-Actor-Id: 2  {"plan": "free"}
→ 403 Forbidden
```

## Abonnement abrufen

```php
GET /users/1/subscription  X-Actor-Id: 1
→ 200  {"plan_slug": "pro", "status": "active", ...}

// Kein Abonnement
GET /users/1/subscription  X-Actor-Id: 1  → 404

// Anderer Benutzer
GET /users/1/subscription  X-Actor-Id: 2  → 403
```

## Plan wechseln

```php
PUT /users/1/subscription  X-Actor-Id: 1  {"plan": "enterprise"}
→ 200  {"plan_slug": "enterprise", "status": "active"}

// Upgrade und Downgrade beide erlaubt
PUT /users/1/subscription  X-Actor-Id: 1  {"plan": "free"}
→ 200

// Kein Abonnement zum Wechseln
PUT /users/1/subscription  X-Actor-Id: 1  {"plan": "pro"}  → 404

// Versuch, ein gekündigtes Abonnement zu wechseln
PUT /users/1/subscription  X-Actor-Id: 1  {"plan": "pro"}  → 409
```

## Kündigen

```php
DELETE /users/1/subscription  X-Actor-Id: 1  → 204

// Nach Kündigung zeigt GET gekündigten Status
GET /users/1/subscription  X-Actor-Id: 1
→ 200  {"status": "cancelled", "cancelled_at": "2026-05-27T..."}
```

---

## ATK-Bewertung — Cracker-Mindset-Angriffstest

### ATK-01 — Abonnement für anderen Benutzer erstellen 🚫 BLOCKED

**Angriff**: Angreifer sendet `POST /users/1/subscription  X-Actor-Id: 2`, um ein Abonnement auf dem Konto des Opfers zu starten.
**Ergebnis**: BLOCKED — Die Akteur-ID wird mit der Benutzer-ID im Pfad verglichen. Bei Abweichung → 403.

---

### ATK-02 — Abonnement eines anderen Benutzers kündigen 🚫 BLOCKED

**Angriff**: Angreifer kündigt das kostenpflichtige Abonnement des Opfers via `DELETE /users/1/subscription  X-Actor-Id: 2`.
**Ergebnis**: BLOCKED — Dieselbe Prüfung von Akteur und Pfad. 403 zurückgegeben.

---

### ATK-03 — Opfer auf Free-Plan herabstufen 🚫 BLOCKED

**Angriff**: `PUT /users/1/subscription  X-Actor-Id: 2  {"plan": "free"}`.
**Ergebnis**: BLOCKED — 403 auf benutzerübergreifendem Pfad.

---

### ATK-04 — Doppeltes Abonnement zur Umgehung der Zahlung 🚫 BLOCKED

**Angriff**: Zwei schnelle `POST /users/1/subscription`-Anfragen einreichen, in der Hoffnung, dass beide eingefügt werden, bevor der UNIQUE-Constraint greift.
**Ergebnis**: BLOCKED — `UNIQUE(user_id)` auf der Abonnement-Tabelle verhindert doppelte Zeilen. Das zweite Insert verletzt den Constraint → 409.

---

### ATK-05 — Abonnieren mit ungültigem Plan-Slug ✅ SAFE

**Angriff**: `{"plan": "'; DROP TABLE plans; --"}` oder unbekannte Slugs.
**Ergebnis**: SAFE — Ob der Plan existiert, wird über ein parametrisiertes SELECT geprüft. SQL-Injection wird verhindert. Unbekannter Slug → 404.

---

### ATK-06 — Gekündigtes Abonnement via PUT reaktivieren 🚫 BLOCKED

**Angriff**: Nach der Kündigung sendet der Angreifer ein PUT, um das Abonnement ohne Neuabschluss (und damit ohne Zahlung) zu reaktivieren.
**Ergebnis**: BLOCKED — PUT auf ein gekündigtes Abonnement gibt 409 zurück. Erforderlich ist ein neues Abonnement (POST), bei dem Zahlungsprüfungen erzwungen werden können.

---

### ATK-07 — Für nicht existierenden Benutzer abonnieren 🚫 BLOCKED

**Angriff**: `POST /users/9999/subscription  X-Actor-Id: 9999`.
**Ergebnis**: BLOCKED — Benutzer-Existenz wird vor der Abonnement-Erstellung validiert. 404 zurückgegeben.

---

### ATK-08 — Abonnement ohne Auth lesen 🚫 BLOCKED

**Angriff**: `GET /users/1/subscription` ohne `X-Actor-Id`-Header.
**Ergebnis**: BLOCKED — Fehlender Akteur → 401.

---

### ATK-09 — Typverwechslung bei Pfad-/Akteur-ID 🚫 BLOCKED

**Angriff**: `X-Actor-Id: 1abc` oder `X-Actor-Id: 1.0`, um den Integer-Vergleich zu verwirren.
**Ergebnis**: BLOCKED — Akteur-ID wird als positive Ganzzahl validiert. Nicht-Ziffern → 401.

---

### ATK-10 — Plan-Slugs via Trial-and-Error enumerieren 🚫 BLOCKED

**Angriff**: `{"plan": "internal"}`, `{"plan": "vip"}` usw. ausprobieren, um verborgene Pläne zu entdecken.
**Ergebnis**: BLOCKED — Unbekannter Plan → 404. Es entstehen keine Nebeneffekte. Ratenbegrenzung hinzufügen, um vor Enumeration im großen Maßstab zu schützen.

---

### ATK-11 — Gleichen Plan abonnieren (No-Op-Angriff) 🚫 BLOCKED

**Angriff**: Ein PUT mit dem Slug des aktuellen Plans senden, um ein Abrechnungsereignis auszulösen.
**Ergebnis**: BLOCKED — Wechsel zum gleichen Plan gibt 200 zurück (ein beabsichtigtes No-Op); für einen identischen Plan wird kein Abrechnungsereignis ausgelöst.

---

### ATK-12 — IDOR via numerische Benutzer-ID-Inkrementierung ✅ SAFE

**Angriff**: Angreifer erhöht die Benutzer-ID (`/users/1`, `/users/2`, ...), um Abonnements zu enumerieren.
**Ergebnis**: SAFE — Alle Abonnement-Endpunkte erfordern Akteur == Pfad-Benutzer. Anderer Akteur → 403. Enumeration enthüllt keine Daten.

---

### ATK-Zusammenfassung

| ID | Angriff | Ergebnis |
|----|---------|---------|
| ATK-01 | Für anderen Benutzer abonnieren | 🚫 BLOCKED |
| ATK-02 | Abonnement eines anderen Benutzers kündigen | 🚫 BLOCKED |
| ATK-03 | Anderen Benutzer herabstufen | 🚫 BLOCKED |
| ATK-04 | Umgehung durch doppeltes Abonnement | 🚫 BLOCKED |
| ATK-05 | Injection eines ungültigen Plan-Slugs | ✅ SAFE |
| ATK-06 | Nach Kündigung via PUT reaktivieren | 🚫 BLOCKED |
| ATK-07 | Für nicht existierenden Benutzer abonnieren | 🚫 BLOCKED |
| ATK-08 | Ohne Auth lesen | 🚫 BLOCKED |
| ATK-09 | Typverwechslung bei der Akteur-ID | 🚫 BLOCKED |
| ATK-10 | Plan-Slug-Enumeration | 🚫 BLOCKED |
| ATK-11 | No-Op-Angriff mit gleichem Plan | 🚫 BLOCKED |
| ATK-12 | IDOR via Benutzer-ID-Inkrementierung | ✅ SAFE |

**10 BLOCKED, 2 SAFE, 0 EXPOSED** — Keine kritischen Befunde.

---

## Was man NICHT tun sollte

| Anti-Muster | Risiko |
|---|---|
| PUT auf gekündigtem Abonnement erlauben | Angreifer reaktiviert ohne Zahlung |
| Kein UNIQUE-Constraint auf user_id | Gleichzeitige Abonnements erstellen mehrere Zeilen |
| 404 statt 403 für benutzerübergreifende Zugriffe zurückgeben | 404 verbirgt zwar die Existenz, aber auch den Autorisierungsfehler; 403 explizit verwenden |
| Abonnement bei Kündigung per Hard Delete löschen | Die Audit-Spur geht verloren; `status: cancelled` + `cancelled_at` verwenden |
