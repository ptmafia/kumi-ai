---
title: "Reviews: ask colleagues to review a conclusion"
description: Send a card from a conversation (several versions of copy, a checklist, an ad or email preview, a batch of ontology changes) to colleagues for review. They Approve, Reject or Abstain item by item, the outcome is written back to the conversation automatically, and Kumi carries on revising based on it.
type: how-to
audience: human
assets: [conversation, ontology]
capabilities: [C17]
philosophy: [you-decide, one-gate]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

A review is how you hand a card from a conversation to colleagues and collect their opinions. Reviewers see the card as it was when the review was requested on the review page, and choose "Approve," "Reject" or "Abstain" for each item, give stars and write notes. When the review closes, the outcome is summarized as a "Review result" card written back to the conversation, and Kumi carries on revising based on it. For example, Zhou had Kumi write three versions of Meta copy for the silver-gray running shoe (a comparison card) and clicks **Request review** to ask the brand manager and legal to look. Once both submit, the conversation shows "Review result · Three headlines": version A "Approve 0 · Reject 2 · Abstain 0," "Avg. 1.5 stars"; version B "Approve 2 · Reject 0 · Abstain 0," with the note "B's selling point is clearer." Kumi then turns version B into a final draft based on the review comments.

People only handle the checkpoints and confirmations: Kumi can write drafts and propose plans, but "which version represents the brand" and "whether legal is OK with this wording" are calls people have to make (see [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)). A review keeps that step in the same conversation, with no screenshots posted to a group chat and no comments copied back by hand. A review is also an asset in its own right: its type in the Library is "Review," and it stores the card snapshot from when it was requested and everyone's opinions, so you can later find out why that version was chosen. A review only expresses opinions and never runs anything; write actions with consequences still go through a confirmation card (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)).

:::note[Before you start]
- **Who can request one**: Owners, Editors and Members with edit permission on the conversation.
- **Who can review**: any member of the current workspace, Viewers included; you can't ask yourself, and there can be at most 20 reviewers.
- **Cards that can be reviewed**: comparison cards (each version is one item, and can be given stars), checklist cards (each entry is one item), Meta ad, Google search ad, email and social post previews (the whole card is one item), and ontology change lists (each group is one item). Metric cards, tables and charts can't be reviewed.
- **Plans**: reviews aren't limited by plan.
:::

## The fastest way: just ask Kumi

> Send these three versions of copy to @Manager Wang and @Lawyer Li for review, with a conclusion by Friday.

> Have the operations team look over this pre-launch checklist.

> Have Lawyer Li from legal go over this member win-back email. I need the result by end of day tomorrow, and revise it based on Lawyer Li's comments afterwards.

Kumi shows a confirmation card, "Ask teammates to review this card. Reviewers are notified once you confirm," showing what the review will look like: reviewers, deadline and note. If it doesn't know who the reviewers are, it leaves that empty for you to choose. You can click **Edit directly** to change the reviewers, deadline and note, then run it.

## What Kumi does, what you do

| Stage | Kumi does | You and your colleagues do |
|---|---|---|
| Preparing | Makes the card; prepares the review when you say you want one | Choose reviewers and a deadline, and say what to look at |
| Notifying | Sends reviewers a "please review" notification | Reviewers open the review page |
| Summarizing | When all required reviewers have submitted, the deadline arrives, or you close it early, summarizes by item: Approve / Reject / Abstain counts, average stars, notes | — |
| Carrying on | When "Let the agent revise when the review closes" is on, revises automatically based on the outcome | Look at the new version |

## Request a review

1. Click **⋯ → Request review** at the top right of the card; some cards have a **Request review** button directly.
2. Fill in the "Request review" dialog:

   | Option | What it means | Default | Notes | Can you undo it? |
   |---|---|---|---|---|
   | Reviewers | Click **Add reviewer** to choose members | Empty; choose at least one | Each has "Required" next to it, ticked by default; the review only closes automatically once all required reviewers have submitted | Can't be added or removed once sent; you can revoke the whole review and send it again |
   | Deadline | Closes automatically and summarizes at this time | 2 days from now | Must be later than now, at most 30 days away | Can't be changed once sent; you can **Close review** early |
   | Note (optional) | "What to look at, and by what standard" | Empty | For example "Check that the selling points are accurate and there's no prohibited wording" | Can't be changed once sent |
   | Let the agent revise when the review closes | After closing, Kumi revises automatically based on the outcome | On | When off, the outcome is only written back to the conversation, where Kumi can see it next turn; reviews of ontology changes don't have this option | Can't be changed once sent |

3. Click **Request review**, and you'll see "Review requested." A status bar appears under the card: "In review · 0/2."

## How reviewers review

1. A reviewer gets the notification "Zhou asked you to review "Three headlines"" and clicks through to the review page. The top shows who requested it, the deadline and the note, with a read-only snapshot of the card as it was when requested below.
2. Under "Your review," choose **Approve**, **Reject** or **Abstain** for each item; on comparison cards you can give each version stars (1–5); each item can have a note (optional).
3. Write an overall view under "Overall verdict" (optional). There must be at least one opinion, either per item or overall.
4. Click **Submit**, and you'll see "Submitted. You can change it until the review closes." You can come back and change it any time before the review closes; the button becomes **Update my review**.

Ontology actions handed to a manager for review can only be approved or rejected as a whole, and a rejection must say why ("If you reject, say why (the requester will see it)").

"Progress · 1/2 responded" on the right of the review page lists each reviewer: "Responded," "Not responded," "Required · Not responded." The requester gets "Manager Wang reviewed "Three headlines"" each time someone submits (submissions within 10 minutes are combined into one).

## Closing a review

A review closes in three situations:

| Situation | What happens |
|---|---|
| All required reviewers have submitted | Closes automatically, and the summary is written back to the conversation |
| The deadline arrives | Closes automatically and summarizes the opinions submitted; the result card says "Reached the due time, 1/2 responded" |
| The requester clicks **Close review** | A confirmation dialog: "Close the review now? People who haven't responded can no longer respond. The responses so far are summarized and sent back to the conversation." |

The requester can also click **Revoke**: the confirmation dialog says "Reviewers can no longer respond, and no result is sent back to the conversation." Nothing is summarized after revoking.

## What you'll see when it's done

- A "Review result · Three headlines" card in the conversation: each item shows "Approve 2 · Reject 0 · Abstain 0," the average stars, every note and each person's overall view, plus **Open review**.
- With "Let the agent revise when the review closes" on, the conversation sends a message in your name, "The review is closed. Revise based on the review result.," and Kumi carries on revising; if the conversation is running, it's queued until the run ends.
- A new "Review" asset appears in the Library, owned by the requester; each reviewer is granted "Can view" and can find it in the Library too, or open the review page from the notification.
- Once the review result is written back to the conversation, it's part of that conversation: when Kumi answers later it can see who approved, who rejected and why, and next time you write similar copy you can say "Take the last review's comments into account."

## Reviewing ontology changes and ontology actions

- **Ontology changes**: changes that need review, such as changing a metric definition, can be gathered into a review from the ontology's "Pending." The dialog says "Ask teammates to review the changes in "Ad review" that must be reviewed. Once reviewers approve each group, those items are marked approved in the draft and can be published." Review items are grouped (definitions, actions…) and approved a whole group at a time; if anyone rejects, it counts as rejected.
- **Manager review of ontology actions**: when an ontology action has a review condition (for example "When the adjusted daily budget exceeds 10,000, ask the manager to review first"), Kumi doesn't show you a confirmation card; it submits a review automatically. Reviewers can only approve or reject, not change parameters, and the review ends as soon as the first reviewer submits. Once approved, it runs as the requester, and the result is written in a notification: "Review "…" was approved and the action ran," "Review "…" was approved, but the result is unknown: check on the platform," "Review "…" was approved, but things changed, so it didn't run," "Review "…" wasn't approved, so it didn't run." When there are no other reviewers, it asks you yourself to confirm instead. For details, see [Ontology actions](/en/ontology/actions/).

## Common situations and limits

- **A card can only have one review at a time**: cards already under review no longer show "Request review."
- **Reviewers must be workspace members**: people who've left can't be chosen; if you name non-members when asking Kumi, it says "These reviewers aren't workspace members: …"
- **No changes after the review closes**: reviewers who open it see "The review is closed. You can no longer change your review."
- **Opening the review page says "This review doesn't exist or you don't have access"**: the review was deleted, or you're not a reviewer on it.
- **Review isn't confirmation**: approval doesn't automatically run anything on a platform (except manager review of ontology actions); subsequent write actions still need a confirmation card.

## If something goes wrong

If you don't get review notifications or can't see the review page, see [Can't see, can't edit, invite link not working, sign-in problems](/en/troubleshoot/access/).

## Related articles

- [Interactive cards](/en/ask/cards/)
- [Confirmation cards](/en/ask/confirm-cards/)
- [Publish and review an ontology](/en/ontology/publish-review/)
- [Scenario: pausing and changing budgets](/en/scenarios/pause-and-budget/)
