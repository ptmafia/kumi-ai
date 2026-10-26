---
title: "Assets are context: Kumi understands you better the more you use it"
description: The assets you keep are Kumi's context. The ontology supplies definitions, memory supplies preferences, the Library supplies past conclusions, skills supply methods and team instructions supply the rules. The longer you use it, the more accurate its answers and the more it sounds like someone on your team.
type: philosophy
audience: both
assets: [ontology, memory, file, skill]
capabilities: [O17, A04, A05, A07]
philosophy: [everything-is-an-asset, shared-understanding]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

Every asset you keep in Kumi becomes **context** for Kumi's next piece of work: definitions come from the ontology, preferences from memory, past conclusions from the Library, methods from skills, and the team's rules from team instructions. For example, when Kobayashi asks "How was ROAS last week?" on day one, Kumi only knows the default definitions from the Meta platform package. When Kobayashi asks the same question a month later, Kumi uses the definitions the team reviewed, knows Kobayashi likes "conclusion first, then details," knows this month's featured product is the silver-gray running shoe, and can cite the conclusions of the last review. The same question gets answers that sound more and more like a colleague who's been on the team for a long time.

Why design it this way? If you have to explain "we look at platform-reported ROAS," "I only look at the Japan market" and "the conclusion of the last review was…" again in every new conversation, the assistant is forever a new intern. Keeping these things in assets you can **see, change and delete** is more controllable than hiding them inside a model, and easier to share across the team: a new colleague can use the team's accumulated definitions and methods on day one. This is the "assets give Kumi context" step of the [asset loop](/en/philosophy/everything-is-an-asset/), and the reason the loop gets better with every turn.

## What it looks like in Kumi

### "Used:": see at a glance what was used this time

The assets Kumi used for an answer are listed in the "Used:" line above the answer, each as a small tag, for example "Ontology · Singles' Day review v3," "Asset · Last week's ad review," "Memory · Conclusion first." Click to open the sources panel: each item states what was used (which metrics, which objects, which asset was referenced, which memory about you), with **Open** or **Manage** on the right. That makes "understands you better the more you use it" something you can check, not just a slogan.

### The ontology supplies definitions

Once the ontology is published, every conversation, every person and every app answers with the same definitions. When the team changes the ROAS definition and publishes it, everyone's next ROAS question is calculated the new way. When people keep using "return on ad spend" to mean ROAS, Kumi adds it as a synonym automatically; questions about metrics the ontology doesn't have go into "Pending" for someone to add. See [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/).

### Memory supplies preferences: "About you"

With personal memory on, 30 minutes after a conversation ends, Kumi reads what you said to it in that conversation (not tool results) and organizes memories about you (your role, projects you're working on, preferences, things you do often) plus a conversation summary, which it uses in later conversations. You can also just say:

> Remember: I only look at the Japan market, and give me the conclusion first.

> Forget that I handle Google Ads. Someone else has it now.

When memory is updated, the conversation shows "Memory updated (1) · Manage memory." These memories are **visible only to you**; not even the Owner can see their contents. Under "Workspace settings → Personalization" you can view, export, delete or clear them, and separately turn off **Reference saved memories** and **Reference conversation history**. Kumi doesn't remember secrets and passwords, personal information such as email addresses and phone numbers, business numbers that change, or one-off requests.

![Workspace settings → Personalization: the "Reference saved memories" and "Reference conversation history" switches, with each "About you" memory and its source below, plus export and clear all memories](/screenshots/en/personalization-memory.webp)
See [Memory and team instructions](/en/memory/memory/).

### Team instructions and team memory supply the rules

The Owner writes the team's conventions under "Workspace settings → Kumi assistant → Team instructions" (up to 4,000 characters), for example "Always show amounts in yen" or "During big sales, write reviews separately by channel." Kumi carries them into every conversation. Team memory is facts shared by the team, used in every conversation by Kumi and by agents with "Memory" turned on. Because it affects everyone, every change needs confirmation.

### The Library supplies past conclusions

A saved review, a data table or a page report can all be used next time:

- **@ reference**: type `@` in the input box to bring "Last week's ad review" into this message, and Kumi answers based on it.
- **Find by intent**: you don't have to @. Based on your question, Kumi searches the assets in the workspace you have permission to view. The conversation shows "Search assets for "Singles' Day": 3 results," and Kumi then reads the relevant one.

When Kumi cites past conversations or past conclusions, it treats the numbers in them as "as of that conversation" and never takes last month's numbers as facts about this turn.

### Skills supply methods

Once a method for writing the weekly report or a way of calculating attribution is saved as a skill, Kumi loads it at the right moment when it does related work. Kobayashi says "Save this way of writing reviews as a skill," and next time anyone asks Kumi to write a review, it follows that structure. See [Skills: save your methods](/en/skills/what-are-skills/).

## Where people come in

Kumi organizes and uses context automatically, but people set its boundaries:

- **Decide what to keep**: which answers are worth saving to the Library, which methods are worth saving as skills.
- **Manage your own memory**: you can see what it remembers; correct what's wrong and delete what you don't want.
- **Write the team's rules**: the Owner writes team instructions, and every change to team memory is confirmed by a person.
- **Set definitions**: definitions in the ontology come out of team review; Kumi just uses them.

## How this differs from what you're used to

- **Black-box "AI that learns"**: it says it remembered your preferences, but you can't see what it remembered or delete it. Every one of Kumi's memories is laid out in "Personalization," and what every answer used is written in "Used:".
- **Every conversation starts from zero**: with each new conversation you paste the definitions again and explain the background again. Kumi's ontology, memory and team instructions work across conversations.
- **Personal prompt tricks**: a colleague wrote a really useful prompt and keeps it on their own computer, so nobody else can use it. In Kumi, good methods are saved as skills and good definitions are published into the ontology, so the whole team can use them.

## Where it sits in the loop

This is the loop's third step, and it connects the third step back to the first: the assets you **build**, the scenarios you **combine** them into, and the results those scenarios leave behind all flow back as Kumi's context. With more and more accurate context, the answers, rules and dashboards Kumi builds next fit your business more closely. The more assets you have, the faster the loop turns.

## Common questions

<details><summary>Can the workspace Owner see what Kumi remembers about me?</summary>

Not the contents. Personal memory is visible only to you. The Owner can turn personal memory on or off for the whole workspace, but can't see the contents of anyone's memory. When others open a conversation you shared, your memories in "Used:" are hidden too.
</details>

<details><summary>If I delete a conversation, does what Kumi learned from it get deleted too?</summary>

When you delete a conversation, its summary is deleted with it. "About you" memories organized from it are kept, with the source shown as "From a deleted conversation." Delete memories you don't want individually under "Workspace settings → Personalization," or use "Clear all memories."
</details>

<details><summary>I don't want Kumi to refer to past conversations. How do I turn that off?</summary>

Turn off **Reference conversation history** under "Workspace settings → Personalization." Turning off **Reference saved memories** stops "About you" from being used. Turning them off doesn't delete existing memories; turn them back on and they're used again.
</details>

<details><summary>When a new colleague joins, will Kumi know the team's definitions?</summary>

Yes. The ontology, team instructions, team memory, and the assets and skills shared with the new colleague are all team-level context, usable from the very first question. Only personal memory builds up gradually from the new colleague's own conversations.
</details>

<details><summary>When Kumi finds assets by intent, can it dig into other people's private content?</summary>

No. Even when you don't @, Kumi only searches and reads assets you have permission to view. Pages, files and conversations that are private to someone else are as invisible to Kumi as they are to you.
</details>

## Further reading

- [Memory and team instructions: "About you," team memory, team instructions](/en/memory/memory/)
- [The Library: folders, search, preview, versions, Trash](/en/assets/library/)
- [Skills: save your methods](/en/skills/what-are-skills/)
- [Platform field changes and suggestions: an ontology that learns as you use it](/en/ontology/drift-improve/)
- ["Kumi assistant" settings](/en/team/kumi-settings/)
