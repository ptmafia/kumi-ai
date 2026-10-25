---
title: "Recipes: REST API and extending Kumi"
description: Start runs with an API key, retry and resume safely, handle runs waiting for confirmation, plug evaluations into CI, handle 402 / 409 / 429; write skills with scripts, export and import ontologies, write apps that read the ontology, produce cards with sources, and define integration actions with previews (10 recipes).
type: recipe
audience: agent
assets: [agent, skill, app, ontology, connection]
capabilities: [X02, X07, X12, X13]
philosophy: [same-kumi-everywhere, one-gate, traceable-numbers]
roles: [owner, editor]
plans: [pro, enterprise]
verified: 2026-10-25@fff2ba85
---

This page is for coding agents and developers writing integration code: the first five recipes call Kumi from your own system with an API key (start runs, stream results, retry after network drops, handle confirmations, run evaluations, handle billing and rate-limit errors), and the last five extend Kumi itself (skills, ontology definitions, apps, cards, integrations). Each recipe first gives the purpose and constraints, then a copyable call sequence and JSON, expected results, branches, how to tell it's done, what to hand to the person, and what not to do.

Why follow the recipes: REST and extensions use the same assets and the same confirmation gate as Kumi ("[The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/)"); writes through the API still stop and wait for a person ("[Everything with consequences goes through the same gate](/en/philosophy/one-gate/)"); and numbers in skills and apps must have sources too ("[Get it right, and be able to say how](/en/philosophy/traceable-numbers/)"). Code that skips these constraints is either rejected by the server or produces something the team doesn't dare use.

## General conventions

- **Address**: the REST prefix is `https://<your Kumi address>/api`, written as `$KUMI` below.
- **Authentication**: `Authorization: Bearer kumi_…`. Keys are created by the owner under **Workspace settings → API key** (Pro, Enterprise), with permissions no greater than the creator's; to call the Kumi main assistant, the key must have Kumi ticked. See "[Call Kumi with an API key](/en/dev/api-guide/)".
- **Error format**: `{ "error": "message", "code"?: "…", "details"?: {…} }`, with the message in the language of the `x-locale: zh|en|ja` request header. Full concurrency (429, 5 seconds), full queue (429 `queue_full`, 10 seconds) and the same Idempotency-Key being processed (409, 1 second) include `Retry-After`; the 60-per-minute 429 doesn't, so back off yourself.
- **Limits**: 60 requests per minute per key; `POST /agents/:id/runs` doesn't queue and returns 429 directly when slots are full; `POST /sessions/:id/runs` queues, with at most 20 queued runs per workspace. See [Limits and quotas](/en/dev/ref/limits/).
- For the full API, see the [REST reference](/en/dev/ref/rest/); for error codes, see the [error code reference](/en/dev/ref/errors/).
- **Text in examples**: human-readable text follows the request language; English is shown here.

## 21. Start a run with an API key and stream the result

**Purpose**: the data team says "Have Kumi produce the ad review every Monday at 9 and write the result into our dashboard". **Constraints**: the key's permission is Use or Can edit (read-only keys can't start runs); Kumi must be ticked in the key's "Accessible agents"; runs use the workspace's credits; when something needs changing during the run, it stops and waits for a person (recipe 23); runs started with an API key have no cards, don't ask people questions, and don't include app tools.

**Prerequisites**: the owner has created a key (Pro, Enterprise) with Kumi ticked in "Accessible agents"; the workspace has credits or a model with its own key.

**Call sequence**

1. Find Kumi's agent ID:

   ```bash
   curl -s "$KUMI/resources" -H "Authorization: Bearer $KUMI_API_KEY"
   ```

   In the returned array, find the item whose `kind` is `"agent"` and `data.system` is `"kumi"`, and take its `id`.

2. Start and stream:

   ```bash
   curl -N -X POST "$KUMI/agents/$KUMI_AGENT_ID/runs?stream=1" \
     -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -H "Idempotency-Key: weekly-review-2026-11-17" \
     -d '{"input":"Review last week'"'"'s (Monday to Sunday) Meta and Google Ads performance: conclusion first, then the 3 campaigns with the lowest ROAS (platform-reported) and likely causes.","sessionName":"Weekly review · 11/17"}'
   ```

3. Read the SSE frame by frame: each frame is `id: <sequence number>` plus `data: <JSON>`, where the JSON is `{ "id", "type", "data", "createdAt" }`. Concatenating `data.delta` of `type: "text_delta"` in order gives the answer; stop at `type: "run_finished"`:

   ```json
   { "id": 57, "type": "run_finished", "data": { "status": "completed", "error": null, "inputTokens": 18233, "outputTokens": 912, "toolCalls": 4 }, "createdAt": 1793066431877 }
   ```

**Branches**: `data` is `{ "type": "reconnect" }` → the server restarted; resume reading as in recipe 22; comment line `: ping` → heartbeat, ignore; `approval_required` → recipe 23; 403 "This API key doesn't include Kumi" → ask the owner to recreate the key with Kumi ticked; HTTP 402 / 409 / 429 → recipe 25.

**Rate limits and plans**: 429 concurrency full (when starting with `POST /agents/:id/runs`) → retry per `Retry-After` (5 seconds); 429 `queue_full` (`POST /sessions/:id/runs`) → back off per `Retry-After` (10 seconds); 429 for 60 per minute per key → no `Retry-After`, back off yourself (for example wait 60 seconds); 402 `plan_required` / `credits_exhausted` → tell the user; don't retry (recipe 25).

**Done when**: `run_finished` is received with `data.status === "completed"`.

**Hand to the person**: `data.error` when a run fails; the conversation can be viewed in full in Kumi (`GET $KUMI/runs/:id` returns `sessionId`).

**Don't**: start runs with a read-only key; put the key in front-end code or a code repository (use secret management or environment variables); only concatenate `text_delta` while ignoring the status in `run_finished`.

## 22. Don't start twice even when the network drops: Idempotency-Key and resuming

**Purpose**: when the caller times out or loses the network and retries, make sure it only runs once. **Constraints**: `Idempotency-Key` is at most 255 characters and unique within the workspace; event sequence numbers increase monotonically and are stored in the database, so any instance can resume.

**Prerequisites**: same as recipe 21.

**Call sequence**

1. Use one fixed key for each "logical run" (for example `weekly-review-2026-11-17`). When retrying, send the same request again with **the same key**.
2. When the run has already started, it returns 200:

   ```json
   { "runId": "run_8c1f…", "sessionId": "…", "reused": true }
   ```

   It won't run again; just read the result by `runId`.

3. A previous request with the same key is still starting: 409 "A request with the same Idempotency-Key is being processed. Try again later", with `Retry-After: 1`. Wait 1 second and send again.
4. Resume reading events: remember the last `id` received, and reconnect

   ```bash
   curl -N "$KUMI/runs/$RUN_ID/events" -H "Authorization: Bearer $KUMI_API_KEY" -H "Last-Event-ID: 57"
   ```

   You can also write `?after=57`. It continues pushing from event 58 until `run_finished`.

**Branches**: when starting the run fails (for example 402), the placeholder is released and you can retry with the same key; a key over 255 characters → 400, so you must shorten it or replace it with a hash before sending (the server won't truncate it for you, to avoid two different keys being treated as the same).

**Rate limits and plans**: 429 concurrency full (when starting with `POST /agents/:id/runs`) → retry per `Retry-After` (5 seconds); 429 `queue_full` (`POST /sessions/:id/runs`) → back off per `Retry-After` (10 seconds); 429 for 60 per minute per key → no `Retry-After`, back off yourself (for example wait 60 seconds); 402 `plan_required` / `credits_exhausted` → tell the user; don't retry (recipe 25).

**Done when**: each key maps to at most one `runId`; `run_finished` has been read.

**Hand to the person**: nothing.

**Don't**: generate a new key for each retry; after a disconnect, read from the start without `Last-Event-ID` and concatenate the answer twice.

## 23. A run stopped at awaiting_approval: your system decides

**Purpose**: during a run, Kumi wants to pause a campaign, and your system approves or denies by its rules. **Constraints**: only **the person who started this run** can decide (keys follow their creator's identity, so use a key created by the same person); the key must be Use or above; a single confirmation waits 30 minutes by default; changes to ad platforms are best handed to the person responsible to confirm in Kumi.

**Prerequisites**: same as recipe 21; the key and the one used to start the run were created by the same person.

**Call sequence**

1. This appears in the event stream:

   ```json
   { "id": 33, "type": "approval_required", "data": { "actionId": "act_…", "name": "Pause campaign", "tool": "…", "args": { … }, "timeoutSeconds": 1800, "requestedBy": { "id": "…", "name": "…" }, "preview": { "component": "diff", … } }, "createdAt": 1793066410000 }
   ```

   The run status (`GET $KUMI/runs/:id`) is `awaiting_approval`.

2. Decide:

   ```bash
   curl -X POST "$KUMI/actions/$ACTION_ID/decision" \
     -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -d '{"approved": false, "reason": "No pausing ads during the big sale; the owner will review it in Kumi on Monday"}'
   ```

   This is an example of denying; `reason` is passed to Kumi, which adjusts what it does next. With `approved: true` you can include `args` to change parameters, but only paths marked editable in the preview. For changes with consequences such as changing ad platforms, it's best for your system to only deny or hand over, with the person responsible confirming in Kumi; automatic approval by your system should only be used for actions inside Kumi that can be undone (for example writing a row to a data table).

3. `approval_decided` appears in the event stream, and the run continues until `run_finished`.

**Branches**: 403 "Only the person who started this run can confirm this step" → switch to a key created by the person who started it; 402 → the plan doesn't include this write, and the confirmation stays waiting (recipe 25); 400 "You can only edit the fields marked in the preview" → `args` changed a non-editable field. The auto-approval list can't be set with an API key: the Kumi main assistant's "run automatically" can only be ticked by the person themselves on a confirmation card in a conversation (calling `POST $KUMI/agents/:id/auto-approve` with a key returns 403 "This action requires signing in; API keys aren't accepted"); a dedicated agent's list is changed in the agent's settings by someone with edit access while signed in.

**Rate limits and plans**: 429 concurrency full (when starting with `POST /agents/:id/runs`) → retry per `Retry-After` (5 seconds); 429 `queue_full` (`POST /sessions/:id/runs`) → back off per `Retry-After` (10 seconds); 429 for 60 per minute per key → no `Retry-After`, back off yourself (for example wait 60 seconds); 402 `plan_required` / `credits_exhausted` → tell the user; don't retry (recipe 25).

**Done when**: `approval_decided` is received, followed by `run_finished`.

**Hand to the person**: decisions with no clear rule to follow (hand them to the person responsible to handle in Kumi).

**Don't**: automatically approve every request unconditionally; call this endpoint with an MCP token (always 403).

## 24. Plug evaluations into CI

**Purpose**: every time an agent's instructions or skills change, CI runs the eval set and fails if the pass rate is below a threshold. **Constraints**: starting evaluations requires Editor or above (key permission "Can edit"); keys limited to specific agents can only evaluate agents within scope; Starter plan and up; evaluation samples conversations and sends them to the judge model.

**Prerequisites**: the key's permission is "Can edit"; the target agent already has an eval set (created on Kumi's evaluation page, with its `setId`); Starter plan and up.

**Call sequence**

1. Start an eval set run:

   ```bash
   curl -s -X POST "$KUMI/evals/runs" -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -d '{"kind":"dataset","agentId":"'"$AGENT_ID"'","setId":"'"$EVAL_SET_ID"'"}'
   ```

   Returns 201 and this run's details (including `id` and `status`).

2. Poll (every 10–30 seconds, minding the 60-per-minute limit):

   ```bash
   curl -s "$KUMI/evals/runs/$EVAL_RUN_ID" -H "Authorization: Bearer $KUMI_API_KEY"
   ```

   `status` changes from `running` to `completed` (or `cancelled`). `summary` looks like:

   ```json
   { "passRate": 0.86, "metrics": { "…": { "name": "…", "key": "…", "avg": 0.9, "passRate": 0.9, "n": 20 } }, "errors": 0 }
   ```

   There's also `previous` (the summary of the previous run of the same eval set), for comparing whether things got worse.

3. CI decision: if `summary.passRate` is below the threshold, fail the pipeline, and write the run's link in `$KUMI` to the log.

**Branches**: 402 `plan_required` (`feature: "evals"`) → the plan doesn't include evaluation; each case that exceeds the time limit is recorded as an error, counted in `summary.timeouts`; writes needing confirmation in cases are refused (writes with previews are recorded as "preview shown"), so platforms are never actually changed.

**Rate limits and plans**: 429 concurrency full (when starting with `POST /agents/:id/runs`) → retry per `Retry-After` (5 seconds); 429 `queue_full` (`POST /sessions/:id/runs`) → back off per `Retry-After` (10 seconds); 429 for 60 per minute per key → no `Retry-After`, back off yourself (for example wait 60 seconds); 402 `plan_required` / `credits_exhausted` → tell the user; don't retry (recipe 25).

**Done when**: `status === "completed"`, and pass / fail has been decided by `summary.passRate`.

**Hand to the person**: the list of low-scoring cases (viewable on Kumi's evaluation page).

**Don't**: poll every second; treat the eval set as a test of production data (evaluation really fetches data, so mind credits).

## 25. Handle 402 / 409 / 429

**Purpose**: give users the right message and next step when a call fails. **Constraints**: handle by `code`, not just the status code; don't retry 402.

**Prerequisites**: you can already start runs as in recipe 21.

| Status · code | When | What your system does |
|---|---|---|
| 402 `credits_exhausted` | The workspace's Kumi model credits for this month are used up; rejected before starting, no run created | Say "You've used all credits for this month", and ask the owner to buy credits in "Plans & billing"; don't retry |
| 402 `plan_required` | The plan doesn't include this (`details.feature`: `apiKeys`, `evals`, `writeActions`, `model_tier` and so on), or a limit was reached (`details.limit`, `details.used`) | Suggest upgrading to `details.plan`; don't retry |
| 402 `payment_overdue` / `models_paused` | The subscription is more than 14 days overdue / risk control paused Kumi models | Ask the owner to deal with billing or contact the platform; models with your own API key keep working |
| 409 (the same Idempotency-Key is being processed) | See recipe 22 | Retry per `Retry-After` (1 second) |
| 409 "This conversation is running. Wait for it to finish or stop the current task" | One conversation can only have one run at a time | Wait for `run_finished`, or start a new conversation by not sending `sessionId` |
| 429 (no `code`) "The maximum number of concurrent runs has been reached. Try again later" or "This workspace has reached its limit of N concurrent tasks…" | Concurrency slots were full when starting with `POST /agents/:id/runs` (this endpoint doesn't queue) | Retry per `Retry-After` (5 seconds) |
| 429 `queue_full` | Only for `POST /sessions/:id/runs`: the workspace already has 20 queued runs | Exponential backoff per `Retry-After` (10 seconds) |
| 429 (no `code`) "This API key is limited to 60 requests per minute. Try again later" | This key is making requests too often | The response has no `Retry-After`, so back off yourself (for example wait 60 seconds); switch polling to the event stream |

Example:

```json
{ "error": "There are already 20 tasks queued. Please wait for some to finish before sending more.", "code": "queue_full" }
```

**Branches**: a 402 at confirmation time (the plan is checked before running on allow) → the confirmation stays waiting; click it again after upgrading.

**Done when**: every kind of error has a matching user message, 402 isn't retried, and 429 has backoff (per `Retry-After` when present, otherwise wait yourself).

**Hand to the person**: decisions to upgrade or buy credits.

**Don't**: retry 429 immediately; retry 402 as if it were a network error.

## 26. Write a skill with a script that needs its own API key

**Purpose**: "Write a skill that calls an exchange-rate API, declaring the key in metadata.env". **Constraints**: uploading needs Editor or above (a key not limited to specific agents can also upload through the API); environment variable **values can only be filled in in Kumi's interface** (that API only accepts signed-in users); scripts only run under `scripts/`, and every run needs the user's confirmation.

**Prerequisites**: the key's permission is "Can edit" and it isn't limited to specific agents; the platform has the execution service enabled (only then do scripts run).

**Call sequence**

1. Write the folder following "[Quick start: write a skill with a script in 10 minutes](/en/dev/skill-quickstart/)":

   ```text
   fx-convert/
   ├── SKILL.md        # frontmatter: name: fx-convert / description / metadata: { env: "FX_API_KEY", version: "1.0" }
   └── scripts/convert.py
   ```

   Write `metadata.env` as **one string**: `env: "FX_API_KEY"`.

2. Package and upload:

   ```bash
   zip -r fx-convert.zip fx-convert
   curl -s -X POST "$KUMI/skills" -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -d "{\"filename\":\"fx-convert.zip\",\"base64\":\"$(base64 < fx-convert.zip | tr -d '\n')\"}"
   ```

   On success it returns 201 and the skill resource (`kind: "skill"`, `name: "fx-convert"`).

3. Ask the user to click **Set value** next to `FX_API_KEY` under **Connections → Skills → Currency conversion → Environment variables**.

**Branches**: for the text and fixes of 400 errors, see "[Debugging skills and common errors](/en/dev/skill-debug/)" (name with capitals, description over 1024 characters, `env` written as a list, folder name mismatch); 409 "A skill with this name already exists" → use another name, or update the original skill in Kumi; ""fx-convert" needs the environment variables FX_API_KEY" appears under the answer → nobody has filled in the value yet.

**Rate limits and plans**: 429 concurrency full (when starting with `POST /agents/:id/runs`) → retry per `Retry-After` (5 seconds); 429 `queue_full` (`POST /sessions/:id/runs`) → back off per `Retry-After` (10 seconds); 429 for 60 per minute per key → no `Retry-After`, back off yourself (for example wait 60 seconds); 402 `plan_required` / `credits_exhausted` → tell the user; don't retry (recipe 25).

**Done when**: the upload returns 201, the environment variable is filled in, and Kumi loads this skill when the user asks a cross-currency question.

**Hand to the person**: filling in the environment variable; confirming "This skill's script will receive the environment variables FX_API_KEY" on the first run.

**Don't**: put the key in the script or `SKILL.md`; write "running scripts needs no confirmation" in the body (it has no effect).

## 27. Export, edit and import an ontology definition again

**Purpose**: "Export the shared ontology, add a cost per thousand impressions (CPM) metric, and import it as a draft". **Constraints**: export and import **accept API keys**; the key must be "Can edit", and its creator must have edit access to the ontology (importing with a Use / Read-only key gets 403 "You only have view access to this asset"); import only goes into the draft; **the shared ontology can't be published with a key** (403 "Only managers of the shared ontology can publish shared ontology changes"; the owner has to publish it in the interface while signed in); scenario ontologies can be published with a key given edit access.

**Prerequisites**: the key's permission is "Can edit", and its creator has edit access to the ontology.

**Call sequence**

1. Export the current draft (`?v=3` exports published v3):

   ```bash
   curl -s "$KUMI/ontology/core/export" -H "Authorization: Bearer $KUMI_API_KEY" > core.json
   ```

   Returns `{ "format": "kumi.ontology/1", "name": "Shared ontology", "layer": "core", "slug": "core", "v": null, "definitionHash": "…", "definition": { … } }`.

2. Get the current draft hash: `data.draftHash` in `curl -s "$KUMI/ontology/core" -H "Authorization: Bearer $KUMI_API_KEY"`.
3. Add an item to `definition.metrics` (see "[Export, edit and import ontology definitions](/en/dev/ontology-format/)" for an example), then import only the `definition` part:

   ```bash
   jq '{definition: .definition, expectedDraftHash: "'"$DRAFT_HASH"'"}' core.json | \
     curl -s -X POST "$KUMI/ontology/core/import" -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" -d @-
   ```

   Returns the ontology's details and `changes` (differences from the original draft).

4. Tell the user: the draft has been updated; please look at the differences on the ontology page and click **Publish**.

**Branches**: 409 `conflict` "Someone else changed the draft. Refresh and try again" → export again, merge and import; 400 `invalid_definition` (`details.issues`) → fix according to the list of issues; 400 "The definition is too large: up to 2 MB"; for scenario ontologies you can go on with `GET $KUMI/ontology/<slug>/publish-check`, then `POST $KUMI/ontology/<slug>/publish { "expectedDraftHash": "…" }`.

**Rate limits and plans**: 429 concurrency full (when starting with `POST /agents/:id/runs`) → retry per `Retry-After` (5 seconds); 429 `queue_full` (`POST /sessions/:id/runs`) → back off per `Retry-After` (10 seconds); 429 for 60 per minute per key → no `Retry-After`, back off yourself (for example wait 60 seconds); 402 `plan_required` / `credits_exhausted` → tell the user; don't retry (recipe 25).

**Done when**: import returns 200, with the new metric in `changes`.

**Hand to the person**: publishing the shared ontology.

**Don't**: pass the whole export wrapper as `definition` (the wrapper has no `types`, which would empty the draft); overwrite someone else's draft without `expectedDraftHash`.

## 28. Write an app that reads the ontology and has write tools

**Purpose**: "Build an app that reads ROAS, can pause campaigns, and gives agents a write tool". **Constraints**: apps are built and published by Kumi in a conversation (Editor or above, with app publishing and the execution service enabled); apps run as the user themselves; ontology actions and write tools are confirmed every time.

**Prerequisites**: Editor or above; app publishing enabled for the workspace, and the execution service enabled on the platform; the shared ontology is published.

**Call sequence**

1. Describe what you need in a Kumi conversation, and give Kumi the key points of `kumi-app.json`:

   ```json
   {
     "manifestVersion": 2,
     "name": "ROAS Watch",
     "permissions": ["user.read", "data.shared"],
     "ontology": { "use": ["core"], "actions": ["pause_campaign"] },
     "tables": [ { "name": "watchlist", "title": "Watchlist", "scope": "shared", "columns": [ { "name": "campaign_oid", "type": "text", "required": true }, { "name": "reason", "type": "long_text" } ] } ],
     "tools": [ { "name": "add_to_watchlist", "description": "Adds a campaign to the team's \"Watchlist\".", "parameters": { "type": "object", "properties": { "campaign_oid": { "type": "string" }, "reason": { "type": "string" } }, "required": ["campaign_oid", "reason"] }, "effect": "write" } ],
     "network": [],
     "backend": null
   }
   ```

   `ontology.use` generates the permission `ontology.read:core`, and `ontology.actions` generates `ontology.action:pause_campaign`.

2. In the page, fetch with `kumi.ontology.metric("platform_roas", { period: "last_7_days", groupBy: ["campaign"] })`, show `kumi.ontology.sourceLabel(result)` next to the numbers, and pause with `kumi.ontology.action("pause_campaign", { object: oid })`.
3. `tools.js` exports `add_to_watchlist(args, { kumi })`, using `kumi.tables.watchlist.insert(...)`.
4. Kumi shows a confirmation card before publishing, and publishes once the user allows it.

**Branches**: publishing rejected with "it uses permissions it hasn't requested" → `data.*` / `assets.*` used in the code must be in `permissions`; `ontology_unavailable` → the ontology isn't published; 403 when a user runs an action → that user doesn't have edit access to the ontology. See "[Write an app that reads the ontology and has write tools](/en/dev/app-quickstart/)" and "[App SDK](/en/dev/app-sdk/)".

**Rate limits and plans**: 429 concurrency full (when starting with `POST /agents/:id/runs`) → retry per `Retry-After` (5 seconds); 429 `queue_full` (`POST /sessions/:id/runs`) → back off per `Retry-After` (10 seconds); 429 for 60 per minute per key → no `Retry-After`, back off yourself (for example wait 60 seconds); 402 `plan_required` / `credits_exhausted` → tell the user; don't retry (recipe 25).

**Done when**: the app is published, and opening it shows an authorization page listing "Read the shared ontology (metrics, objects)" and "Run the ontology action "Pause campaign" (asks you to confirm every time)".

**Hand to the person**: confirming publishing; users confirming permissions the first time they open it.

**Don't**: calculate ROAS in the front end; call `ontology.action` on page load; put third-party keys in `tools.js`.

## 29. Produce a metric card with sources from a skill

**Purpose**: the skill "Singles' Day results" asks Kumi to show ROAS and spend on a KPI card, with a source for every number. **Constraints**: cards only appear in conversations with an interface (runs started with API keys or by external clients have no cards); numbers on the card must be traceable to tool results in this conversation, otherwise the whole card is downgraded to text; for derived metrics use `$calc` rather than calculating and writing the result.

**Prerequisites**: the conversation's agent has interactive cards turned on; the ontology has the metrics to show.

**Call sequence** (written in the skill body for Kumi to follow)

1. First calculate with the ontology: `compute_metric` for `platform_roas` and `spend` (period 11/1–11/11). Each tool result has a step ID, for example `s2`, `s3`.
2. Produce the card, referencing values in the results with `$ref`:

   ```json
   {
     "type": "kpi",
     "title": "Singles' Day results",
     "subtitle": "11/1–11/11 · platform-reported",
     "data": { "items": [
       { "label": "ROAS (platform-reported)", "value": { "$ref": "s3#/total/value" } },
       { "label": "Spend", "value": { "$ref": "s2#/total/value" }, "unit": "currency:CNY" },
       { "label": "Conversion value (platform-reported)", "value": { "$ref": "s3#/total/numerator" }, "unit": "currency:CNY" }
     ] },
     "sources": [ { "stepId": "s2" }, { "stepId": "s3" } ]
   }
   ```

3. "Source: ROAS (platform-reported) · live · Meta, Google Ads" appears automatically at the bottom of the card, and opening it shows "How it's calculated".

**Branches**: for derived metrics (CPA, period-over-period) use `$calc`, for example `{ "$calc": { "op": "pct_change", "args": [ { "$ref": "s4#/total/value" }, { "$ref": "s4#/previous/total/value" } ] } }`; numbers fail verification → the top of the card says "No source found for these numbers, so they're shown as text only", and Kumi receives the reason and resends with the same title; `$calc`'s `op` only supports `sum`, `avg`, `min`, `max`, `ratio`, `diff`, `pct_change`, `share`, with no multiplication; at most 8 cards per run.

**Rate limits and plans**: 429 concurrency full (when starting with `POST /agents/:id/runs`) → retry per `Retry-After` (5 seconds); 429 `queue_full` (`POST /sessions/:id/runs`) → back off per `Retry-After` (10 seconds); 429 for 60 per minute per key → no `Retry-After`, back off yourself (for example wait 60 seconds); 402 `plan_required` / `credits_exhausted` → tell the user; don't retry (recipe 25).

**Done when**: the card passes verification and has a source at the bottom.

**Hand to the person**: nothing.

**Don't**: write calculated ROAS numbers directly on the card; treat a file the user uploaded as a source without reading it first. For full components and fields, see the [card reference](/en/dev/ref/cards/).

## 30. Define an integration action and declare "what it will send"

**Purpose**: write an integration definition for an in-house CRM, with one read action and one write action with a preview (sending a follow-up email to a customer list). **Constraints**: creating and changing require Editor or above; credentials (API keys, tokens) can only be filled in in the interface; write actions are confirmed every time by default; previews can only be declared on write actions, and fields can only take JSON Pointers into the parameters, results of read actions in the same integration, or constants.

**Prerequisites**: Editor or above (to create and change); publishing only requires edit access to this integration; when credentials are shared by the whole workspace (`credentialScope: "workspace"`), the owner fills them in.

**Call sequence**

1. Define it (it's recommended to hand this to Kumi: say "Connect data: our CRM" with the API docs attached, and Kumi drafts it, runs test calls and asks you to publish; you can also create a draft with `POST $KUMI/resources` and `{ "kind": "integration", "name": "Acme CRM", "data": <the definition below> }`):

   ```json
   {
     "slug": "acme-crm",
     "description": "The team's in-house customer management system",
     "baseUrl": "https://crm.example.com/api",
     "auth": { "type": "bearer" },
     "credentialScope": "workspace",
     "actions": [
       {
         "name": "get_list",
         "title": "View customer list",
         "method": "GET",
         "path": "/lists/{list_id}",
         "input": { "type": "object", "properties": { "list_id": { "type": "string" } }, "required": ["list_id"] },
         "effect": "read"
       },
       {
         "name": "send_followup",
         "title": "Send a follow-up email to a customer list",
         "method": "POST",
         "path": "/lists/{list_id}/emails",
         "input": {
           "type": "object",
           "properties": {
             "list_id": { "type": "string" },
             "subject": { "type": "string" },
             "html": { "type": "string" },
             "send_at": { "type": "string", "format": "date-time" }
           },
           "required": ["list_id", "subject", "html"]
         },
         "effect": "write",
         "preview": {
           "component": "email",
           "fields": { "fromName": "Kumi Demo", "fromAddress": "news@example.com", "subject": "/subject", "html": "/html", "recipients": "lookup:list#/member_count" },
           "lookups": [ { "id": "list", "action": "get_list", "input": { "list_id": "/list_id" } } ],
           "impact": [ { "label": "Recipients", "value": "lookup:list#/member_count", "format": "count" }, { "label": "Send time", "value": "/send_at", "format": "datetime" } ],
           "editable": ["/subject", "/html", "/send_at"]
         }
       }
     ]
   }
   ```

2. Open it under **Connections → Integrations** to fill in credentials (credentials can only be filled in in the interface while signed in, not with an API key; workspace-shared credentials are filled in by the owner). Then test-call `get_list`:

   ```bash
   curl -X POST "$KUMI/integrations/$INTEGRATION_ID/test" \
     -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
     -d '{ "action": "get_list", "input": { "list_id": "L1" } }'
   ```

   Returns this call's result. Test-calling a write action (here `send_followup`) requires Editor or above, plus `"confirm": true` in the request body; otherwise it returns 400 "This action needs confirmation: retry with confirm: true". Test-calling a write action really changes the external system, so use test data. API keys limited to specific agents can't test-call, returning 403 "An API key limited to specific agents can't test-call integrations".

   Before publishing, you can call `GET $KUMI/integrations/:id/publish-check` to see remaining issues (`problems`) and warnings (`warnings`), then publish when there are none (`POST $KUMI/integrations/:id/publish`, which requires edit access to this integration).
3. From then on, when Kumi, agents or apps call `send_followup`, the confirmation card shows what the email looks like, the number of recipients and the send time, and the user can change the subject, body and send time before running.

**Branches**: validation fails on save (for example a preview field written as `"subject"` instead of `"/subject"`, `lookups` calling a write action, or an `editable` path not in the parameters) → 400 stating which; actions using `PUT`, `PATCH` or `DELETE` must be marked `effect: "write"`; secrets can't go in the definition (values that look like secrets in fixed headers are rejected; use `secretHeaders` instead); it can't be published without credentials or actions.

**Rate limits and plans**: 429 concurrency full (when starting with `POST /agents/:id/runs`) → retry per `Retry-After` (5 seconds); 429 `queue_full` (`POST /sessions/:id/runs`) → back off per `Retry-After` (10 seconds); 429 for 60 per minute per key → no `Retry-After`, back off yourself (for example wait 60 seconds); 402 `plan_required` / `credits_exhausted` → tell the user; don't retry (recipe 25).

**Done when**: the integration's status is published, and the read action test call succeeds.

**Hand to the person**: filling in credentials, publishing; confirming each send.

**Don't**: put the token in `headers`; mark a write action as `read` to avoid confirmation; set `approval` to `false` to let mass emails skip confirmation. For all fields, see the [integration definition reference](/en/dev/ref/integration/).

## Related articles

- [Call Kumi with an API key](/en/dev/api-guide/)
- [REST reference](/en/dev/ref/rest/) · [Error code reference](/en/dev/ref/errors/) · [Limits and quotas](/en/dev/ref/limits/)
- [Skill package format reference](/en/dev/ref/skill-format/) · [App manifest reference](/en/dev/ref/app-manifest/) · [Ontology definition format reference](/en/dev/ref/ontology-schema/)

Related ideas: [The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/) · [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)
