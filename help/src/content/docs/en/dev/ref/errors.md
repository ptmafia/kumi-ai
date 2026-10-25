---
title: Error codes and limits
description: The limits on Kumi's API, MCP server and skills, what an error response looks like, what each error code means and what to do about it.
type: reference
audience: both
capabilities: [X08]
verified: 2026-10-24
---

Kumi uses limits to keep every workspace stable and its costs predictable. Errors return a sentence you can show to people and a stable `code`: programs decide by `code`, interfaces show the sentence.

## Limits

| What | Limit | When you exceed it |
|---|---|---|
| API key requests | 60 per minute per key | HTTP 429 |
| Concurrent and queued runs | Each workspace has a cap on concurrent runs; extra runs wait in a queue and aren't dropped | When the queue is full too: `queue_full` (429, with `Retry-After`) |
| MCP request body | 1 MB | HTTP 413 |
| MCP write submissions | Capped per connection per hour | Tool error `mcp_rate_limited` (not HTTP 429) |
| One MCP `ask_kumi` wait | 180 seconds by default, 200 at most | Returns `running`; keep waiting with `kumi_run_status` |
| OAuth access / refresh tokens | 1 hour / 30 days (rotated on every refresh); one authorization lasts at most 180 days | The client refreshes or reauthorizes automatically |
| OAuth dynamic registration | 20 per IP per hour | HTTP 429 |
| Conversation attachments | 20 MB each, up to 8 per message | Flagged before upload |
| Skill uploads | ZIP up to 4 MB; up to 80 files, 1 MB each; `SKILL.md` up to 120 KB | HTTP 400 naming what's too large |
| Skill environment variables | Up to 20 per skill, 32,000 characters per value | HTTP 400 |
| Invite links | Valid for 7 days, single use | Shows as expired when opened; regenerate it |
| Usage CSV export | Up to 100,000 rows | The last row asks you to narrow the date range |

Plan-based limits (number of apps, scenario ontologies, automated rules, monthly credits, editor seats) are listed in [Plans, credits and usage](/en/account/plans-billing/).

## Error format

```json
{ "error": "There are already 20 tasks queued. Please wait for some to finish before sending more.", "code": "queue_full", "details": {} }
```

- `error`: one sentence for people. Its language follows the `x-locale: zh|en|ja` header, then `Accept-Language`, and falls back to Simplified Chinese.
- `code`: a stable error code for programs. Not every error has one.
- `details`: extra information for programs, such as failed fields, plan limits or the next step.

HTTP status codes: 401 not signed in or invalid token; 403 no permission; 404 doesn't exist or isn't visible to you (cross-workspace requests also return 404); 409 state conflict (concurrent runs, a resource still in use, a connection that isn't ready); 413 over a size or count limit; 429 too many requests or the queue is full (with `Retry-After`).

## Error codes

| code | What happened | What to do |
|---|---|---|
| `plan_required` (402) | You hit a plan limit or the plan doesn't include this feature — for example a third app, writing back to ad platforms on Free, or a model tier outside the plan. `details` includes `feature`, `limit`, `used` and a suggested `plan` | Ask the owner to upgrade. Only new items are blocked; existing ones keep working. Confirmation cards keep waiting — choose Allow again after upgrading |
| `seat_required` (402) | Inviting or promoting an editor would exceed the editor seats you've bought | The owner confirms adding a seat, then retry. Workspaces that pay offline should contact sales |
| `credits_exhausted` (402) | Credits for Kumi models ran out, so this run didn't start | The owner buys credits or waits for the next period. Models with your own API key aren't affected |
| `payment_overdue` (402) | The subscription is more than 14 days overdue; Kumi models and the execution service are paused | The owner settles payment under **Workspace settings → Plans & billing** |
| `models_paused` (402) | Kumi models were paused by risk controls (unusual usage in a short time) | Contact Kumi support to resume |
| `queue_full` (429) | Too many tasks are queued in the workspace | Wait for `Retry-After`, then send again |
| `rate_limited` | An outside platform rate-limited the request (it returned HTTP 429) | Try again later; Kumi backs off and retries automatically when fetching data |
| `integration_not_connected` (409) | The connection hasn't been authorized, or its authorization expired | Reauthorize or re-enter credentials under **Connections** |
| `write_action_missing` | The write action doesn't exist on the connection yet (it's read-only) | Choose **Turn on write access** in the conversation, or tell Kumi "turn on write access for this connection" |
| `write_scope_missing` | The connection's token doesn't have write permission (for example a Meta token with only `ads_read`) | Generate a token with write permission on the platform and replace it on the connection page |
| `platform_rejected` (400) | The outside platform rejected the change | Read the platform's reason in the message, adjust and submit again |
| `setting_missing` (409) | A setting is missing, such as which ad account or site to use | Fill in that setting, following `details.next` |
| `quota_exceeded` (413) | The ontology hit its limit on objects or relationships | Clean up unused data, or upgrade the plan |
| `owner_consent_required` (403) | Importing data with personal information needs the owner's consent | Ask the owner to consent during the import |
| `high_risk_kumi_only` (403) | An outside client tried to confirm a high-risk action directly | Open the Kumi confirmation link and confirm in Kumi |
| `mcp_token_rejected` (403) | An MCP token was used against Kumi's regular API | MCP tokens only work with `/mcp`; use an API key for the API |
| `mcp_disabled` (403) | The workspace turned off external AI clients | Ask the owner to turn it on under **Connected apps** |
| `insufficient_scope` (MCP 403) | That permission wasn't granted at authorization | The client reauthorizes with the needed permission; tick it on Kumi's authorization page |
| `oauth_request_expired` (410) | The authorization page expired, was already used, or was opened in a different browser | Start connecting again from the client |
| `not_runner` (403) | You tried to run someone else's automated rule right away | Only the person it runs as, or the owner, can check now; if the owner does, it switches to run as the owner |
| `publish_blocked` (400) | The pre-publish check failed; the message lists what's missing | Fill in the listed items, then publish |

MCP tool results also have two business statuses: `needs_choice` (a metric has several definitions and none was given — ask the user, then pass the choice in `basis`) and `invalid_basis` (`basis` was wrong — the response lists valid values).

## Handling 429s and temporary errors

1. Read `Retry-After` (seconds) and wait that long before retrying.
2. Without `Retry-After`, use exponential backoff with jitter: 1 s, 2 s, 4 s… up to 5 retries.
3. Send an `Idempotency-Key` when starting runs; retrying with the same key never starts a second run.
4. **Don't retry writes automatically**: Kumi itself never retries platform writes. When a result is unknown, check first, then decide.

## Related articles

- [Add Kumi to your AI assistant (OAuth)](/en/dev/mcp-connect/)
- [Quickstart: write a skill with a script in 10 minutes](/en/dev/skill-quickstart/)
- [Plans, credits and usage](/en/account/plans-billing/)
