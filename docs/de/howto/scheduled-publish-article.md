# How-to: Geplante Artikel-Veröffentlichung

> **FT-Referenz**: FT330 (`NENE2-FT/pubschedulelog`) — Artikel-Lebenszyklus (Entwurf/Planung/Veröffentlichung/Archivierung), Entwurfszugriff nur für Eigentümer, öffentlich zugängliche veröffentlichte Artikel, geplanter Veröffentlichungsauslöser, 34 Tests / 95 Assertions PASS.

Diese Anleitung zeigt, wie man ein Artikelverwaltungssystem mit verzögerter Veröffentlichung aufbaut: Autoren schreiben Entwürfe, planen sie für einen zukünftigen Zeitpunkt, und ein Hintergrund-Job (oder API-Aufruf) veröffentlicht sie.

## Schema

```sql
CREATE TABLE articles (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    author_id  INTEGER NOT NULL,
    title      TEXT    NOT NULL,
    body       TEXT    NOT NULL DEFAULT '',
    status     TEXT    NOT NULL DEFAULT 'draft',   -- draft | scheduled | published | archived
    publish_at TEXT,                               -- ISO-8601, NULL wenn nicht geplant
    created_at TEXT    NOT NULL,
    updated_at TEXT    NOT NULL
);
```

## Zustandsautomat

```
draft ──veröffentlichen──► published ──archivieren──► archived
  │
  └──planen──► scheduled ──(Zeit vergeht)──► published
  │               │
  │           unplanen
  │               │
  └───────────────┘
```

Nur die oben gezeigten Übergänge sind erlaubt; jeder andere Übergang gibt 409 zurück.

## Endpunkte

| Methode | Pfad | Beschreibung |
|--------|------|-------------|
| `POST`  | `/articles` | Entwurf erstellen (`X-User-Id` erforderlich) |
| `GET`   | `/articles/{id}` | Abrufen (Entwurf: nur Eigentümer; veröffentlicht: öffentlich) |
| `PUT`   | `/articles/{id}` | Entwurf aktualisieren (`X-User-Id` erforderlich) |
| `POST`  | `/articles/{id}/publish` | Sofort veröffentlichen |
| `POST`  | `/articles/{id}/schedule` | Für zukünftigen Zeitpunkt planen |
| `POST`  | `/articles/{id}/unschedule` | Auf Entwurf zurücksetzen |
| `POST`  | `/articles/{id}/archive` | Veröffentlichten Artikel archivieren |
| `GET`   | `/articles` | Auflisten (mit `?status=`-Filter) |
| `POST`  | `/publish-due` | Geplante Artikel veröffentlichen, deren publish_at erreicht ist |

## Entwurf erstellen

```php
POST /articles  X-User-Id: 1
{"title": "Hallo", "body": "Welt"}
→ 201  {"id": 1, "status": "draft", "author_id": 1}

// Keine Auth → 401
```

## Sichtbarkeitsregeln

```php
// Entwurf: nur Eigentümer
GET /articles/1  X-User-Id: 1  → 200   // Autor sieht eigenen Entwurf
GET /articles/1  X-User-Id: 2  → 404   // anderer Benutzer kann Entwurf nicht sehen
GET /articles/1               → 404   // keine Auth, Entwurf versteckt

// Veröffentlicht: alle
GET /articles/1               → 200   // öffentlich
```

## Veröffentlichen & Archivieren

```php
POST /articles/1/publish  X-User-Id: 1  → 200  {"status": "published"}
POST /articles/1/archive  X-User-Id: 1  → 200  {"status": "archived"}

// Kann Entwurf nicht archivieren
POST /articles/1/archive  X-User-Id: 1  → 409
```

## Planen

```php
// Für 1 Stunde ab jetzt planen
POST /articles/1/schedule  X-User-Id: 1
{"publish_at": "2026-05-27T15:00:00+09:00"}
→ 200  {"status": "scheduled", "publish_at": "2026-05-27T15:00:00+09:00"}

// Vergangene Zeit → 422
POST /articles/1/schedule  X-User-Id: 1
{"publish_at": "2020-01-01T00:00:00Z"}
→ 422

// Unplanen → zurück zu Entwurf
POST /articles/1/unschedule  X-User-Id: 1
→ 200  {"status": "draft", "publish_at": null}
```

## Veröffentlichung geplanter Artikel auslösen

Ein Cron-Job oder Admin-Endpunkt überführt alle geplanten Artikel mit `publish_at <= jetzt` in den Status "veröffentlicht":

```php
POST /publish-due
→ 200  {"published_count": 3}
```

## Artikel auflisten

```php
GET /articles?status=published      → 200  // öffentlich, keine Auth nötig
GET /articles?status=draft  X-User-Id: 1  → 200  // nur eigene Entwürfe
```

---

## Was man NICHT tun sollte

| Anti-Pattern | Risiko |
|---|---|
| Nicht authentifizierten Benutzern Entwürfe anzeigen | Unveröffentlichte Inhalte werden preisgegeben |
| Planung in der Vergangenheit erlauben | Artikel würde "sofort" über den Auslöser-Job veröffentlicht werden und so die Überprüfung umgehen |
| now() der Systemuhr in Tests für den Planungsauslöser verwenden | Tests werden zeitabhängig; im Test direkt einen geplanten Artikel mit vergangenem `publish_at` einfügen |
| Hartes Löschen beim Archivieren | Prüfpfad geht verloren; Status-Feld verwenden |
| Übergang von archiviert → veröffentlicht erlauben | Bringt entfernte Inhalte zurück; eine explizite erneute Veröffentlichung verlangen |
