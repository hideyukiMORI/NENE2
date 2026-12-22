# How-to: Refresh-Token-Muster

> **FT-Referenz**: FT281 (`NENE2-FT/refreshlog`) — Refresh-Token-Muster: kurzlebiges Access-Token (JWT, 5 Min.) + langlebiges Refresh-Token (7 Tage), SHA-256-Hash-Speicherung, Token-Rotation bei Verwendung, Erkennung von Replay-Angriffen (widerrufenes Token → alle Tokens widerrufen), Logout gibt immer 204 zurück, 15 Tests / 63 Assertions PASS.

Diese Anleitung zeigt, wie man das Refresh-Token-Muster implementiert — kurzlebige Access-Tokens für Sicherheit, Refresh-Tokens für Sitzungskontinuität.

## Warum es wichtig ist

JWTs sind zustandslos. Einmal ausgestellt, lassen sie sich nicht widerrufen und bleiben bis zu ihrem Ablauf gültig. Eine TTL von 5 Minuten begrenzt den Schaden, wenn ein Token gestohlen wird. Refresh-Tokens verlängern Sitzungen ohne wiederholte Passwortabfragen und können bei jeder Verwendung rotiert (widerrufen und neu ausgestellt) werden, um Diebstahl zu erkennen.

## Schema

```sql
CREATE TABLE IF NOT EXISTS refresh_tokens (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id    INTEGER NOT NULL REFERENCES users(id),
    token_hash TEXT    NOT NULL UNIQUE,
    expires_at TEXT    NOT NULL,
    revoked    INTEGER NOT NULL DEFAULT 0,
    created_at TEXT    NOT NULL
);
```

`token_hash` speichert den SHA-256-Hash des rohen Tokens — niemals den rohen Wert. `revoked` ist ein Soft-Delete-Flag (statt hartem Löschen, damit Replays erkannt werden können).

## Endpunkte

| Methode | Pfad | Auth | Beschreibung |
|--------|------|------|-------------|
| `POST` | `/auth/login` | Keine | E-Mail + Passwort → Access-Token + Refresh-Token |
| `POST` | `/auth/refresh` | Refresh-Token im Body | Refresh-Token rotieren, neues Paar ausstellen |
| `POST` | `/auth/logout` | Refresh-Token im Body | Refresh-Token widerrufen |
| `GET` | `/auth/me` | Bearer-Access-Token | Informationen zum aktuellen Benutzer abrufen |

## Token-Lebensdauer

```php
private const int ACCESS_TOKEN_TTL_SECONDS = 300; // 5 Minuten — kurz für Sicherheit
// Refresh-Tokens: 7 Tage (RefreshTokenRepository::TTL_DAYS)
```

Kurzlebige Access-Tokens begrenzen den Schaden bei Diebstahl. Langlebige Refresh-Tokens ermöglichen es Benutzern, über Sitzungen hinweg angemeldet zu bleiben, ohne ihr Passwort erneut einzugeben.

## Token-Paar ausstellen

```php
private function issueTokenPair(User $user): array
{
    $now         = time();
    $accessToken = $this->issuer->issue([
        'jti'   => bin2hex(random_bytes(8)),  // eindeutige Token-ID — ermöglicht künftige Nachverfolgung von Widerrufen
        'sub'   => $user->id,
        'email' => $user->email,
        'iat'   => $now,
        'exp'   => $now + self::ACCESS_TOKEN_TTL_SECONDS,
    ]);

    $refreshToken = $this->refreshTokens->issue($user->id);

    return [
        'access_token'  => $accessToken,
        'token_type'    => 'Bearer',
        'expires_in'    => self::ACCESS_TOKEN_TTL_SECONDS,
        'refresh_token' => $refreshToken,
    ];
}
```

## Nur den Hash speichern

```php
public function issue(int $userId): string
{
    $raw       = bin2hex(random_bytes(32));  // 64 Hex-Zeichen = 256 Bit Entropie
    $hash      = hash('sha256', $raw);
    // INSERT token_hash = $hash ...

    return $raw;  // ← roh an Client zurückgeben; niemals gespeichert
}

public function findByRaw(string $raw): ?RefreshToken
{
    $hash = hash('sha256', $raw);
    // SELECT WHERE token_hash = $hash
}
```

Wird die DB kompromittiert, erhalten Angreifer nur Hashes — nutzlos ohne die rohen Tokens, die sich bei den Clients befinden.

## Token-Rotation

```php
// Bei erfolgreicher /auth/refresh:
$this->refreshTokens->revoke($stored->id);      // alt widerrufen
return $this->json->create($this->issueTokenPair($user));  // neues Paar ausstellen
```

Bei jedem Refresh wird das Token rotiert. Das alte Token wird sofort ungültig, sodass ein gestohlenes Refresh-Token nur einmal verwendet werden kann, bevor die Rotation es ungültig macht.

## Replay-Angriff-Erkennung

```php
$stored = $this->refreshTokens->findByRaw($body['refresh_token']);

if ($stored === null || !$stored->isValid()) {
    // Widerrufenes Token wird erneut verwendet → potenzieller Replay-Angriff
    if ($stored !== null && $stored->revoked) {
        $this->refreshTokens->revokeAllForUser($stored->userId);
    }
    return $this->problems->create($request, 'invalid-refresh-token', '...', 401);
}
```

Wenn ein Angreifer ein Refresh-Token stiehlt, es verwendet und der legitime Client dann versucht, das (inzwischen widerrufene) Token zu verwenden, erkennt das System dies und widerruft alle Sitzungen für den Benutzer, was eine erneute Authentifizierung erzwingt.

## Logout gibt immer 204 zurück

```php
private function logout(ServerRequestInterface $request): ResponseInterface
{
    $stored = $this->refreshTokens->findByRaw($body['refresh_token']);

    if ($stored !== null && !$stored->revoked) {
        $this->refreshTokens->revoke($stored->id);
    }

    // Immer 204 — niemals enthüllen ob das Token gültig war
    return $this->json->createEmpty(204);
}
```

Würde der Logout für ein bereits widerrufenes Token 401 zurückgeben, könnte ein Angreifer herausfinden, ob ein Token bereits widerrufen wurde.

## Prüfung der Token-Gültigkeit

```php
public function isValid(): bool
{
    if ($this->revoked) {
        return false;
    }
    return $this->expiresAt > (new \DateTimeImmutable())->format('Y-m-d\TH:i:s\Z');
}
```

Sowohl Widerruf als auch Ablauf werden geprüft. Tokens, die abgelaufen, aber nicht widerrufen sind, werden ebenfalls abgelehnt.

## Zusammenfassung der Sicherheitseigenschaften

| Eigenschaft | Implementierung |
|---|---|
| Access-Token-TTL | 5 Minuten (minimiert den Schaden bei Diebstahl) |
| Refresh-Token-TTL | 7 Tage (Sitzungskontinuität) |
| Token-Speicherung | Nur SHA-256-Hash; roher Wert niemals gespeichert |
| Token-Rotation | Altes Token bei jeder erfolgreichen Aktualisierung widerrufen |
| Replay-Erkennung | Widerrufenes Token erneut verwendet → alle Benutzersitzungen widerrufen |
| Logout | Immer 204 (niemals die Token-Gültigkeit preisgeben) |
| `jti`-Claim | Eindeutig pro Token (für die künftige Nachverfolgung von Widerrufen) |

---

## Was man NICHT tun sollte

| Anti-Pattern | Risiko |
|---|---|
| Rohes Refresh-Token in der DB speichern | Ein DB-Einbruch legt alle aktiven Sitzungen offen |
| Hartes Löschen beim Widerrufen verwenden | Replay-Angriffe können nicht erkannt werden (`revoked = 1` ist nötig, um zu wissen, dass das Token existierte) |
| Lange Access-Token-TTL (Stunden/Tage) | Gestohlenes Token bietet langfristigen Zugang; Refresh-Tokens verlieren ihren Zweck |
| 401 beim Logout mit ungültigem Token zurückgeben | Angreifer kann sondieren, ob ein Token noch gültig ist |
| Kein `jti` im Access-Token | Einzelne Tokens lassen sich nicht für künftige Sperrlisten nachverfolgen |
| Einzelnes Token (nur Access, kein Refresh) | Benutzer müssen sich alle 5 Minuten erneut authentifizieren, oder das Access-Token benötigt eine gefährlich lange TTL |
| MD5 oder SHA-1 für Token-Hash | Schwacher Hash; SHA-256 oder besser verwenden |
| Kein Ablauf bei Refresh-Tokens | Refresh-Tokens bleiben unbegrenzt gültig; ein gestohlenes Token gewährt dauerhaften Zugriff |
