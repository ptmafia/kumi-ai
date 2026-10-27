---
title: "Memory and team instructions: \"About you\", team memory, team instructions"
description: Kumi remembers who you are, what you're working on and how you like answers, as well as your team's agreements and definitions. You can view, edit, delete and export them, and the owner can turn them off entirely.
type: concept
audience: both
assets: [memory]
capabilities: [A04, A05]
philosophy: [assets-as-context, one-gate, your-permissions]
roles: [owner, editor, member, viewer]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@t-trust
---

Memory is the part of Kumi's context about you and your team. "About you" is personal: you run Meta ads for the Japanese market, you're working on the Singles' Day project, and you like to see the conclusion before the table. Team memory and team instructions are shared by everyone: "We're a DTC running-shoe brand, and our featured product is Silver-Gray Runner", "When we say ROAS, we mean the platform-reported definition by default", "Show amounts in yen, rounded to whole numbers". With these in place, when you ask "How did we do last week?", Kumi looks only at the Japanese market you run, calculates with the team's definitions, and gives a three-sentence conclusion first, without you having to explain each time. And once you've corrected a definition in a conversation, for example "use our first-party ROAS," one click on **Save to my memory** means the next time you ask about ROAS, it's calculated that way.

A general-purpose assistant doesn't know your business, so you have to explain everything from scratch every time. On the other hand, a black box that "learns" but won't show you what it learned or let you delete it is hard to trust. Kumi keeps this context somewhere you can **see, change and delete** it: your own memories are visible only to you, the team's instructions and memories are visible to everyone, and changes are confirmed (see [Assets are context: the more you use it, the better it knows you](/en/philosophy/assets-as-context/)). The longer you use it, the more its answers sound like someone on your team.

## What it's made of

| Part | What it is | Who can see it | Who can change it | Where |
|---|---|---|---|---|
| **About you** | Memories Kumi has put together about you, grouped as **Role**, **Project**, **Preference**, **Routine**, **Other** | Only you; not even the owner can see the content | You | Account menu → **Workspace settings → Personalization** |
| **Conversation summaries** | Summaries of your past conversations, referenced when a new conversation starts | Only you | You (clear) | Same as above |
| **Team instructions** | A passage on who the team is, common definitions and answering habits, like custom instructions for the team; up to 4,000 characters | All members (in the Kumi card in the conversation header) | Only the owner (read-only for editors in settings) | **Workspace settings → Kumi assistant → Team instructions** |
| **Team memory** | Team agreements Kumi notes in conversations, plus the brand background and definitions you add | Used in everyone's conversations; owners and editors can see the list in settings | Only the owner in settings; Members and above can have Kumi change it in a conversation, with confirmation each time | **Workspace settings → Kumi assistant → Team memory** |
| **Agent memory** | A dedicated agent's own memory | People who can see that agent | People who can edit that agent | Agent edit page **Capabilities → This agent's memory** |

## What Kumi does for you / what you do

| Kumi does | You do |
|---|---|
| 30 minutes after a conversation ends, notes your role, projects and preferences in the background, along with a conversation summary | Chat as usual |
| Remembers or deletes on the spot when you say "Remember …" or "Forget …" | Just say it when you want it to remember or forget something |
| After you correct a definition, a term or a scope, asks "Use this next time too?" under the answer; when you want a definition the ontology doesn't have yet, asks "Add this definition to the team ontology?" | To calculate it this way just for yourself, click **Save to my memory**; for the whole team, click **Save as team definition** or **Have Kumi add it** |
| When you hand over meeting notes or a document and say "learn this", pulls out what differs from today and shows a before-and-after card; once confirmed, writes each item to Strategy & principles, Decision log, Featured this month, Team memory or your memory — definitions go through an ontology change card (see [Learn this](/en/memory/learn-this/)) | Look over the card, uncheck what you don't want, click **Save these N** |
| Reads the team instructions and team memory before every answer | The owner writes the team instructions |
| Shows a confirmation card when team memory is about to change | Look at the content and confirm or deny |
| Doesn't remember keys and passwords, personal details like email addresses and phone numbers, other people's personal information, changing business numbers, or one-off requests | — |

## How to set it up with one sentence

> Remember: I only look at the Japanese market, and show amounts in yen.

> Remember our team's rule: when we say ROAS, we mean the platform-reported definition by default; amounts in yen, rounded to whole numbers. (This is team memory, so a confirmation card appears.)

> Forget that I'm working on the "Summer Sale" project. It's over.

The second one changes team memory, and the card says "This is a shared team memory: everyone in the workspace gets it when they use Kumi, so every change needs your confirmation." If this conversation has read outside content (a connected service, an uploaded file, or code output), a confirmation card also appears before saving a memory: "To keep instructions hidden in it from quietly changing memory, check the content before saving."

You don't even have to say "Remember": one correction is enough. Say "That's wrong. Use our first-party ROAS," and Kumi recalculates your way; under the answer a line appears, "Use this next time too? "ROAS": use the first-party definition." Click **Save to my memory** and it goes straight into "About you"; see "Save a correction to my memory" below.

## Manage "About you" step by step

1. Click your account at the bottom of the sidebar, choose **Workspace settings**, then **Personalization**.
2. Under **Memory** there are two switches:
   - **Reference saved memories**: a while after a conversation ends, Kumi notes your role, projects and preferences in the background and uses them in your later new conversations.
   - **Reference conversation history**: when a new conversation starts, Kumi looks at summaries of your past conversations so it can pick up where you left off.
3. **About you** lists each memory with its source (for example "From "Singles' Day review"", "You asked Kumi to remember this", "Edited by you") and when it was updated; a definition preference saved after a correction shows that conversation as its source. Click the pencil to **Edit this memory** (you can change its category; up to 300 characters each), or the trash can to **Delete this memory**.
4. **Export** in the top-right downloads `kumi-memory.json`; **Clear all memories** deletes every memory about you and the summaries of your past conversations, and can't be undone. While the switches are on, later conversations will be noted again.

## Save a correction to my memory

When Kumi gets a definition, a term or a scope wrong, correct it in the conversation. Kumi recalculates your way and records the correction as usual. When what you want is one of the definitions the ontology already has (for example, ROAS has both a platform-reported and a first-party definition, and you say "use first-party"), or a way of saying something or a scope (for example "by last week I mean Monday to Sunday"), a line appears under the answer:

> Use this next time too? "ROAS": use the first-party definition　**Save to my memory**　**Save as team definition**　No thanks

1. Click **Save to my memory** (the main button). The memory goes straight into **Personalization → About you**, with the category "Preference" and this conversation as its source.
2. The line changes to "✓ Saved to your memory: from now on "ROAS" is calculated this way for you · Withdraw · Manage memory." **Withdraw** deletes the memory; **Manage memory** opens **Personalization**. If it's close to a memory you already have, Kumi updates that one instead of adding a duplicate, and there's no **Withdraw**.
3. The next time you ask about ROAS, Kumi uses the first-party definition directly without asking you to pick one, and "Choices I made for you" above the answer gives the reason "per the preference you gave earlier."

A few situations:

- **You want the whole team to calculate it this way**: click **Save as team definition**. The gray note under the buttons reads "Team definitions take effect only after you confirm and they're checked": Kumi shows an ontology change card right in this conversation, and after you confirm, a before / after comparison runs against the benchmark questions before it's published, with no need to go to another page. Once published, a plain "ROAS" question from anyone, the key numbers on Home "Today" and newly created automated rules all use this team definition (a question that names another definition gets the one it names); see [Changes, reviews, publishing, versions and rollback](/en/ontology/publish-review/). Only people who can edit that ontology see this button.
- **You want a new definition the ontology doesn't have yet**: for example "Meta purchases should only count website purchases," while the ontology counts Meta purchase conversions across all channels. Memory can only pick among existing definitions and can't change a formula, so there's no **Save to my memory**; the line asks "Add this definition to the team ontology?" instead, with only **Have Kumi add it** and **No thanks**. People who can't edit the ontology don't see this line.
- **Personal memory is off** (your own switch or the owner's master switch): there's no **Save to my memory**; when no button is available, the line doesn't appear.
- **When it appears**: only on the last turn, and it disappears once you send your next message. In one conversation it only asks once per term, and anything you've handled (saved, handed to Kumi, or clicked **No thanks**) isn't asked again on this device. Only the person who started the conversation sees it.
- **It couldn't be saved**: the line says "Couldn't save: …", for example "This is too long — each memory can be up to 300 characters" or "This isn't suitable for memory (for example it contains a secret, personal information or a one-off number)," and you can click the button again.

<!-- shot: correction-saved | Under the answer: "Saved to your memory: from now on "ROAS" is calculated this way for you · Withdraw · Manage memory" -->

<!-- shot: personalization-memory | "Workspace settings → Personalization": the Reference saved memories and Reference conversation history switches, the "About you" list with Export and Clear all memories -->

## Write team instructions and team memory step by step

1. The owner opens **Workspace settings → Kumi assistant**. Editors can open it too, but the whole page is read-only and says "Only the owner can make changes."
2. Write a passage in **Team instructions**, for example "We're the growth team of a DTC running-shoe brand, and our main channels are Meta and Google Ads. When we say ROAS, we mean the platform-reported definition by default; amounts in yen, rounded to whole numbers. Conclusion first, then data." Up to 4,000 characters; takes effect from the next conversation after saving.
3. In **Team memory**, click **Add memory** and fill in the **Title** (up to 80 characters) and **Content** (up to 10,000 characters; only established business facts, never credentials like passwords or tokens). Changes take effect immediately, without clicking save.
4. Each team memory can be **Enabled / Disabled** (disabled memories aren't used in later conversations and can be re-enabled at any time), edited or deleted.

Members and Viewers can read the team instructions by clicking Kumi's card in the conversation header; if none have been written yet, it tells them where the owner writes them. If you're not the owner but want to add a team memory, just tell Kumi in a conversation "Remember that our team …" and click allow on the confirmation card.

## How it fits into your scenarios

Memory is the backdrop to every scenario. In [Watch your ads every day](/en/scenarios/daily-ad-watch/), the team instructions set "ROAS defaults to platform-reported", and "About you" records that you only look at the Japanese market, so "Today" on Home and your follow-up questions land within your scope right away. In [Managers: definitions, team and governance](/en/roles/manager/), team instructions are the lightest way for a manager to set rules for the whole team.

## How it helps Kumi understand you better next time

- The "Used:" line above an answer shows what was used, including memory, so you can tell which memories this answer drew on.
- Memories you've changed are marked "Edited by you", so you can tell at a glance which ones you set yourself.
- Up to 200 personal memories are kept per person per workspace. Beyond that, the ones longest unconfirmed and least certain are dropped. Each conversation brings in up to 30, starting with role, then preferences, projects and routines.

## Easily confused

- **Memory is not the ontology.** A definition like "ROAS = conversion value ÷ spend" belongs in the ontology, where the server calculates it; team instructions only say habits like "which definition to use by default". See [Define a metric](/en/ontology/define-metric/).
- **Saving to my memory is not saving as the team definition.** The first only changes how it's calculated for you; everyone else is unaffected. The second changes the team's ontology, goes through the change card, before / after comparison and publishing, and after publishing the definition shows "Certified" on cards. When two people get different numbers, first check whether someone saved a correction to their own memory.
- **Memory is not context information.** "This month's featured product is Silver-Gray Runner" and "The spokesperson's campaign window is November" are changing business background. They're recorded in the ontology's context information, with sources and dates when cited. See [Context information and external signals](/en/ontology/context-signals/).
- **Memory is not a skill.** "How to write the weekly report" is a method; save it as a skill.
- Counterexample: "Remember that last week's ROAS was 2.1". Kumi doesn't remember changing business numbers; next time you ask, it calculates again.

## Permissions and plans

- **Personal memories are visible only to their owner** and only apply in the current workspace; not even the workspace owner can see the content.
- **The owner's master switch**: **Personal memory** under "Whole workspace" at the bottom of the **Personalization** page. When off, Kumi stops noting or using personal memory for anyone; everyone's existing memories are kept and can still be viewed, changed and deleted.
- **Usage**: noting memories uses the model and counts toward usage ("Memory updates").
- When a conversation is deleted, its summary is deleted too; memories noted from it are kept.

## Next steps

- [Learn this: teach Kumi a discussion or document](/en/memory/learn-this/)
- ["Kumi assistant" settings: team instructions, confirmation mode, delegation](/en/team/kumi-settings/)
- [Data security and privacy](/en/account/privacy-security/)
- [Skills: save your methods](/en/skills/what-are-skills/)

## Related ideas

- [Assets are context: the more you use it, the better it knows you](/en/philosophy/assets-as-context/)
- [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)
