---
title: "App SDK: users, data tables, assets, ontology, integrations, agents"
description: The kumi object in an app can read the ontology, read and write data tables, read assets, and call integrations and agents as the user themselves. Which permissions each module needs, how to call it, and what to do on errors.
type: how-to
audience: both
assets: [file, app, ontology]
capabilities: [L04, P08, X11]
philosophy: [same-kumi-everywhere, traceable-numbers, your-permissions]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

The app SDK is the `kumi` object in an app's pages and tool code: a zero-dependency module, `kumi-sdk.js`, that lets the app call Kumi's capabilities as **the user themselves**. For example, a "Big-sale restocking" app uses `kumi.ontology.query("product_variant", { segment: "featured_low_stock" })` to list featured SKUs that are running low, `kumi.tables.restock.insert(...)` to write restock requests into a team-shared table, and `kumi.agents.chat("assistant", "Write a restocking note for these 5 SKUs")` to have an agent draft a note. Every step can only get what this user already has permission to see.

Why go through the SDK rather than letting the app call platform APIs itself: apps can't get any keys or touch Kumi's sign-in state. When an app reads the ontology, it uses the same set of functions as Kumi, so numbers and sources match Kumi's cards word for word ("[Get it right, and be able to say how](/en/philosophy/traceable-numbers/)"); writes bring up the same confirmation card; and permissions are always the intersection of "what the app requested" and "what the user has" ("[One Kumi, acting with your permissions](/en/philosophy/your-permissions/)"). Data tables an app produces and assets it saves all go into the Library, and become context for Kumi and the team.

:::note[Before you start]
- **Who this is for**: Editors who have Kumi build apps and want to understand or hand-edit the app code, and coding agents that write app code.
- **Where the SDK comes from**: the app template comes with `src/kumi-sdk.js` and the types `kumi-sdk.d.ts`. Don't change them or swap in an older version (when protocol versions differ, `ready()` reports "Kumi's app protocol is …, this app's SDK is …; please update kumi-sdk.js").
- **Only available in Kumi**: `kumi` only exists when the app is embedded by Kumi; otherwise it's `undefined`. When embedded in another website, it shows "Not connected to Kumi".
- **Limits**: at most 120 calls per minute per user per app (pages and tools combined).
:::

## The fastest way: tell Kumi

You don't need to memorize the API; just say it in the app's "Keep improving" or in a conversation:

> Add a button to the restocking app: write the ticked SKUs into the shared table "Restock requests". No confirmation needed before writing, but record who submitted it.

> Add a KPI at the top of the dashboard: spend and ROAS for the last 7 days, using the ontology's definitions, with the source shown below the numbers.

> Add a "Have Kumi write a note" button that hands the selected campaigns to an agent and streams its answer.

Kumi changes the code, adds the needed permissions to `kumi-app.json`, builds, and shows a publish confirmation card. Below is how each module is used, to help you understand what it wrote.

## What Kumi does and what the app does

| Step | Kumi (the host) does | The app code does |
|---|---|---|
| Identity | Runs every call as the person who opened the app | Doesn't store or pass any credentials |
| Permissions | Checks: app available → installed → permission granted → rate limit → run → audit | Requests the permissions it uses in `kumi-app.json` |
| Writes | Shows a confirmation card and only runs once allowed, possibly returning changed parameters | Only calls after the user clicks a button, and handles "deny" |
| Numbers | Calculates with the ontology's definitions and gives the source text | Shows the numbers and `sourceLabel` as is |

## Handshake first

```ts
import { kumi, KumiError } from "./kumi-sdk.js";
const info = await kumi!.ready();          // { protocol, appRef, version }
const me = await kumi!.user.get();          // { user: { id, name }, workspace: { id, name }, role }
```

`user.get` needs the `user.read` permission. Failed calls always throw `KumiError { status, message, code?, details? }`.

## Modules at a glance

| Module | Methods | Permission needed | Notes |
|---|---|---|---|
| User | `user.get()` | `user.read` | Name, workspace, role |
| Key-value data | `data.user.get / set / list / delete`, `data.shared.…` | `data.user` / `data.shared` | Preferences, drafts, interface state; each value ≤ 256 KB; writing shared data needs Member or above (Viewers can only write their own) |
| Data tables | `tables.<table>.insert / insertMany / get / update / delete / query / count / aggregate`, `tables.list()` | Personal tables `data.user`, shared tables `data.shared` | Tables are declared in `tables` in `kumi-app.json`; writing shared tables needs Member or above |
| Assets | `assets.search / read / query / file / list` | `assets.read` | Read-only; searches and reads pages, files, tables and conversations with the user's permissions |
| Assets | `assets.save` | `assets.write` | Saves results as a new page or file asset |
| Ontology | `ontology.describe / query / metric / resolve`, `ontology.sourceLabel(result)` | `ontology.read:<ontology identifier>` (generated from `ontology.use`) | The same definitions as Kumi |
| Ontology actions | `ontology.action(name, { object?, toIds?, params? })` | `ontology.action:<action>` (generated from `ontology.actions`) | Shows a confirmation card every time |
| Integrations | `integrations.call(integration, action, input?)` | `integrations.call:<integration ID>` | Uses the user's own credentials; write actions show a confirmation card |
| Agents | `agents.chat(slot, input, { sessionId?, onText?, onDelta?, onEvent?, signal? })` | `agents.chat:<slot>` | Streaming; incurs model costs |

## Ontology: always let Kumi calculate numbers

```ts
const r = await kumi!.ontology.metric("platform_roas", {
  period: "last_30_days", groupBy: ["marketing_initiative", "date"], grain: "week", mine: true,
});
label.textContent = kumi!.ontology.sourceLabel(r);   // "ROAS (platform-reported) · live · Meta, Google Ads"
```

- `metric(name, q)`: `period` is required (`today`, `yesterday`, `last_7_days`, `last_14_days`, `last_30_days`, `last_90_days`, `this_week`, `last_week`, `this_month`, `last_month` or `{ from, to }`); `groupBy` can only use dimensions the metric "can be broken down by"; `compare: "previous_period"` adds `previous` and `change` to each row; `mine: true` only counts objects the user owns; `segment` only counts one segment.
- `query(type, q)`: `where`, `sort` (prefix `-` for descending), `limit` 1–200, `cursor`, `period`, `segment`, `mine`, `include`, `select`. Live types fetch at most 1,000 at a time without paging; when `truncated: true`, say the data is incomplete.
- `resolve(text, { type?, limit? })`: resolves the user's wording into object candidates.
- `describe()`: only call it when fetching reports `ontology_unavailable`, to get `reason` for an empty state; names are settled when building the app, so don't read the definition every time it opens.
- `action(...)`: see the next section.
- Read-only ontology capabilities wait 90 seconds by default, ending with `KumiError` (504, `code: "timeout"`) when time's up; you can change the default with `createKumi({ invokeTimeoutMs })`, or pass `timeoutMs` per call.

## Writes: ontology actions and integration write actions

```ts
try {
  const r = await kumi!.ontology.action("pause_campaign", { object: row._oid });
  if ("submitted" in r) toast(r.message);         // Review required: submitted, not run this time
  else if (!r.ok) warn(r.message);                 // Result unknown: check on the platform, don't click again
} catch (e) {
  if (e instanceof KumiError && e.code === "rejected") return;   // The user clicked Deny; not an error
  showError((e as Error).message);
}
```

- Every call first brings up Kumi's confirmation card (the same one as when an agent runs an action), and the Promise only returns once the user allows it; the user may have changed parameters on the card, so go by the returned result.
- Only call it after the user clicks a button, never on page load, in timers or in loops.
- Write actions in `integrations.call` are also confirmed first (unless the integration's author set the action not to need confirmation); read actions run directly and return `{ ok, status, data, truncated }`, truncated when the response exceeds 256 KB.
- Writes in tool code (`tools.js`) aren't confirmed separately: the tool call itself has already been confirmed.

## Data tables

```ts
const t = kumi!.tables.restock;
await t.insert({ sku: "SG-42", qty: 120, note: "Restock to 300 pairs before Singles' Day" });
const { rows, nextCursor } = await t.query({ where: { qty: { gte: 100 } }, sort: "-_createdAt", limit: 50 });
const { groups } = await t.aggregate({ groupBy: "sku", metrics: [{ op: "sum", column: "qty" }] });
```

- Column types: text, long_text, number, currency, percentage, date, datetime, boolean, single_select, multi_select, link, email, user, json.
- Query conditions `eq / ne / gt / gte / lt / lte / contains / in / empty`, all combined with "and"; at most 200 rows per page.
- Write error `code`s: `invalid_row` (`details.column`), `unknown_column`, `unique_violation` (409, `details.columns`), `row_not_found`, `conflict` (`expectedUpdatedAt` mismatch), `not_row_creator`, `row_limit` / `quota_exceeded` and so on. Rely on unique constraints for deduplication; don't "check, then insert".
- Capacity depends on the plan: total data per app (Free 5 MB, Starter 20 MB, Pro 100 MB), rows per table (10,000 / 50,000 / 200,000), each row ≤ 64 KB.

## Agents

```ts
const ctrl = new AbortController();
const res = await kumi!.agents.chat("assistant", "Write a restocking note for these 5 SKUs", {
  onText: (answer) => (box.textContent = answer),   // The full current answer; display this
  signal: ctrl.signal,
});
// res = { sessionId, runId, status, text, error?, errorDetail? }
```

- Slots are declared in `agents` in `kumi-app.json`, and users choose an agent for each slot when installing (Kumi is listed first; when nothing is bound or the bound agent was deleted, Kumi answers).
- `onText` gives the full current answer (interim text may be withdrawn), `onDelta` only gives the appended increments.
- Operations that need confirmation during a run are handled by the user in the confirmation bar above the app. Tool code can't call `agents.chat`.

## Extra capabilities when the app is in a conversation

When an app tool declares `ui`, that step in the conversation shows the app's own interface, and the page gets these extras: `host` (`view`: `inline` conversation card / `side` right-hand panel / `page` app page, plus `theme` and `locale`), `toolInput()`, `onToolResult(cb)`, `onToolCancelled(cb)`, `callTool(name, args)` (this app's tools; write tools are confirmed by the user), `sendMessage(text)` (in conversations only), `updateModelContext(…)`, `requestDisplayMode("inline" | "side")`, `openLink(url)` (Kumi confirms first), `onTeardown(cb)` (waits at most 0.5 seconds before being collapsed, for saving drafts into `kumi.data.user`). For the standard page header, use `pageHeader({ title, description?, actions? })`.

## Common errors and handling

| `code` / status | When | What to do |
|---|---|---|
| `permission_denied` (403) | The app didn't request or the user didn't grant this permission; `details` carries `{ scope, label, declared }` | A notice bar appears at the top of the app: grant it, add the permission, or ask the author to fix it |
| `ontology_forbidden` (403) | The user can't see the declared ontology | Show the message across the whole page |
| `ontology_unavailable` (409) | The ontology isn't published, was deleted or changed its identifier | Call `describe()` to get the reason for an empty state |
| `unknown_type` / `unknown_metric` / `bad_query` / `bad_filter` (400) | A name is wrong or a condition is invalid; no owner when using `mine` | A code problem: use the names in the ontology |
| `metric_unavailable` (400) | The metric can't be calculated yet | Show the reason on this card; other sections work as usual |
| `integration_missing` / `integration_not_connected` (409) | The source isn't connected, or the user hasn't connected their own account | Prompt them to connect under "Connections → Integrations" |
| `action_check` (400) | The action can't run this time (violates a validation rule, for example) | Show the message |
| `rejected` | The user denied on the confirmation card | Nothing to do |
| `timeout` (504) | A read-only ontology capability timed out | Narrow the scope or retry |
| 429 | More than 120 per minute per user per app | Combine requests: one `metric` with `groupBy`, rather than looping over objects |

Handle errors per section: if one metric can't be calculated, don't let the whole page go blank.

## Common situations and limits

- **Different people see different numbers**: the app runs as the user, so the data scope and the platform accounts used for live queries are the user's own (for example, this user hasn't connected Google Ads).
- **Personal information**: emails, phone numbers and the like are already masked in results; the app can't get the original values or filter by parts of them.
- **Data in the preview**: the preview before publishing uses the identity of whoever opened it, and its data tables are kept separate from the live app; in the Library they're named "app name (preview) · table name".
- **Keys**: don't write them into code or `tools.js`; to call an external service that needs authentication, connect it as an integration first, then use `integrations.call`.

For the full types and manifest fields, see the [app manifest reference](/en/dev/ref/app-manifest/).

## If something goes wrong

- Permission messages, publishing failures, fetch errors: see "[Problems with apps and skills](/en/troubleshoot/apps-skills/)".

## Related articles

- [Write an app that reads the ontology and has write tools](/en/dev/app-quickstart/)
- [What apps are](/en/apps/what-are-apps/)
- [Using and installing apps](/en/apps/use-install/)
- [Recipes: REST API and extending Kumi](/en/dev/recipes/build/)

Related ideas: [The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/) · [Get it right, and be able to say how](/en/philosophy/traceable-numbers/)
