---
title: "Quality and evaluation: eval sets, automatic evaluation, pass rate"
description: Score real answers from Kumi and dedicated agents, and see the pass rate for the last 30 days. Add questions answered wrongly to an eval set, and after changing an agent, run it again to confirm the problem is fixed and nothing else got worse.
type: how-to
audience: human
assets: [agent]
capabilities: [A03]
philosophy: [traceable-numbers, assets-as-context]
roles: [owner, editor]
plans: [starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

By the end of this article, you'll be able to answer a question managers often ask: "Have Kumi and our Ad analyst been answering accurately lately?" The quality overview shows the pass rate for the last 30 days, the average score for each metric, the share of card numbers that have a source, and the most recent records that didn't pass. Last week, did an "Ad analyst" answer state a ROAS in the text that didn't match the metric card? Add that one to an eval set, fix its instructions, run the eval set again, and once you see it pass, you can confidently let automated rules keep asking it to analyze.

Marketing decisions move real money, so an agent that "seems fine" isn't good enough. Evaluation turns "is it answering correctly" into numbers you can look at: a judge model scores real runs, and checks that need no judge model verify whether card numbers have a source and whether they're the numbers the ontology calculated with its definitions (see [Get it right, and be able to say how](/en/philosophy/traceable-numbers/)). The eval set is itself an asset: the pitfalls your team has hit pile up one by one, every change to an agent is regression-tested against it, and agents only get more stable as you change them (see [Assets are context](/en/philosophy/assets-as-context/)).

:::note[Before you start]
- **Who can do this**: Owners and Editors (quality is under "Workspace settings → Kumi assistant", which Members and Viewers can't see). Changing an agent's automatic evaluation settings requires being able to edit that agent; choosing the judge model and the time limit per case is owner-only.
- **What you need**: at least one model connection. Without one, the page says "Quality checks aren't available yet: there's no model connection".
- **Plan limits**: Free doesn't include evals ("The Free plan doesn't include evals. Upgrade to run evals"); available on Starter and above. Every score calls the judge model and incurs model costs; eval set runs also have the agent answer again, incurring the agent's costs.
- **Privacy**: evaluation samples members' real conversations (personal memories aren't sent) and hands them to the judge model the owner chose to read and score.
:::

## Tell Kumi in one sentence: change the agent based on evaluation results

Starting evaluations and viewing scores is done by clicking in the quality page (next section), but once you've seen the results, you can just tell Kumi how to change the agent:

> Change Ad analyst: numbers mentioned in the text must match the metric cards. Don't calculate them separately.

> Ad analyst has failed "Task completion" several times lately: when users ask "Which campaigns should be stopped?", it should list the campaign names and reasons, not just give an overall conclusion. Change its instructions.

> Change Creative reviewer: keep answers under 300 words, give the conclusion first, then three suggestions for improvement.

Kumi shows a confirmation card "Change agent "Ad analyst"", which you can expand to see the new instructions. After confirming, go to the eval set page and click **Start evaluation** to see whether this version fixed the problem and whether other cases got worse.

## The fastest way: one click in the quality overview

1. Open **Workspace settings → Kumi assistant** and switch to the **Quality** tab. You can also click **View quality details** on the **Quality** tab of an agent's edit page.
2. In **Evaluating**, choose Kumi or an agent.
3. Click **Evaluate recent records**. Choose the **Time range** (last 24 hours / 7 days / 30 days) and "Max records (newest first)", then click **Start evaluation**.
4. The evaluation run is under the **Eval runs** tab, and its status changes from "Running" to "Completed". Go back to **Quality overview** to see the results.

This scores real run records directly (user input, answer, tools called and what they returned) without re-running the agent, using the "Answer relevancy" and "Task completion" metrics by default.

<!-- shot: agent-quality | The quality overview under "Kumi assistant → Quality": pass rate for 30 days, average score by metric, eval set regressions, auto eval, daily pass rate, recent failures -->

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Scores real runs automatically by sampling rate | Turn on auto eval and set the sample rate and metrics |
| Checks that need no judge model: card number verification, metric consistency, whether writes were confirmed | — |
| Lists low-scoring records under "Recent failures" | Look at the reasons, then **Open conversation** or **Add to eval set** |
| Re-answers and scores each case in an eval set, and can compare with the previous run | After changing the agent, start an eval set evaluation |

## Turn on automatic evaluation

1. Open the **Quality** tab on the agent's edit page (for Kumi, it's in **Evaluation settings** under "Kumi assistant → Quality → Quality overview").
2. Turn on **Auto eval**. The description says: after each run ends, the judge model scores it according to the sample rate, and every score incurs costs; only runs started by members in conversations are evaluated, not those started by apps and public links.
3. Fill in the **Sample rate** (for example 20% ≈ 1 in every 5 runs).
4. Tick metrics; each metric's **Pass threshold** can be adjusted (0–1, default 0.5). You can also **Add custom metric** (a name + criteria, for example "Uses polite language and never promises a specific compensation amount"), or **Add preset: States assumptions**.
5. Click **Save auto eval settings**. This section is saved separately and isn't saved by "Save" in the header.

## Build an eval set and regression-test

**Start from an answer that was wrong** (the most common way):

1. Under that answer in the conversation, click **⋯ → Add to eval set** (shown only to Editors and above), or click **Add to eval set** under "Recent failures".
2. Choose an eval set, or **New eval set…** and give it a name.
3. Fill in the **Expected output**: write down the correct answer. If this answer didn't pass, don't use it as the standard; if left empty, only metrics that don't need an expected output are used.
4. Click **Add**. This input becomes a regression case.

**Manage on the eval set page**: the **Eval set** tab under "Quality" → open an eval set, where you can **Add case**, **Import**, **Export**, **Share** and **Delete**. Each case is an input, plus optional expected output, expected tools, reference material and expected UI. New eval sets are viewable by workspace members by default.

**Run an eval set**: click **Start evaluation** on the eval set page, or choose **Evaluate with an eval set…** from the dropdown next to **Evaluate recent records** in the quality overview. The agent re-answers each case, then it's scored; metrics are picked automatically from the eval set's content (correctness is checked when expected outputs exist, and UI choice when expected UI is set). Each case has a time limit (30 minutes by default; the owner can change it to 1–120 minutes in "Judge model and time limit"). When time runs out it's recorded as "Timed out", without affecting other cases.

## What each metric means

| Metric | What it looks at | Needs |
|---|---|---|
| Answer relevancy | Whether the answer is on topic and doesn't miss the question | — |
| Task completion | Taking the tools called into account, whether what the user wanted done got done | — |
| Correctness | Compared with the expected output: do the key facts match? | Expected output |
| Faithfulness | Whether the answer is grounded in the reference material or tool results | Reference material or tool results |
| No hallucination | The answer doesn't contradict the reference material | Reference material |
| Tool correctness | Whether the expected tools were called | Expected tools |
| UI choice | Whether the cards, questions and previews shown match the expected UI (no judge model) | Expected UI |
| Card numbers sourced | The share of card numbers that pass verification (no judge model) | — |
| Metric consistency | Whether numbers labeled with a metric name are the numbers the ontology calculated with its definitions (no judge model) | A bound ontology |
| Expected values / Expected action / Asked first / Sources cited / No fabrication / Build entry / Writes need approval / Reply language | Threshold checks in eval sets (no judge model) | The matching expectation written in the case |
| Custom metric | Scores against your criteria | A name and criteria |

## Reading the quality overview

| Section | Meaning |
|---|---|
| Pass rate (30 days) | How many real runs were evaluated and the share that passed; each record only counts its most recent score |
| Average score by metric | The average score for each metric |
| Eval set regressions | Results from eval set runs, counted separately and not mixed into the real-run pass rate |
| Auto eval | "On · 20% sampled" or "Off" |
| Daily pass rate | Bars by day; hover to see that day's count |
| Recent failures | Each can be **Open conversation** or **Add to eval set**; conversations you can't see only show the score |
| Share of card numbers with a source / Share of metric numbers consistent with the ontology | Verification results that need no judge model |

## Choose the judge model

In **Evaluation settings** in the quality overview, the owner clicks **Settings** next to "Judge model: …" to open "Judge model and time limit": choose the **Model connection for judging** (ideally a stronger, more stable model than the agent being evaluated), an optional **Model name**, and **Time limit per case (minutes)**. If none has been chosen yet, the first model connection is used by default. Costs are charged to this model connection.

## Common situations and limits

- **Free**: starting an evaluation brings up an upgrade dialog.
- **The judge model costs money**: the higher the sample rate, the higher the cost; start with 10%–20% and watch.
- **Runs started by apps and public links aren't evaluated**: only those started by members in conversations.
- **A new agent hasn't been saved yet**: the Quality tab says "Save the agent first to set up automatic evals."
- **Permissions**: with management permission for this agent, all its runs are evaluated (conversations you can't see only show the score); otherwise only conversations you can see are evaluated.

## If something goes wrong

- **The page says "Quality checks aren't available yet: there's no model connection"**: the owner clicks **Add a model connection** and adds one under "Workspace settings → Model connections". See [Model connections](/en/team/model-connections/).
- **Clicking "Start evaluation" brings up an upgrade dialog**: Free doesn't include evals. See [Out of credits or hit a plan limit](/en/troubleshoot/plans-limits/).
- **The message says "Couldn't start the evaluation: …"**: deal with the reason after the colon. The eval set must have cases and the chosen agent must still exist before an evaluation can start.
- **A case in an eval set run shows "Timed out"**: that case's agent run exceeded the time limit per case (30 minutes by default). Other cases aren't affected; the owner can lengthen it in "Judge model and time limit".
- **An evaluation run's status is "Failed" or "Cancelled"**: find it on the **Eval runs** tab by filtering by agent, type and status, and start it again. If the judge model's connection isn't available, fix the connection first.
- **"Recent failures" only shows the score**: you can't see the conversation that record belongs to. Ask the person who started the conversation, or someone with management permission for this agent, to look at it.

## Related articles

- [Have Kumi create an agent, and edit its scope, capabilities and run settings](/en/agents/create-agent/)
- ["How it's calculated" and "Choices I made for you"](/en/ask/how-calculated/)
- [Numbers are wrong, incomplete, or two people got different results](/en/troubleshoot/answers/)
- [Call Kumi with an API key](/en/dev/api-guide/)

## Related ideas

- [Get it right, and be able to say how](/en/philosophy/traceable-numbers/)
- [Assets are context: the more you use it, the better it knows you](/en/philosophy/assets-as-context/)
