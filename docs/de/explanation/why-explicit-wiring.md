# Warum explizite Abhängigkeits-Verdrahtung?

NENE2 verwendet explizite, handgeschriebene Abhängigkeits-Verdrahtung anstatt Autowiring oder konventionsbasierter Container-Magie. Diese Seite erklärt warum.

## Was explizite Verdrahtung bedeutet

```php
// RuntimeServiceProvider.php — jede Abhängigkeit ist ausgeschrieben
$container->bind(NoteRepositoryInterface::class, function (ContainerInterface $c) {
    return new PdoNoteRepository($c->get(DatabaseQueryExecutorInterface::class));
});
```

Zum Vergleich: Beim Autowiring untersucht der Container die Type-Hints der Konstruktoren und löst sie automatisch auf.

## Die Gründe für explizite Verdrahtung

### 1. Die Verdrahtung ist immer auffindbar

Beim Autowiring muss man für die Frage „Wie wird diese Klasse konstruiert?“ die Auflösungsregeln des Containers kennen und wissen, welche Interfaces gebunden sind und ob Decorators angewendet werden. Mit expliziter Verdrahtung liefert `grep -r 'NoteRepository'` in den Service-Provider-Dateien die vollständige Antwort.

### 2. Fehler zeigen sich beim Start, nicht erst zur Laufzeit

Ein explizites Binding, das auf eine fehlende Klasse verweist, ist für die statische Analyse sichtbar und schlägt beim Auflösen des Service fehl; der Front-Controller löst die Laufzeit und ihre Routen auf, bevor er eine Anfrage verarbeitet. Ein Fehler beim Autowiring zeigt sich dagegen womöglich erst, wenn ein bestimmter Codepfad in der Produktion durchlaufen wird.

### 3. KI-Agenten und statische Analyse können den Graphen verfolgen

Explizite Verdrahtung erzeugt einen Abhängigkeitsgraphen, den grep, PHPStan und LLM-Agenten ohne Ausführen des Containers traversieren können. Das ist wichtig für ein Framework, das KI-gestützte Entwicklung und Auslieferung unterstützen soll.

### 4. Keine Kopplung durch Annotationen oder Attribute

Manche DI-Container verwenden `#[Inject]`-Attribute oder `@inject`-Docblock-Annotationen, um die Auflösung zu steuern. Das koppelt Domänenklassen an die Container-Bibliothek. NENE2-Domänenklassen tragen keine Container-Annotationen.

## Kompromisse

| Explizite Verdrahtung | Autowiring |
|-----------------|------------|
| Immer lesbar | Weniger Boilerplate |
| Schnelles Scheitern beim Start | Praktisch für schnelles Scaffolding |
| Keine Magie | Erfordert Kenntnis der Container-Regeln |
| Ausführlich bei vielen Klassen | Skaliert automatisch |

NENE2 richtet sich an kleine, fokussierte API-Projekte, bei denen die Zahl der expliziten Bindings überschaubar bleibt. Wächst ein Projekt über einen handgeschriebenen Service-Provider hinaus, ist dies das Signal, zu prüfen, ob NENE2 noch die richtige Grundlage ist — nicht, Autowiring hinzuzufügen.

## Was das in der Praxis bedeutet

Service-Provider sind nach Zuständigkeit gruppiert (`RuntimeServiceProvider`, `NoteServiceProvider`). Jeder Provider registriert eine kleine Gruppe zusammengehöriger Services. Die Provider-Dateien sind das maßgebliche Verzeichnis dessen, was der Container kennt.

Das schrittweise Vorgehen beim Hinzufügen eines neuen Endpunkts beschreibt `docs/development/endpoint-scaffold.md`.
