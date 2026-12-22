# How-to : API de collecte de commentaires

## Vue d'ensemble

Ce guide décrit un système d'avis où les utilisateurs soumettent un score (1-5) et un commentaire pour une entité cible. Les admins peuvent lister tous les avis ; l'endpoint de statistiques public affiche les moyennes agrégées.

**Implémentation de référence** : `../NENE2-FT/feedbacklog/`

## Schéma

```sql
CREATE TABLE IF NOT EXISTS feedback (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL,
    target     TEXT    NOT NULL,
    score      INTEGER NOT NULL,   -- 1-5
    comment    TEXT    NOT NULL DEFAULT '',
    created_at TEXT    NOT NULL,
    UNIQUE (user_id, target)
);
```

## Routes

| Méthode | Chemin             | Auth   | Description                    |
|---------|-------------------|--------|--------------------------------|
| `POST`  | `/feedback`       | Utilisateur | Soumettre un avis   |
| `GET`   | `/feedback`       | Admin  | Lister tous les avis   |
| `GET`   | `/feedback/stats` | Aucune | Statistiques agrégées          |

## Prévention des doublons

`UNIQUE (user_id, target)` impose un seul avis par utilisateur et par cible au niveau DB. Une vérification au niveau applicatif est effectuée d'abord :

```php
$stmt = $this->pdo->prepare('SELECT id FROM feedback WHERE user_id = :uid AND target = :tgt');
$stmt->execute([...]);
if ($stmt->fetch() !== false) return 'already_submitted';
```

## Validation du score

```php
if (!is_int($score) || $score < 1 || $score > 5) {
    return $this->problem(422, 'validation-failed', 'score must be an integer 1-5.');
}
```

## Agrégation des statistiques

```sql
SELECT COUNT(*) AS cnt, AVG(score) AS avg FROM feedback WHERE target = :tgt
```

Retourner `null` pour la moyenne quand le nombre d'avis est nul, afin d'éviter `NaN` en JSON.

## Codes de statut HTTP

| Situation | Statut |
|-----------|--------|
| Avis soumis | 201 |
| Statistiques / liste | 200 |
| Pas de X-User-Id | 400 |
| Cible vide / score invalide | 422 |
| Pas de clé admin | 403 |
| Avis en double | 409 |
