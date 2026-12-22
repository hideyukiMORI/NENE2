# How-to : Gestion des fuseaux horaires

La gestion des fuseaux horaires en PHP comporte plusieurs modes de défaillance silencieux. Ce guide couvre les patterns et les pièges rencontrés lors d'essais sur le terrain réels de NENE2.

## Toujours préciser le fuseau horaire à la création d'un `DateTimeImmutable`

`new DateTimeImmutable('now')` utilise le paramètre ini `date.timezone` du serveur, qui varie d'un environnement à l'autre. Toujours passer `UTC` explicitement pour les horodatages côté serveur :

```php
// Fragile — dépend du date.timezone du serveur
$now = new \DateTimeImmutable('now');

// Correct — toujours UTC
$now = new \DateTimeImmutable('now', new \DateTimeZone('UTC'));
```

Pour les horodatages stockés, formater en ISO 8601 UTC :

```php
$now->format('Y-m-d\TH:i:s\Z') // → "2026-05-20T15:00:00Z"
```

## Valider explicitement les identifiants de fuseau horaire IANA

Le constructeur `DateTimeZone` de PHP accepte des abréviations de fuseau horaire comme `"EST"` sans lever d'exception, mais ce ne sont pas des identifiants IANA canoniques. `"America/New_York"` est la forme IANA correcte.

```php
// Ceci réussit — mais "EST" n'est pas un identifiant IANA
$tz = new \DateTimeZone('EST'); // aucune exception !

// Validation correcte :
try {
    $tz = new \DateTimeZone($input);
} catch (\Exception) {
    throw new InvalidTimezoneException("Unknown timezone: $input");
}

// Vérification d'appartenance supplémentaire pour les abréviations non IANA :
if (!in_array($input, \DateTimeZone::listIdentifiers(), true)) {
    throw new InvalidTimezoneException("Unknown timezone: $input");
}
```

Sans la vérification `listIdentifiers()`, `"EST"`, `"PST"` et les abréviations similaires passent silencieusement.

## Analyser les chaînes de date-heure locale avec `createFromFormat`

Pour accepter une date-heure locale saisie par l'utilisateur (sans offset de fuseau horaire), utiliser `createFromFormat` avec un format et un fuseau horaire explicites :

```php
$tz    = new \DateTimeZone('Asia/Tokyo');
$local = \DateTimeImmutable::createFromFormat('Y-m-d\TH:i:s', '2026-06-01T10:00:00', $tz);

if ($local === false) {
    // Format invalide — '2026/06/01 10:00', '2026-06-01', etc. retournent tous false
    throw new \InvalidArgumentException('Invalid datetime format. Expected YYYY-MM-DDTHH:mm:ss.');
}
```

Préférer `createFromFormat` à `new DateTimeImmutable($str, $tz)` — le constructeur est laxiste et accepte silencieusement de nombreux formats.

## Convertir l'heure locale en UTC pour le stockage

```php
$utc = $local->setTimezone(new \DateTimeZone('UTC'));
// Stocker sous la forme : $utc->format('Y-m-d\TH:i:s\Z')
```

Toujours stocker en UTC dans la base de données. Stocker à côté le nom du fuseau horaire d'origine afin de pouvoir reconstituer l'heure locale à la lecture.

## Transition DST : heures locales ambiguës

Lors du passage à l'heure d'hiver (ex. `America/New_York`, le premier dimanche de novembre), certaines heures locales se produisent deux fois :

- `2026-11-01 01:30 AM` existe à la fois en EDT (UTC-4) et en EST (UTC-5)

PHP lève l'ambiguïté en choisissant la **première occurrence** (heure d'été/DST) :

```php
$dt = \DateTimeImmutable::createFromFormat(
    'Y-m-d\TH:i:s',
    '2026-11-01T01:30:00',
    new \DateTimeZone('America/New_York'),
);
// → 05:30 UTC (EDT = UTC-4), pas 06:30 UTC (EST = UTC-5)
```

Ce comportement est conforme au standard IANA. Si l'application doit distinguer les deux occurrences (ex. pour des systèmes de calendrier), il faut le gérer au niveau de l'application — PHP n'expose pas d'API pour choisir la seconde occurrence.

## Pattern complet de conversion heure locale → UTC

```php
use Schedule\Event\InvalidTimezoneException;

function localToUtc(string $localDatetime, string $ianaTimezone): \DateTimeImmutable
{
    try {
        $tz = new \DateTimeZone($ianaTimezone);
    } catch (\Exception) {
        throw new InvalidTimezoneException("Unknown timezone: $ianaTimezone");
    }

    // Rejeter les abréviations non IANA (ex. "EST")
    if (!in_array($ianaTimezone, \DateTimeZone::listIdentifiers(), true)) {
        throw new InvalidTimezoneException("Unknown timezone: $ianaTimezone");
    }

    $local = \DateTimeImmutable::createFromFormat('Y-m-d\TH:i:s', $localDatetime, $tz);

    if ($local === false) {
        throw new \InvalidArgumentException("Cannot parse datetime: $localDatetime");
    }

    return $local->setTimezone(new \DateTimeZone('UTC'));
}
```

## Requêtes de liste multi-fuseaux

Pour lister des événements stockés en UTC, les convertir dans le fuseau horaire de l'utilisateur qui les consulte au moment de la sortie :

```php
$viewTz = QueryStringParser::string($request, 'timezone');

if ($viewTz !== null) {
    try {
        $tz    = new \DateTimeZone($viewTz);
        $local = (new \DateTimeImmutable($event->startUtc, new \DateTimeZone('UTC')))->setTimezone($tz);
        $data['start_local'] = $local->format('Y-m-d\TH:i:s');
    } catch (\Exception) {
        // Fuseau horaire demandé invalide — omettre silencieusement la conversion
    }
}
```

---

## Spécifique à SQLite : `datetime('now')` retourne toujours UTC

Les fonctions de date/heure intégrées de SQLite opèrent toujours en **UTC**, quels que soient le fuseau horaire du système d'exploitation du serveur ou le paramètre `date.timezone` de PHP.

```sql
SELECT datetime('now');          -- → "2026-05-27 11:30:00"  (UTC)
SELECT date('now');              -- → "2026-05-27"            (date UTC)
SELECT date('now', '+1 day');    -- → "2026-05-28"            (UTC + 1 jour)
SELECT datetime('now', '-9 hours'); -- → approximation de l'heure locale JST (offset manuel — à éviter)
```

**C'est généralement ce que l'on souhaite** : stocker les horodatages en TEXT UTC et comparer en UTC.

### Filtrer par « aujourd'hui » en UTC

```sql
-- Enregistrements créés aujourd'hui (UTC)
SELECT * FROM events WHERE DATE(created_at) = DATE('now');

-- Enregistrements des 30 prochains jours (UTC)
SELECT * FROM reminders WHERE reminder_at <= DATE('now', '+30 days');

-- Enregistrements d'un mois donné (UTC)
SELECT * FROM logs WHERE STRFTIME('%Y-%m', created_at) = '2026-05';
```

### Le piège : « aujourd'hui » diffère selon le fuseau horaire

Si vos utilisateurs sont en JST (UTC+9), « aujourd'hui » en JST commence 9 heures avant « aujourd'hui » en UTC. `DATE('now')` dans SQLite retourne la date UTC ; les deux peuvent donc différer.

```php
// Incorrect : DATE('now') de SQLite = date UTC, pas la date locale de l'utilisateur
$rows = $this->db->fetchAll("SELECT * FROM tasks WHERE DATE(due_date) = DATE('now')");

// Correct : calculer le « aujourd'hui » de l'utilisateur en PHP et le passer en paramètre
$todayUtc = (new \DateTimeImmutable('now', new \DateTimeZone('UTC')))->format('Y-m-d');
$rows = $this->db->fetchAll(
    "SELECT * FROM tasks WHERE DATE(due_date) = ?",
    [$todayUtc],
);
```

Pour un service où « aujourd'hui » signifie UTC, `DATE('now')` convient. Pour les fonctionnalités de type « à faire aujourd'hui » destinées aux utilisateurs, calculer la limite en PHP avec le fuseau horaire de l'utilisateur et la passer comme paramètre lié.

### Intervalle dynamique avec une valeur de colonne

SQLite permet de combiner `date()` avec une chaîne construite à partir d'une valeur de colonne :

```sql
-- Enregistrements où next_review_at = aujourd'hui d'après la colonne interval_days
SELECT * FROM cards WHERE next_review_at <= DATE('now');

-- Calcul dynamique de la prochaine date de révision (stocker le résultat, ne pas s'appuyer dessus dans un SELECT)
SELECT DATE('now', '+' || interval_days || ' days') AS next_date FROM cards;
```

C'est utile dans une instruction `UPDATE` pour faire avancer une planification :

```php
$this->db->execute(
    "UPDATE cards SET next_review_at = DATE('now', '+' || interval_days || ' days') WHERE id = ?",
    [$cardId],
);
```

### Référence des formats `STRFTIME`

| Pattern | Sortie | Utilisation |
|---------|--------|-------------|
| `%Y-%m-%d` | `2026-05-27` | Date complète |
| `%Y-%m` | `2026-05` | Regroupement par année-mois |
| `%Y-%W` | `2026-22` | Année + numéro de semaine **commençant le dimanche** (0–53) |
| `%H:%M:%S` | `11:30:00` | Heure seule |
| `%s` | Timestamp Unix | Secondes entières depuis l'epoch |

**`%W` commence le dimanche**, et ne suit pas ISO 8601 (qui commence le lundi). Pour des numéros de semaine commençant le lundi, calculer les limites de la semaine en PHP :

```php
// Obtenir le lundi de la semaine ISO courante
$monday = (new \DateTimeImmutable('now', new \DateTimeZone('UTC')))
    ->modify('Monday this week')
    ->format('Y-m-d');

$sunday = (new \DateTimeImmutable($monday))->modify('+6 days')->format('Y-m-d');

$rows = $this->db->fetchAll(
    "SELECT * FROM workouts WHERE workout_date BETWEEN ? AND ?",
    [$monday, $sunday],
);
```
