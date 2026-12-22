# Stratégie de base de données de test

Les tests d'adaptateurs de base de données de NENE2 doivent être déterministes par défaut et ne pas nécessiter de serveur de base de données propre au développeur.

## Stratégie par défaut

Les tests d'adaptateurs de base de données maintenus par le framework utilisent en priorité des bases de données SQLite en mémoire.

Raisons :

- Les tests s'exécutent dans le conteneur PHP existant
- Aucun identifiant MySQL ou PostgreSQL local n'est requis
- Chaque test peut créer son propre schéma
- Les tests restent assez rapides pour `composer check`
- Les adaptateurs restent faciles à inspecter et à comprendre

Commande par défaut pour les vérifications ciblées d'adaptateurs de base de données :

```bash
docker compose run --rm app composer test:database
```

`composer check` continue d'exécuter la suite PHPUnit complète, y compris les tests d'adaptateurs de base de données.

## Forme des tests

Les tests d'adaptateurs de base de données doivent :

- créer le schéma dans le test
- utiliser de petits jeux de données déterministes
- éviter les identifiants proches de ceux de la production
- éviter de dépendre de l'état des migrations (sauf si le test concerne explicitement les migrations)
- préférer des objets de configuration typés aux variables d'environnement brutes
- placer les assertions SQL près de l'adaptateur testé

## Bases de données externes

Pour les comportements d'adaptateur que SQLite ne peut pas couvrir, la vérification MySQL via Docker Compose est disponible.

Démarrez le service et exécutez la commande facultative :

```bash
docker compose up -d mysql
docker compose run --rm app composer test:database:mysql
```

Ce parcours vérifie la création d'une connexion PDO MySQL, l'exécution de requêtes paramétrées et le rollback d'une transaction sur un vrai service MySQL.

Les tests sur des bases de données externes restent facultatifs jusqu'à ce que des conteneurs de service documentés et des identifiants sécurisés existent en CI. Ils ne bloquent pas le parcours `composer check` local par défaut.

Les valeurs par défaut Docker Compose sont des identifiants réservés au développement local. Remplacez-les au moyen de variables d'environnement si nécessaire, et ne committez pas de vrais secrets de base de données.

## Tests de migration

Les tests de migration doivent être séparés des tests des adaptateurs de repository.

Lors de l'introduction de tests de migration, définissez :

- le service de base de données à utiliser en CI
- comment réinitialiser le schéma entre les exécutions
- si les seeds sont autorisés
- la commande Composer à exécuter
- le comportement lorsque les migrations sont intentionnellement irréversibles
