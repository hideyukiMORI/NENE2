# Datenbanktest-Strategie

NENE2s Datenbankadapter-Tests sollten standardmäßig deterministisch sein und keinen entwicklerspezifischen Datenbankserver benötigen.

## Standardstrategie

Die vom Framework gepflegten Datenbankadapter-Tests verwenden zunächst eine SQLite-In-Memory-Datenbank.

Gründe:

- Tests laufen innerhalb des vorhandenen PHP-Containers
- Keine lokalen MySQL- oder PostgreSQL-Anmeldedaten erforderlich
- Jeder Test kann sein eigenes Schema erstellen
- Tests bleiben schnell genug für `composer check`
- Adapter bleiben leicht zu untersuchen und nachzuvollziehen

Standardbefehl für gezielte Datenbankadapter-Prüfungen:

```bash
docker compose run --rm app composer test:database
```

`composer check` führt weiterhin die vollständige PHPUnit-Suite einschließlich Datenbankadapter-Tests aus.

## Aufbau der Tests

Datenbankadapter-Tests sollten:

- das Schema im Test erstellen
- kleine, deterministische Daten verwenden
- produktionsnahe Anmeldedaten vermeiden
- nicht vom Migrationsstand abhängen (außer der Test betrifft explizit Migrationen)
- typisierte Konfigurationsobjekte gegenüber rohen Umgebungsvariablen bevorzugen
- SQL-Erwartungen nahe am getesteten Adapter platzieren

## Externe Datenbanken

Für Adapter-Verhalten, das SQLite nicht abdecken kann, steht eine MySQL-Verifikation über Docker Compose zur Verfügung.

Service starten und Opt-in-Befehl ausführen:

```bash
docker compose up -d mysql
docker compose run --rm app composer test:database:mysql
```

Dieser Pfad verifiziert den Aufbau der PDO-MySQL-Verbindung, die parametrisierte Query-Ausführung und das Transaktions-Rollback gegen einen echten MySQL-Service.

Externe Datenbanktests bleiben Opt-in, bis dokumentierte Service-Container und sichere Anmeldedaten in der CI vorhanden sind. Sie blockieren nicht den lokalen Standardpfad mit `composer check`.

Die Standardwerte in Docker Compose sind Anmeldedaten ausschließlich für die lokale Entwicklung. Überschreiben Sie sie bei Bedarf über Umgebungsvariablen und committen Sie keine echten Datenbank-Secrets.

## Migrationstests

Migrationstests sollten von Repository-Adapter-Tests getrennt sein.

Werden Migrationstests eingeführt, sollten sie Folgendes definieren:

- welcher Datenbankservice in CI verwendet wird
- wie das Schema zwischen Läufen zurückgesetzt wird
- ob Seeds erlaubt sind
- welcher Composer-Befehl ausgeführt wird
- was passiert, wenn eine Migration absichtlich irreversibel ist
