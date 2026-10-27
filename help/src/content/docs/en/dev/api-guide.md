---
title: "Call Kumi with an API key: runs, event streams, confirmations, idempotency"
description: Have your own systems ask Kumi or a particular agent to do work while nobody is watching - create a key, start runs, read results as a stream, handle runs stopped at "waiting for you to confirm", retry safely after network drops, and handle 402 / 409 / 429.
type: how-to
audience: both
assets: [agent, conversation]
capabilities: [A03, T09, X07]
philosophy: [same-kumi-everywhere, one-gate, your-permissions]
roles: [owner, editor, member]
plans: [pro, enterprise]
verified: 2026-10-25@t-trust
---

By the end of this article, your system can ask Kumi to do work with an API key. For example, every Monday at 9, the data team's scheduled job calls `POST /api/agents/<Kumi's ID>/runs` once with "Review last week's Meta and Google Ads performance: conclusion first, then the 3 campaigns with the lowest ROAS", streaming the text into an internal dashboard as it runs. If the run needs to pause a campaign, it stops at "waiting for you to confirm", and your system forwards it to the person responsible for approval. Compared with sending a message in Kumi, the result and the definitions are the same; only the sender is your system.

Why an API key rather than MCP: MCP is for external AI clients where "someone is in the conversation"; API keys are for processes nobody is watching: scheduled jobs, CI, buttons in internal systems. They use the same assets (ontology definitions, skills, agent instructions) and the same confirmation gate: a key's permissions never exceed its creator's, writes still need confirmation, and every call is audited. This is what "[The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/)" looks like on the system integration side.

:::note[Before you start]
- **Who can create keys**: the workspace owner. Once created, your system keeps it.
- **Plans**: Pro and Enterprise. Creating a key on other plans returns 402 `plan_required` (`feature: "apiKeys"`).
- **What you need**: the ID of the agent to call. To call the Kumi main assistant, **Kumi must be ticked** in the key's "Accessible agents": when nothing is ticked, every other agent is accessible but Kumi isn't (returns 403 "This API key doesn't include Kumi").
- **Limits**: 60 requests per minute per key; `POST /agents/:id/runs` doesn't queue, `POST /sessions/:id/runs` does, and a workspace can have at most 20 queued runs (deployers can adjust this; see [Limits and quotas](/en/dev/ref/limits/)).
:::

## The fastest way: have Kumi write the calling code for you first

Once the key is created, you can just say in Kumi:

> Give me some Python that calls Kumi's /agents/:id/runs with an API key, prints the answer as a stream, and continues reading with Last-Event-ID after a disconnect.

> Our CI needs to run the "Ad analysis agent" eval set every night. Write the GitHub Actions steps for me, failing if the pass rate is below 0.8.

> When a run stops at awaiting_approval, how do I have Kumi prepare that step again my way through the API? Give me curl.

Kumi writes ready-to-adapt code based on this page and the [REST reference](/en/dev/ref/rest/). Don't paste the key itself into the conversation; read it from an environment variable in the code.

## What Kumi does and what your system does

| Step | Kumi does | Your system does |
|---|---|---|
| Authentication | Checks the key, takes the lesser of the creator's current role and the key's permission, rate-limits | Sends the key in the `Authorization` header and keeps it safe |
| Starting runs | Creates a conversation (or continues an existing one), runs, charges credits; `POST /agents/:id/runs` doesn't queue and returns 429 when slots are full | Sends the request with `Idempotency-Key`; on 429, retries per `Retry-After` |
| Results | Pushes as an event stream: started, text deltas, tool calls, waiting for confirmation, finished | Reads the stream or polls `/runs/:id` |
| Writes | Stops at `awaiting_approval` and waits for a person to decide | Forwards to the person responsible, or calls the decision API with the same person's key |
| Errors | Returns `{ error, code?, details? }`; full concurrency, full queues and idempotency conflicts include `Retry-After` | Handles by status code and `code`; doesn't retry blindly |

## Connect step by step

1. **Create a key.** The owner opens the account menu → **Workspace settings → API key**, clicks **Create API key**, fills in the fields below and clicks **Create**.

   <!-- shot: api-keys | The "Create API key" dialog: Purpose, permission (Can edit / Use / Read-only), Accessible agents (Kumi ticked), expiry (90 days (recommended)) -->

2. **Copy the key.** The key is shown only once at creation (like `kumi_…`); click **Copy** and store it in your secret manager. If you lose it, revoke it and create another.

3. **Find the agent's ID.** Call `GET /api/resources` with the key and find items whose `kind` is `agent` in the response: the Kumi main assistant's item has `data.system` set to `"kumi"`, and the others are dedicated agents your team created.

   ```bash
   curl -s "https://kumi.example.com/api/resources" -H "Authorization: Bearer $KUMI_API_KEY"
   ```

4. **Start a run and read the result as a stream.**

   ```bash
   curl -N -X POST "https://kumi.example.com/api/agents/$AGENT_ID/runs?stream=1" \
     -H "Authorization: Bearer $KUMI_API_KEY" \
     -H "Content-Type: application/json" \
     -H "Idempotency-Key: weekly-review-2026-11-17" \
     -d '{"input":"Review last week'"'"'s (Monday to Sunday) Meta and Google Ads performance: conclusion first, then the 3 campaigns with the lowest ROAS (platform-reported) and likely causes.","sessionName":"Weekly review · 11/17"}'
   ```

   Request body: `input` (required, up to 20,000 characters), `sessionId` (continue an existing conversation, which must belong to this agent), `sessionName` (name for a new conversation; defaults to "External call"), `images`, `files` (`{ name, mimeType, data }`, where `data` is base64, at most 8).

5. **Read events.** With `?stream=1`, the response is an SSE event stream, one frame per event:

   ```text
   id: 41
   data: {"id":41,"type":"text_delta","data":{"delta":"Last week, the lowest ROAS (platform-reported) was"},"createdAt":1793066400123}

   id: 57
   data: {"id":57,"type":"run_finished","data":{"status":"completed","error":null,"inputTokens":18233,"outputTokens":912,"toolCalls":4},"createdAt":1793066431877}
   ```

   Common event types: `run_started`, `text_delta` (text increments of the answer), `tool_started` / `tool_finished`, `approval_required` / `approval_decided`, `run_notice` (notices for people, for example entering a wrap-up turn when credits run out), `run_finished`. When there's no data for a long time, you receive a comment line `: ping` to keep the connection alive. Without `stream=1`, it returns 201 `{ "runId": "run_…", "sessionId": "…" }`, after which you can subscribe to `GET /api/runs/:id/events` or poll `GET /api/runs/:id`.

6. **Continue reading after a disconnect.** Remember the `id` of the last event received, and when reconnecting to `GET /api/runs/:id/events`, send the `Last-Event-ID: 57` header (or `?after=57`) to continue from the next event, with nothing missed or repeated.

## What each option means

| Option | Meaning | Default | What changes if you change it | Can it be undone |
|---|---|---|---|---|
| **Purpose** | Note who uses it, for example "CI pipeline", so it's easy to revoke later | — | Just a name | — |
| **Permission: Can edit** | Can start runs and also change configuration such as agents; can call the decision API and run evaluations | "Use" by default in the interface; Can edit when not passed through the API | A key's permissions never exceed the creator's role; when the creator is downgraded, the key is downgraded too | Revoke and recreate |
| **Permission: Use** | Can start runs, can't change configuration | Default in the interface | — | Same as above |
| **Permission: Read-only** | Read only; **can't start runs** | — | Starting runs is rejected | Same as above |
| **Accessible agents** | Which agents this key can use, up to 50 | Nothing ticked = all agents (including ones created later), **but not Kumi** | Once limited, only those agents' conversations, runs, confirmations and evaluations can be seen and operated on, and other resources can't be created | Revoke and recreate |
| **Expires in** | 30 days / 90 days (recommended) / 1 year / Never expires | 90 days | The key stops working automatically when it expires | Revoking takes effect immediately |
| **Idempotency-Key header** | The same value only starts one run per workspace; repeated requests return the same `runId` and `reused: true` | No deduplication without it | Up to 255 characters; longer returns 400 | — |

## When a run stops at "waiting for you to confirm"

When an agent wants to do something with consequences (pause ads, adjust budgets, send email, write to a table), the run stops at `awaiting_approval`, and an `approval_required` appears in the event stream, with `actionId`, `name` (display name), `tool`, `args`, and `preview` (what it would look like when sent) when a preview is declared. A single confirmation waits 30 minutes by default, and waiting time doesn't count toward the run time limit. You have two options:

- **Have your system decide**: call the decision API with the key of the person who started this run (keys follow their creator's identity):

  ```bash
  curl -X POST "https://kumi.example.com/api/actions/$ACTION_ID/decision" \
    -H "Authorization: Bearer $KUMI_API_KEY" -H "Content-Type: application/json" \
    -d '{"approved": false, "reason": "Not pausing during the big sale; revisit on Monday"}'
  ```

  With `approved: true` you can include `args` to change parameters before running, but only fields marked as editable in the preview. To have Kumi prepare it again from one sentence (the same as **No, change it to…** on a confirmation card), send `"approved": false, "revise": true` with a `reason` that says what to change (required; an empty one returns 400 "Say what should change"): this step doesn't run, Kumi prepares it again following `reason`, and you get a new confirmation. `revise` only works together with `approved: false`. Only the person who started this run can decide; using someone else's key returns 403 "Only the person who started this run can confirm this step". Confirmations that an external AI client brought in through Kumi's MCP service (changes it submitted, and confirmations inside `ask_kumi` runs) can't be decided with a key; both approving and rejecting return 403. High-risk ones (changing an ad platform, bulk changes, automations that change your ads, rules that run actions automatically) return "This is a high-risk action and can only be confirmed in Kumi" (`code: high_risk_kumi_only`), and only the person themselves, signed in to Kumi, can confirm them. The rest return "This action requires signing in; API keys aren't accepted" (`code: interactive_only`) and are confirmed by the person in Kumi or on that client's confirmation card or form.

- **Have a person confirm in Kumi**: the run's conversation can be found in Kumi's sidebar, with the confirmation card in it. The auto-approval list can't be set with an API key: the Kumi main assistant's "run automatically" can only be ticked by the person themselves on a confirmation card in a Kumi conversation, and calling `POST /api/agents/:id/auto-approve` with a key returns 403 "This action requires signing in; API keys aren't accepted". A dedicated agent's auto-approval list is changed in the agent's settings by someone with edit access while signed in; doing so isn't recommended for actions that change external platforms.

Runs started with an API key have no interface: no interactive cards, no questions to people, no app tools.

## What you'll see when it's done

- `data.status` of `run_finished` is `completed`; `GET /api/runs/:id` returns the run status, credits used and tool operation records (redacted).
- A new conversation appears in Kumi (created when no `sessionId` is sent, of the external call type), and people on the team with permission can open it to see the full process, the cards' sources and "How it's calculated".
- The audit log records the key's creation and revocation, and the writes and confirmations during runs.

## Common situations and limits

- **402 `credits_exhausted`**: the workspace's credits for this month are used up, so no run is created. Tell the user to ask the owner to buy credits in "Plans & billing", or wait for next month; model connections with your own API key aren't affected. Runs already going write a summary before ending.
- **402 `plan_required`**: `details.feature` says which entitlement is missing, for example the plan doesn't include this tier when using Kumi models (`model_tier`). Don't retry; suggest upgrading.
- **409 the same Idempotency-Key is being processed**: a previous request with the same key is still starting; the response includes `Retry-After: 1`, and sending again after 1 second gets the same `runId`. If startup fails, the placeholder is released and you can retry with the same key.
- **409 the conversation is running**: one conversation can only have one run at a time. Wait for `run_finished`, or start a new conversation by not sending `sessionId`.
- **429 concurrency full (no `code`)**: `POST /agents/:id/runs` doesn't queue; when the instance's or workspace's concurrent run slots are full, it returns 429 directly ("The maximum number of concurrent runs has been reached. Try again later" or "This workspace has reached its limit of N concurrent tasks. Wait for a current task to finish and try again"), with `Retry-After: 5`. Retry accordingly.
- **429 `queue_full`**: only appears for `POST /sessions/:id/runs` (this endpoint queues when slots are full): the workspace already has 20 queued runs, and the response includes `Retry-After: 10`. Back off per `Retry-After`; don't resend immediately.
- **429 60 per minute**: "This API key is limited to 60 requests per minute. Try again later". The response doesn't include `Retry-After`; back off yourself (for example wait 60 seconds). When polling `/runs/:id`, lengthen the interval, or switch to the event stream.
- **401 "API key is invalid, expired or revoked"**: the key is wrong, expired or revoked; when the creator is removed from the workspace, the key stops working too.
- **No CORS or webhook callbacks yet**: calling the API directly from a browser isn't possible; get results through the event stream or polling. Don't treat tenant identifiers coming from the front end as authorization.

For the full list of error codes, see the [error code reference](/en/dev/ref/errors/); for every endpoint's parameters, see the [REST reference](/en/dev/ref/rest/).

## If something goes wrong

- 402, 429, quota-related: see "[Plans and limits](/en/troubleshoot/plans-limits/)".
- Runs stalled, confirmations expired: see "[Confirmations and runs](/en/troubleshoot/confirm-runs/)".
- 403, can't see an agent or conversation: see "[Permissions and access](/en/troubleshoot/access/)".

## Related articles

- [Recipes: REST API and extending Kumi](/en/dev/recipes/build/)
- [REST reference](/en/dev/ref/rest/) · [Limits and quotas](/en/dev/ref/limits/)
- [Use the same assets outside Kumi](/en/dev/overview/)
- [What agents are](/en/agents/what-are-agents/)

Related ideas: [The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/) · [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)
