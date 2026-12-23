---
title: "FT Registry"
category: getting-started
tags: [field-trial, registry, reference]
difficulty: beginner
---

# FT Registry

A registry mapping FT number → project name → howto file.
Use it to look back and answer "What was FT268 again?"

> **Auto-generation hint**: Extracted from the `FT reference` headers in `docs/howto/`.
> When you add a new FT, append the corresponding row to this file.

---

## Registry

| FT | Project | Howto file | Type |
|----|------------|----------------|--------|
| FT24 | habitlog | [habit-tracker.md](habit-tracker.md) | ATK |
| FT43 | shiftlog | [shift-management.md](shift-management.md) | VULN |
| FT51 | statslog | [event-analytics.md](event-analytics.md) | Standard |
| FT59 | watchlog | [media-watchlist.md](media-watchlist.md) | Standard |
| FT67 | pricelog | [price-history.md](price-history.md) | ATK |
| FT68 | approvallog | [approval-workflow.md](approval-workflow.md) | Standard |
| FT72 | deadletterlog | [dead-letter-queue.md](dead-letter-queue.md) | Standard |
| FT85 | bulkupdatelog | [bulk-status-update.md](bulk-status-update.md) | VULN |
| FT186 | sessionlog | [session-management.md](session-management.md) | Standard |
| FT188 | verifylog | [numeric-verification-code.md](numeric-verification-code.md) | ATK |
| FT189 | consentlog | [privacy-consent-management.md](privacy-consent-management.md) | VULN |
| FT190 | announcelog | [system-announcement-management.md](system-announcement-management.md) | Standard |
| FT233 | cqrslog | [cqrs-pattern.md](cqrs-pattern.md) | Standard |
| FT234 | creditslog | [credit-ledger.md](credit-ledger.md) | Standard |
| FT235 | reminderlog | [scheduled-reminders.md](scheduled-reminders.md) | Standard |
| FT236 | quotalog | [quota-management.md](quota-management.md) | ATK |
| FT237 | statemachinelog | [state-machine-audit-log.md](state-machine-audit-log.md) | VULN |
| FT238 | contactlog | [contact-management.md](contact-management.md) | Standard |
| FT239 | doclog | [document-versioning.md](document-versioning.md) | Standard |
| FT240 | noteslog | [note-management-ownership.md](note-management-ownership.md) | ATK |
| FT242 | cursorlog | [cursor-pagination.md](cursor-pagination.md) | Standard |
| FT243 | statslog | [event-analytics-api.md](event-analytics-api.md) | VULN |
| FT244 | budgetlog | [budget-tracking.md](budget-tracking.md) | ATK |
| FT245 | agglog | [aggregate-reporting.md](aggregate-reporting.md) | Standard |
| FT246 | timelog | [time-tracking.md](time-tracking.md) | Standard |
| FT247 | stepflowlog | [step-workflow-approval.md](step-workflow-approval.md) | Standard |
| FT248 | flowlog | [content-approval-workflow.md](content-approval-workflow.md) | ATK |
| FT249 | contentvlog | [article-versioning-api.md](article-versioning-api.md) | VULN |
| FT250 | tagfilterlog | [multi-value-tag-filter.md](multi-value-tag-filter.md) | Standard |
| FT251 | ratelimitlog | [fixed-window-rate-limiter.md](fixed-window-rate-limiter.md) | Standard |
| FT252 | pinverifylog | [pin-verification-lockout.md](pin-verification-lockout.md) | ATK |
| FT253 | txlog | [transaction-scope-pattern.md](transaction-scope-pattern.md) | Standard |
| FT254 | ftslog | [sqlite-fts5-search.md](sqlite-fts5-search.md) | Standard |
| FT255 | queuelog | [job-queue-with-retry.md](job-queue-with-retry.md) | VULN |
| FT256 | masslog | [mass-assignment-defence.md](mass-assignment-defence.md) | ATK |
| FT257 | softdeletelog | [soft-delete-trash-purge.md](soft-delete-trash-purge.md) | Standard |
| FT258 | bulklog | [bulk-operations-partial-success.md](bulk-operations-partial-success.md) | Standard |
| FT259 | scorelog | [leaderboard-ranking-api.md](leaderboard-ranking-api.md) | Standard |
| FT260 | hmaclog | [webhook-signature-verification.md](webhook-signature-verification.md) | ATK |
| FT261 | jwtlog | [jwt-authentication.md](jwt-authentication.md) | VULN |
| FT262 | moneylog | [multi-currency-money-ledger.md](multi-currency-money-ledger.md) | Standard |
| FT263 | reactionlog | [emoji-reactions-toggle.md](emoji-reactions-toggle.md) | Standard |
| FT264 | injectionlog | [sql-injection-defence.md](sql-injection-defence.md) | ATK |
| FT265 | linklog | [url-bookmark-api.md](url-bookmark-api.md) | Standard |
| FT266 | apikeylog | [api-key-management.md](api-key-management.md) | Standard |
| FT267 | encryptlog | [encrypted-field-storage.md](encrypted-field-storage.md) | VULN |
| FT268 | auditlog | [audit-trail.md](audit-trail.md) | ATK |
| FT269 | cartlog | [shopping-cart-api.md](shopping-cart-api.md) | Standard |
| FT270 | featureflaglog | [feature-flags.md](feature-flags.md) | Standard |
| FT271 | notificationlog | [notification-inbox.md](notification-inbox.md) | Standard |
| FT272 | tokenlog | [token-lifecycle-api.md](token-lifecycle-api.md) | ATK |
| FT273 | authlog | [bearer-token-middleware.md](bearer-token-middleware.md) | VULN |
| FT274 | orderlog | [order-management.md](order-management.md) | Standard |
| FT275 | profilelog | [user-profile-api.md](user-profile-api.md) | Standard |
| FT276 | csrflog | [idempotency.md](idempotency.md) | ATK |
| FT277 | feedlog | [activity-feed.md](activity-feed.md) | Standard |
| FT278 | messagelog | [direct-messaging-system.md](direct-messaging-system.md) | Standard |
| FT279 | rbaclog | [rbac-jwt-auth.md](rbac-jwt-auth.md) | VULN |
| FT280 | lockoutlog | [account-lockout.md](account-lockout.md) | ATK |
| FT281 | refreshlog | [refresh-token-pattern.md](refresh-token-pattern.md) | Standard |
| FT282 | grantlog | [delegated-access-grants.md](delegated-access-grants.md) | Standard |
| FT283 | invitelog | [invitation-system.md](invitation-system.md) | Standard |
| FT284 | throttlelog | [rate-limiting.md](rate-limiting.md) | ATK |
| FT285 | resetlog | [password-reset-flow.md](password-reset-flow.md) | VULN |
| FT286 | schedulelog | [timezone-aware-scheduling.md](timezone-aware-scheduling.md) | Standard |
| FT287 | waitlistlog | [waitlist-system.md](waitlist-system.md) | Standard |
| FT288 | distlocklog | [distributed-lock.md](distributed-lock.md) | ATK |
| FT289 | reportlog | [content-reporting.md](content-reporting.md) | Standard |
| FT290 | otplog | [otp-authentication.md](otp-authentication.md) | ATK |
| FT291 | grouplog | [group-member-management.md](group-member-management.md) | VULN |
| FT292 | deduplog | [idempotency-key.md](idempotency-key.md) | ATK |
| FT293 | ablog | [ab-testing.md](ab-testing.md) | Standard |
| FT294 | batchlog | [batch-api-partial-success.md](batch-api-partial-success.md) | Standard |
| FT295 | bookmarklog | [bookmark-api.md](bookmark-api.md) | Standard |
| FT296 | geoloclog | [geolocation-api.md](geolocation-api.md) | ATK |
| FT297 | masklog | [pii-masking.md](pii-masking.md) | VULN |
| FT298 | circuitlog | [circuit-breaker.md](circuit-breaker.md) | Standard |
| FT299 | collectionlog | [collection-api.md](collection-api.md) | Standard |
| FT300 | pointlog | [point-ledger-api.md](point-ledger-api.md) | ATK |
| FT301 | contentlog | [content-negotiation-api.md](content-negotiation-api.md) | Standard |
| FT302 | couponlog | [coupon-discount-api.md](coupon-discount-api.md) | Standard |
| FT303 | filelog | [file-sharing-api.md](file-sharing-api.md) | VULN |
| FT304 | salelog | [flash-sale-api.md](flash-sale-api.md) | ATK |
| FT305 | draftlog | [draft-publish-workflow.md](draft-publish-workflow.md) | Standard |
| FT306 | emojilog | [emoji-reactions-api.md](emoji-reactions-api.md) | Standard |
| FT307 | etaglog | [etag-conditional-requests.md](etag-conditional-requests.md) | Standard |
| FT308 | webhookdeliverylog | [webhook-delivery-system.md](webhook-delivery-system.md) | ATK |
| FT309 | magiclog | [magic-link-authentication.md](magic-link-authentication.md) | VULN |
| FT310 | eventsourcelog | [event-sourcing-ledger.md](event-sourcing-ledger.md) | Standard |
| FT311 | expenselog | [expense-tracking-api.md](expense-tracking-api.md) | Standard |

---

## Maintenance

When you add a new FT, append the following row (keep FT number order):

```
| FTxxx | <name>log | [<topic>.md](<topic>.md) | Standard/ATK/VULN |
```

### Type Criteria

| Type | Criterion |
|--------|------|
| **ATK** | Includes a cracker attack test (ATK-01 through ATK-12) |
| **VULN** | Includes a vulnerability assessment (VULN-A through VULN-L / V-01 through V-10) |
| **Standard** | Any implementation howto other than the above |

### Auto-Generation Command (Extracts the Source Data)

```bash
# Extract registry source material from the FT reference headers
grep -rn "FT reference.*NENE2-FT/" docs/howto/ \
  | grep -oP '[^/]+\.md:\d+:.*FT\d+.*NENE2-FT/[a-z]+log' \
  | sort
```
