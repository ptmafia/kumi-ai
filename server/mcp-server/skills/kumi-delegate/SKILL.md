---
name: kumi-delegate
description: When to hand a whole task to the Kumi assistant with ask_kumi (multi-step analysis, reports with charts, cross-platform comparisons, building the ontology, connecting data) instead of calling Kumi's data tools yourself, and how to wait for long tasks.
---

# Handing work to Kumi

Kumi has its own assistant that knows the workspace (ontology, context, files, connected platforms, team memory). Use `ask_kumi` when the job is bigger than one number:

| Do it yourself with the data tools | Hand it to `ask_kumi` |
|---|---|
| One metric, one ranking, one lookup | Multi-step analysis ("review last week's campaigns and tell me what to change") |
| Quoting a record | A report with charts and cards saved in Kumi |
| | Comparing several platforms or periods with explanations |
| | Building or changing the ontology, connecting a new data source, importing files |

## How it works

- `ask_kumi` takes `input` (the task in the user's words, with all the details you know) and optionally `sessionId` to continue an earlier conversation.
- It waits up to `waitSeconds` (default 180). Long tasks return `status: "running"` with a `runId`: call `kumi_run_status` with that `runId` to keep waiting. Progress is reported while it works.
- When finished you get `answer` (Markdown), card summaries and a link to the conversation in Kumi.
- If Kumi needs the user—`needs_confirmation` (it wants to change something) or `needs_answer` (it has a question)—the user handles it in a card, a form or the Kumi link. You cannot answer or approve for them. Call `kumi_run_status` afterwards to continue.
- `kumi_cancel_run` stops a run.

The Kumi run uses the user's credits like any conversation in Kumi, and it always asks before changing anything.
