---
title: People only handle the checkpoints and confirmations
description: "Kumi pulls data, calculates, drafts and executes. People only do what Kumi can't: set definitions, confirm write actions, enter credentials or authorize access, review conclusions and make the call."
type: philosophy
audience: both
assets: [conversation, automation]
capabilities: [C04, C16, R09, R10]
philosophy: [everything-is-an-asset, one-gate]
roles: [owner, editor, member]
verified: 2026-10-26@11ca0463
---

There's a clear division of labor between you and Kumi: **Kumi pulls data, calculates, drafts and executes; you only do what Kumi can't.** That means setting definitions, confirming actions that change the outside world, entering credentials or authorizing access, reviewing a conclusion, and making the final call. Say Kobayashi says "Pause the 3 campaigns with the lowest ROAS last week." Kumi works out which days "last week" means, calculates each campaign's ROAS with the team's definition, picks the lowest 3 and gets the pause ready. Kobayashi has exactly one thing to do: glance at the list on the confirmation card and click **Pause 3**, or untick one and then run it.

Why split it this way? People's attention is the most expensive resource on a team. Having people watch progress, move data around and write queries is a waste; letting Kumi change budgets without confirmation is a risk. The right split puts people at the few points that really have consequences and need judgment, and hands everything else to Kumi. In the [asset loop](/en/philosophy/everything-is-an-asset/), this decides "who builds and who signs off": Kumi builds the assets, and people approve them at the key points. Only approved definitions and rules are assets the whole team can safely reuse.

## What Kumi does, what you do

| Situation | Kumi does | You do |
|---|---|---|
| Asking for numbers | Identifies the metric, time range and definition, pulls the data, calculates, shows cards | When the same number has several definitions, pick one |
| Bringing in data | Finds the platform, drafts the integration, makes a test call, publishes | Authorize or enter credentials; with several ad accounts, choose once |
| Building an ontology | Takes stock of the data, samples it, applies the platform package, asks multiple-choice questions from your data | Choose definitions, publish |
| Changing ads | Prepares the objects and parameters to change, lists what's affected, writes up "what will be sent" | Allow it, change one number and run it, have Kumi redo it with "No, change it to…," or deny |
| Watching performance | Checks every day; when something fires, analyzes why and prepares an action | Take a look and decide whether to act |
| Writing a review | Pulls data, compares, drafts, saves to the Library | Ask your manager to review it, or just use it |

## What it looks like in Kumi

### Question cards: Kumi asks when information is missing, with a recommendation

![Question card: "Needs your answer" next to the title, anything Kumi could infer prefilled, and "Skip and let Kumi decide" and "Submit" at the bottom](/screenshots/en/question-card.webp)

When Kumi is missing a piece of information it can't decide for you, it shows a question card in the conversation with "Needs your answer" next to the title. The card prefills the values Kumi is most confident about. When there are recommended values, click **Use all recommendations** if you're in a hurry; if you don't want to deal with it, click **Skip and let Kumi decide**. There's one case where Kumi usually asks first: **the same number has several definitions**. For example, if the shared ontology and the scenario ontology "Singles' Day review" each have a ROAS definition and you ask for "last week's ROAS," Kumi asks which one to use instead of picking for you, unless your memory already records a preference. Then it chooses by your preference and shows that choice.

### "Choices I made for you": if Kumi decided for you, it shows you

Some choices aren't worth interrupting you for, so Kumi goes with the most reasonable option but lists them in "Choices I made for you" above the answer: which days "Last 7 days" covers, which definition it picked based on your memory, which product it identified from this month's featured product. Each one has **Change** next to it: pick another option, click **Recalculate with this**, and Kumi recalculates with the new choice. Unambiguous ones such as today, yesterday or a specific date aren't listed.

!["Choices I made for you" above an answer: expanding the time range lets you switch to the last 14 days, the last 30 days, last week (calendar week) or this month, then click "Recalculate with this"](/screenshots/en/assumptions.webp)

### Confirmation cards: anything with consequences stops first

Before writing to an external system, changing the ontology, sending email or changing team memory, Kumi always shows a confirmation card first: what it's going to do, who it affects, and what will be sent. You can **Allow**, **Edit and run**, have Kumi prepare it again with a sentence via **No, change it to…**, or **Deny**. The exception is when you (or the Owner, for the team) set the approval mode to **Auto-run**. Then most write actions run directly and each step is recorded in the audit log. But actions that always require confirmation still show a card every time, and those cards have no "Run automatically from now on" option: integration actions that change an ad platform (pausing or resuming campaigns, changing budgets), creating or changing automated rules, creating or changing automations, publishing the ontology, changing the layout, changing team memory, a skill script getting environment variables for the first time, imports that contain personal information, external signal settings, and system-level installs. Conversations started by automations, automated rules and external AI clients (through Kumi's MCP service) are always set to "Always ask." For how confirmation cards work, see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/).

### Onboarding only asks you for "the steps only a person can do"

The first time you enter a workspace, the "Get started with Kumi" conversation asks you for only three things: tell Kumi what you mainly work on, click a platform and enter a token or complete authorization, and confirm whether to have what needs attention put in Home "Today" every morning. Everything else (creating the integration, generating default definitions, calculating the first answer) Kumi finishes. Every step can be skipped.

### Reviews: when a conclusion needs someone else to check it

Kobayashi's review needs to go to Manager Wang, so Kobayashi clicks **Request review** in the conversation. Manager Wang gives each item **Approve**, **Reject** or **Abstain**, and the outcome is written back to the conversation. Definition-related ontology changes go through review too: changes proposed by an agent that require review can't be published until the review passes. See [Reviews](/en/ask/reviews/).

### "Waiting for you": only what needs your call

Things waiting for your go-ahead are scattered around: confirmations and questions in conversations, actions prepared by automated rules, reviews colleagues ask you for, access requests from members. They're all gathered on the one page that **Waiting for you** in the sidebar opens. At the top is "Holding things up": people or ad spend are waiting, and anything still spending comes first. Below is "When you have time": stopped automations, uncertified metric definitions, ontology changes to review. Each item says where it's stuck, how long it has waited, what Kumi recommends and why (the numbers in the reason come from check results, not made up), and the primary button is the recommended action, so you read one line and decide with a click.

Deciding isn't a one-way door either: platform actions such as pausing ads wait 5 seconds and can be undone, and after they run can be put back in one step (the button is named after the reverse action, for example **Resume campaign**); things written to assets, such as certifying definitions or resuming an automation, can be undone any time, and while a review is still open you can withdraw your response. The sidebar number only counts blocking items, and when there's nothing the entry doesn't appear, so you never open a "To-do" page every day just to scroll an empty list. The top line of Home "Today" and asking "What do I need to decide right now?" in a conversation show the same list. See [Notifications and "Waiting for you"](/en/today/notifications/).

## Where people come in

This principle is itself the answer to "where do people come in." In short, only five kinds of things need you:

1. **Set definitions**: choose the calculation the team agrees on; changes to definitions are reviewed and published.
2. **Confirm write actions**: changing ads, changing the ontology, changing team memory, creating rules and automations.
3. **Enter credentials or authorize access**: only the account's owner can do this.
4. **Review conclusions**: a review that's going into a meeting deserves a second pair of eyes.
5. **Make the call**: Kumi offers a suggestion and a prepared action; whether to do it is your decision.

## How this differs from what you're used to

- **Assistants that only make suggestions**: they tell you "I suggest pausing these 3 campaigns" and leave you to click through the ad platform one by one. Kumi prepares the action too, and you only do the final confirmation.
- **Fully automatic scripts that tell you afterwards**: a rule fires and changes the budget directly, and you find out from the report the next day. In the default approval mode, Kumi stops wherever there are consequences. Even if you later allow some kind of action to run automatically, or switch a conversation's approval mode to "Auto-run" (the always-confirm actions above still show a card every time), that's trust you grant step by step and can take back at any time.
- **Processes that make you confirm every little thing**: if reading data, calculating and showing cards all pop up a dialog, people end up clicking "Allow" with their eyes closed. Kumi reads data without bothering you and only stops where there are consequences.

## Where it sits in the loop

In the "build assets with Kumi" step, this principle decides the quality of what's built: Kumi does everything it can, so building is fast enough; people approve at the key points, so what's built can be trusted and reused by others. A rule you've confirmed or a set of definitions that's been reviewed and published becomes a shared team asset once it's in the Library, and part of the [context](/en/philosophy/assets-as-context/) for Kumi's next piece of work.

## Common questions

<details><summary>I always pick the same definition. Can Kumi stop asking?</summary>

Yes. Tell Kumi "From now on, calculate ROAS with the Singles' Day review definition," and it records that in your personal memory. After that, whenever the same set of definitions comes up, Kumi chooses by your preference and notes in "Choices I made for you" that it chose from memory; you can click "Change" at any time. If the whole team should use one definition, the better approach is to settle it in the ontology.
</details>

<details><summary>What happens if nobody answers a question card?</summary>

The run doesn't get stuck forever. When nobody answers, the card says "No one answered. Kumi continued with its own judgment," and Kumi carries on. You can also just reply in the input box, and Kumi continues with what you said.
</details>

<details><summary>Can Viewers handle confirmation cards?</summary>

No. Viewers who open a conversation can see confirmation cards and question cards, but the cards say "Viewers can't handle approvals." and "Viewers can't answer questions." Someone with the Member role or above needs to handle them.
</details>

<details><summary>What happens when an automation reaches a step that changes ads while I'm away?</summary>

In the conversations automations and automated rules run in, write actions always stop and wait for someone to confirm; they never go ahead just because nobody's around. The prepared action shows up in "Waiting for you", saying which rule prepared it and how much is still being spent, and a click decides. Pending confirmations have a time limit; once expired, they don't run.
</details>

## Further reading

- [Confirmation cards and question cards: when Kumi stops and waits for you](/en/ask/confirm-cards/)
- ["How it's calculated" and "Choices I made for you"](/en/ask/how-calculated/)
- [Reviews: ask colleagues to review a conclusion](/en/ask/reviews/)
- [Notifications and "Waiting for you"](/en/today/notifications/)
- [5 minutes: from "Get started with Kumi" to your first answer](/en/start/first-answer/)
