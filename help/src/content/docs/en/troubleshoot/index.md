---
title: "Find by symptom"
description: "Find the right troubleshooting page from the sentence or behavior you see in the interface: wrong numbers, connections and authorization, confirmations and runs, automations and rules, apps and skills, plans and credits, permissions and sign-in."
type: troubleshooting
audience: both
assets: [conversation, connection, automation, app, model]
roles: [owner, editor, member, viewer]
philosophy: [answer-first, one-gate, your-permissions]
verified: 2026-10-25@fff2ba85
---

This page is the main entry point for troubleshooting: first find the sentence or behavior you see in the tables below, then open the matching troubleshooting page. For example, on Monday morning you ask "What was Silver-Gray Runner's ROAS last week?", and an extra line appears above the answer: "The authorization for "Meta Ads" has expired, so it wasn't used this time." Find that sentence in the table below, open "Can't connect, authorization expired, or no data", follow the three steps to reauthorize, click **Answer again**, and within minutes you have the complete numbers back. On every troubleshooting page, each symptom's heading is the exact text from the interface, followed by why it happens, what to do, and where to look if it still doesn't work, with a final line giving the error code or status value for agents.

Why find things by symptom? When something goes wrong, Kumi doesn't quietly give you a wrong number; it says clearly in the answer, on cards and in "Today" on Home which step didn't work and what's missing (see [Answer first, build second](/en/philosophy/answer-first/)). Every operation with consequences goes through the confirmation gate, and when one is blocked, the reason is stated too (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)). So the sentence you see is itself the best clue.

Do these 3 things first; many problems are solved on the spot:

1. **Read the second half of the sentence**: Kumi's messages usually follow "what happened: next step", and the next step is often the answer.
2. **Check your role and which workspace you're in**: your role is shown under the workspace name in the account menu. Many "can't see, can't change" situations are permissions working as designed.
3. **Click "How it's calculated" under the answer, or the run details**: see which data was used this time and which step couldn't be fetched.

## Find by behavior

| What you see | Go here |
|---|---|
| Numbers don't match the platform's console; a card says "Incomplete"; two people asking the same question get different numbers | [Numbers are wrong, incomplete, or two people got different results](/en/troubleshoot/answers/) |
| ""X" needs to be re-authorized", "Authorization for "X" has expired", "Couldn't reach X, so it wasn't used this time" | [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/) |
| "Connect "X" to continue", "X data isn't connected yet", ""X" is read-only for now, so changes can't be made yet" | [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/) |
| An AI client can't connect to Kumi, "This connection request has expired" | [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/) |
| A confirmation card expired without running, a run is stuck, the result is unknown, you have to queue | [Expired confirmation cards, stalled runs, unknown results, queues](/en/troubleshoot/confirm-runs/) |
| An automation didn't run yesterday, a rule matched but didn't alert, an automation or rule was paused | [Automations didn't run, rules didn't alert, or got paused](/en/troubleshoot/automations/) |
| An app can't be built or opened, a skill script errors, "missing environment variables" | [Apps can't be built or opened, skill script errors, missing environment variables](/en/troubleshoot/apps-skills/) |
| A domain stuck on "Waiting for CNAME", "Needs attention" or "Expired"; "In use by another Kumi workspace"; "Certificate couldn't be issued"; a profile that can't go to the trash because it still has domains | [Domain won't connect, certificate not issued, profile can't be deleted](/en/troubleshoot/domains/) |
| "You've used all credits for this month. New questions can't be sent for now", "the execution service is paused" | [Out of credits, hit a plan limit, not enough seats](/en/troubleshoot/plans-limits/) |
| "The Free plan allows up to N apps", "doesn't include API keys", "doesn't include Premium Kumi models" | [Out of credits, hit a plan limit, not enough seats](/en/troubleshoot/plans-limits/) |
| "All editor seats are in use", "Payment overdue", "Kumi models are paused" | [Out of credits, hit a plan limit, not enough seats](/en/troubleshoot/plans-limits/) |
| "Today's automation runs are used up", "This API key is limited to 60 requests per minute" | [Out of credits, hit a plan limit, not enough seats](/en/troubleshoot/plans-limits/) |
| "You're a viewer and can't start conversations", "You're a member: … can't change settings", "Only workspace owners can do this" | [Can't see, can't edit, invite link expired, sign-in problems](/en/troubleshoot/access/) |
| "You don't have access to this conversation", a page can't be found in the Library | [Can't see, can't edit, invite link expired, sign-in problems](/en/troubleshoot/access/) |
| "This link is invalid or has expired", "This invitation link isn't available" | [Can't see, can't edit, invite link expired, sign-in problems](/en/troubleshoot/access/) |
| "Incorrect email or password", "Your session has expired", an external client says "insufficient permissions" | [Can't see, can't edit, invite link expired, sign-in problems](/en/troubleshoot/access/) |

## Find by what you're doing

| What you're doing | Look first at |
|---|---|
| Asking for numbers, reading answers | [Numbers are wrong…](/en/troubleshoot/answers/), [Can't connect…](/en/troubleshoot/connections/) |
| Having Kumi pause ads or adjust budgets | [Expired confirmation cards…](/en/troubleshoot/confirm-runs/), "read-only for now, can't change yet" in [Can't connect…](/en/troubleshoot/connections/) |
| Setting up things that run daily or weekly | [Automations didn't run…](/en/troubleshoot/automations/) |
| Building dashboards, using skills | [Apps can't be built…](/en/troubleshoot/apps-skills/) |
| Inviting colleagues, managing members | [Can't see, can't edit…](/en/troubleshoot/access/), "seats" in [Out of credits…](/en/troubleshoot/plans-limits/) |
| Managing plans and billing | [Out of credits…](/en/troubleshoot/plans-limits/) |
| Calling Kumi from an AI client or your own system | [Can't connect…](/en/troubleshoot/connections/), call rates in [Out of credits…](/en/troubleshoot/plans-limits/) |

## If you still can't find it

- **Owners**: search what happened by time and actor under **Workspace settings → Audit log**. See [Audit log, data and storage, deleting a workspace](/en/team/audit-data/).
- **Problems in a conversation**: just ask Kumi "Why didn't that work just now?", and it explains from this run's records.
- **Contacting the platform administrator**: copy your user ID from **Account settings** and include it.
- **For agents**: for the full list of error codes, see [Error codes and limits](/en/dev/ref/errors/); for rates and quotas, see [Limits and quotas](/en/dev/ref/limits/).
