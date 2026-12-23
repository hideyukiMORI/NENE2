# Verteilte Sperren

Eine verteilte Sperre verhindert, dass nebenläufige Prozesse einen kritischen Abschnitt gleichzeitig ausführen. DB-gestützte Sperren tauschen Durchsatz gegen Einfachheit — kein Redis erforderlich, und dieselbe DB, die Ihre Daten enthält, enthält auch Ihre Sperren.

## Kernkonzepte

- **Ressource**: der Name der zu sperrenden Sache (z. B. `job:42`, `report:monthly-2026-05`)
- **Eigentümer**: ein Token, das den Sperr-Halter identifiziert — nur der Eigentümer kann freigeben oder erneuern
- **Ablauf (TTL)**: Sperren laufen automatisch ab, damit ein abgestürzter Eigentümer eine Sperre nicht für immer halten kann
- **Übernahme veralteter Sperren**: eine abgelaufene Sperre kann von einem neuen Eigentümer übernommen werden

## Schema

```sql
CREATE TABLE distributed_locks (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    resource    TEXT    NOT NULL UNIQUE,
    owner       TEXT    NOT NULL,
    expires_at  TEXT    NOT NULL,
    acquired_at TEXT    NOT NULL
);
```

Der `UNIQUE`-Constraint auf `resource` stellt sicher, dass nur eine Zeile pro Ressource existiert. Gleichzeitige INSERTs werden auf DB-Ebene serialisiert.

## Logik zum Erwerben der Sperre

```php
public function acquire(string $resource, string $owner, string $expiresAt, string $now): ?LockRecord
{
    $existing = $this->findByResource($resource);

    if ($existing === null) {
        // Keine Sperre — INSERT (bei einer Race-Condition löst der UNIQUE-Constraint hier eine Exception aus; abfangen und null zurückgeben)
        $this->executor->execute(
            'INSERT INTO distributed_locks (resource, owner, expires_at, acquired_at) VALUES (?, ?, ?, ?)',
            [$resource, $owner, $expiresAt, $now],
        );
        return $this->findByResource($resource);
    }

    if ($existing->isExpired($now) || $existing->owner === $owner) {
        // Abgelaufen (veraltet) oder gleicher Eigentümer der wieder aneignet — UPDATE zum Übernehmen
        $this->executor->execute(
            'UPDATE distributed_locks SET owner = ?, expires_at = ?, acquired_at = ? WHERE resource = ?',
            [$owner, $expiresAt, $now, $resource],
        );
        return $this->findByResource($resource);
    }

    // Wird von einem anderen Eigentümer gehalten und noch gültig — kann nicht angeeignet werden
    return null;
}
```

Rückgabewert-Konventionen:
- Gibt bei Erfolg einen `LockRecord` zurück (`acquired: true` in der API-Antwort)
- Gibt `null` zurück, wenn die Sperre von einem anderen Eigentümer gehalten wird (`acquired: false`)

## Freigabe nur durch den Eigentümer

Nur der Eigentümer darf freigeben. 403 zurückzugeben (nicht 404), wenn der Eigentümer nicht übereinstimmt, teilt dem Aufrufer mit, dass die Sperre existiert, er sie aber nicht hält:

```php
return match ($result) {
    ReleaseResult::Released  => $this->json->create([], 204),
    ReleaseResult::NotFound  => $this->problems->create($request, 'not-found', 'Lock not found.', 404, ''),
    ReleaseResult::Forbidden => $this->problems->create($request, 'forbidden', 'Owner mismatch.', 403, ''),
};
```

## TTL-Erneuerung

Lang laufende Tasks müssen ihre Sperre verlängern, bevor sie abläuft. Nur der aktuelle Eigentümer darf erneuern — ein Erneuerungsversuch durch den falschen Eigentümer gibt 409 zurück (nicht 403), weil er auf einen Zustandskonflikt hinweist und nicht auf eine fehlende Berechtigung:

```php
if ($existing->isExpired($now)) {
    return null; // → 409: abgelaufene Sperre kann nicht erneuert werden (jemand anderes hält sie möglicherweise jetzt)
}
if ($existing->owner !== $owner) {
    return null; // → 409: falscher Eigentümer
}
// expires_at verlängern
```

## Erkennung veralteter Sperren

`LockRecord::isExpired()` vergleicht die aktuelle Zeit mit `expires_at`:

```php
public function isExpired(string $now): bool
{
    return $now >= $this->expiresAt;
}
```

Das bedeutet: `GET /locks/{resource}` gibt 404 für abgelaufene Sperren zurück (abgelaufene Sperren gelten also als nicht vorhanden), und `POST /locks/{resource}` lässt einen neuen Eigentümer eine abgelaufene Sperre beanspruchen.

## Designentscheidungen

**Warum nicht Redis SETNX?**
Redis bietet atomares SETNX mit TTL in einem einzigen Befehl und ist der Produktionsstandard für Sperren mit hohem Durchsatz. DB-gestützte Sperren sind einfacher zu deployen (kein zusätzlicher Dienst), konsistent mit Ihren übrigen Transaktionsdaten und ausreichend für Szenarien mit geringer bis mittlerer Konkurrenz um Sperren (Hintergrund-Jobs, Berichtserstellung, Batch-Verarbeitung).

**Warum nicht DELETE+INSERT beim erneuten Erwerb?**
UPDATE bewahrt die Zeilen-ID und ist atomar. DELETE+INSERT würde ein kurzes Zeitfenster erzeugen, in dem keine Sperrzeile existiert, was einem gleichzeitigen Prozess ermöglicht, INSERT auszuführen und die Sperre zu stehlen.

**Warum `acquired_at` von `expires_at` trennen?**
`acquired_at` ist der Zeitpunkt, zu dem die Eigentümerschaft zuletzt begründet wurde (nützlich für Audits). `expires_at` ändert sich bei der Erneuerung. Sie getrennt zu halten vermeidet Mehrdeutigkeit.

**Nicht blockierend per Design**
Der Sperr-Endpunkt antwortet sofort mit `acquired: false`, anstatt zu blockieren, bis die Sperre verfügbar ist. Aufrufer implementieren ihre eigene Wiederholungsstrategie (exponentielles Backoff, Dead-Letter-Queue usw.) basierend auf ihren Timeout-Anforderungen.
