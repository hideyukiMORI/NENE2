# Quality Tools Policy

NENE2 keeps quality checks explicit, fast, and easy to run in Docker.

## Position

Quality tools are part of the framework design. They should make changes safer without forcing application users into one frontend or deployment stack.

The standard direction is:

- Backend framework development uses PHP, Composer, PHPUnit, PHPStan, and PHP-CS-Fixer.
- Frontend starter development uses React, TypeScript, Vite, npm, ESLint, and Prettier.
- OpenAPI validation should be added as the API contract grows.
- Commands should be predictable and documented before they become required in CI.
- Framework users may replace the frontend stack, but NENE2's own starter and examples should use the documented baseline.

This document defines the policy and describes the adopted tools. Further tool installation and configuration should be added in focused follow-up Issues.

## Backend PHP Baseline

Adopted tools:

- PHPUnit for automated tests.
- PHPStan for static analysis.
- PHP-CS-Fixer for PSR-12-oriented formatting and style checks.
- OpenAPI validation for public API contracts.

Planned tools:

- Rector for modernization only when a focused migration need exists.

PHP-CS-Fixer is the preferred first formatter because it gives a simple check/fix workflow and fits the project's "easy to repair" development style.

Composer scripts (excerpt):

```json
{
  "scripts": {
    "test": "phpunit --testsuite NENE2,Database",
    "test:database": "phpunit --testsuite Database",
    "analyse": "phpstan analyse --memory-limit 512M",
    "cs": "php-cs-fixer fix --dry-run --diff --config=.php-cs-fixer.php",
    "cs:fix": "php-cs-fixer fix --config=.php-cs-fixer.php",
    "check": [
      "@test",
      "@analyse",
      "@cs",
      "@openapi",
      "@mcp",
      "@conformance",
      "@version:check"
    ]
  }
}
```

Do not add a tool to `composer check` until its config is committed and local Docker execution is verified.

## Frontend TypeScript Baseline

NENE2's own frontend starter direction is React + TypeScript.

The framework should not force React on applications built with NENE2. Users may choose Vue, Nuxt, Next, plain TypeScript, or another frontend stack. However, framework-maintained examples, starter files, and internal validation should use one default stack to avoid fragmented maintenance.

Adopted frontend baseline:

- React for the first official starter.
- TypeScript for frontend source.
- Vite for local development and production builds.
- npm as the official package manager.
- Active Node.js LTS as the version baseline.
- ESLint with TypeScript support for linting.
- Prettier for formatting.
- `tsc --noEmit` for type checking unless the starter adopts a tool that provides an equivalent check.
- `package-lock.json` committed for reproducible installs.

Recommended future frontend scripts:

```json
{
  "scripts": {
    "type-check": "tsc --noEmit",
    "lint": "eslint .",
    "format": "prettier --check .",
    "format:fix": "prettier --write .",
    "check": "npm run type-check && npm run lint && npm run format"
  }
}
```

See `docs/development/frontend-integration.md` for npm, Node.js, lockfile, build output, and dependency update policy.

## OpenAPI Validation

OpenAPI validation should become part of the standard check path after shared schemas and stable endpoints exist.

The first validation should verify:

- the OpenAPI document parses successfully
- shared schemas are valid
- documented examples are structurally valid

Runtime response validation belongs to later contract test work.

## Version Consistency

`composer version:check` (`tools/validate-version.php`, part of `composer check`) treats `FrameworkInfo::VERSION` as the single source of truth and fails the build when another artifact disagrees with it:

- `docs/openapi/openapi.yaml` — `info.version`
- `CHANGELOG.md` — the most recent released version heading
- `README.md` — a version claimed as the current one

The README check looks only at `X.Y.Z` literals on a line that also says "current" or "latest", so historical references ("forked from `v0.1.1`", "available since v1.6.0") are left alone. The check exists because that one line is edited by hand and had already drifted twice before the check was added; a release-checklist step would have been a second thing to remember.

This script is NENE2-internal tooling and is not distributed to consumer projects (see ADR 0009 §5), unlike `tools/conformance.php` and `tools/validate-mcp-tools.php`.

## Translation Freshness

`composer i18n:check` (`tools/i18n-freshness.php`) compares each English document under `docs/howto/`, `docs/tutorial/`, `docs/reference/`, and `docs/explanation/` against its five translations (`ja`, `de`, `fr`, `zh`, `pt-br`).

`composer howto:index` already turns the build red when a translation is *missing*, because the regenerated locale index loses a row. This check covers the other failure mode: a translation that still exists, so every index is complete, while the English original has moved on underneath it.

Each pair is recorded in `translations.baseline.json` (in the repository root, with the same shape and placement as `conformance.baseline.json`) as two hashes of the English body — the frontmatter is deliberately excluded because `composer howto:frontmatter` covers it, so the two checks never overlap:

| Hash | Covers | A change means |
|---|---|---|
| `content` | the whole normalized body | anything was edited |
| `structure` | headings, fenced code blocks, table rows, link targets | the translation now states something false |

| Finding | Severity |
|---|---|
| `missing` — no translation | error |
| `stale-structure` — `structure` differs | error |
| `orphan` — translation with no English original | error |
| `unmanaged` — pair absent from the baseline | error |
| `stale-prose` — only `content` differs | warning |

Prose-only edits are a warning on purpose: letting a single English typo fix block every unrelated PR until five translations catch up would cost more than it is worth.

After updating a translation, run `composer i18n:baseline` to re-record it. That rewrite is an explicit, reviewable diff — it cannot quietly erase a finding.

A plain rewrite covers every pair, which is wrong while a burn-down is in progress: it would also mark documents that your PR never touched as up to date. Narrow it to what you actually updated:

```bash
php tools/i18n-freshness.php --write-baseline \
  --only=howto/add-health-check.md --only=reference/environment-variables.md
```

Comparing commit dates instead of hashes does not work here. When measured on this repository, that approach flagged 248 of 273 `ja` pairs, and 245 of those came from two bulk commits that added frontmatter to every guide without touching any prose.

> **Current state: 37 of 1,355 pairs are `stale-structure`** across 9 documents (started at 52 across 12). These are known and are being updated batch by batch; see issue #1628. `composer i18n:check` is therefore **not yet part of `composer check`** — it will be wired into the standard check path only once that backlog is clear, so the gate starts from a green baseline rather than a permanently red one.

`docs/development/` and `docs/integrations/` are English-only by policy (see `language-policy.md`) and are not in scope; walking every English file blindly would report 43 phantom omissions per locale. Scope, locales, and exclusions live in the baseline file as data so that changing them is a reviewable diff.

## Command Shape

The intended split is:

```bash
composer check
npm run check --prefix frontend
```

Docker remains the standard backend runtime. Frontend commands may run on the host or in a future Node container, but the chosen approach must be documented before CI depends on it.

CI should start with backend `composer check` and expand only after each tool has a committed configuration and local verification commands. See `docs/development/release-ci.md`.

Safe local AI and MCP command usage is documented in `docs/integrations/local-ai-commands.md`.

## PHPStan Memory Limit in Consumer Projects

PHPStan's parallel analysis can exhaust PHP's default `memory_limit` (typically `128M`)
in Docker environments. If `composer check` (or `composer analyse`) fails with:

```
Out of memory (Reached memory limit of 128 MB)
Increase your memory limit in php.ini or run PHPStan with --memory-limit CLI option.
```

pass `--memory-limit 512M` directly in the `analyse` script of your `composer.json`:

```json
{
    "scripts": {
        "analyse": "phpstan analyse --memory-limit 512M"
    }
}
```

The `512M` figure is sufficient for most NENE2 consumer projects with up to about 200 source files.
Larger projects may need `1G`. Avoid setting an unlimited value (`-1`) in shared environments.

## PHP-CS-Fixer Risky Fixers in Consumer Projects

Some PHP-CS-Fixer rules are classified as **risky** because they change code behaviour in
edge cases (e.g. `declare_strict_types` adds a strict-types declaration, which affects how PHP
coerces arguments). They are disabled by default and must be explicitly enabled.

If your `.php-cs-fixer.php` uses any risky rule and you run the fixer without `--allow-risky=yes`,
PHP-CS-Fixer exits with an error:

```
The rules contain risky fixers ("declare_strict_types"), but they are not allowed to run.
Perhaps you forget to use --allow-risky=yes option?
```

### Fix: enable in the config file

Add `->setRiskyAllowed(true)` to your `.php-cs-fixer.php`:

```php
return (new PhpCsFixer\Config())
    ->setRiskyAllowed(true)   // ← required when any risky rule is enabled
    ->setRules([
        '@PSR12'             => true,
        'declare_strict_types' => true,  // risky — needs setRiskyAllowed(true)
        // …
    ])
    ->setFinder($finder);
```

### Fix: add the flag to composer scripts

```json
{
    "scripts": {
        "cs":     "php-cs-fixer fix --dry-run --diff --allow-risky=yes",
        "cs:fix": "php-cs-fixer fix --allow-risky=yes"
    }
}
```

Either change is enough: `setRiskyAllowed(true)` tells the config object that risky rules are
intentional; `--allow-risky=yes` allows them on the command line and overrides the config value.
Omitting both causes the error above.

## Non-Goals

- Forcing React on framework consumers.
- Adding every quality tool before there is code for it to check.
- Introducing Rector as a general-purpose automatic refactoring step.
- Making frontend checks required before `frontend/` exists.
