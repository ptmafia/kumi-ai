---
title: "While Kumi is running: interject, queue, stop, regenerate, branch, parallel subtasks"
description: While Kumi works you can see which step it's on, add requirements at any time, queue your next question, or stop it. Once it's done, you can edit and resend, regenerate, switch between branches, and see how long each step took.
type: how-to
audience: human
assets: [conversation]
capabilities: [C02, C12, C13, C14, C19]
philosophy: [you-decide, say-it]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

Answering a question often takes Kumi several steps: fetching data, calculating, reading files, showing cards. "Running" means that stretch of time. What you see is a work card whose title says what Kumi is doing, with "Step 3 · 12s" on the right; the bottom of the input box says "Running · 12s." You don't have to just wait: if you remember you want to add "US only," type it and click **Interject**, and Kumi reads it as soon as it finishes the current step; to ask your next question, choose **Ask in the next run**, and it starts automatically when this one ends; if it's heading the wrong way, click stop. For example, Zhou asks "Compare last week's performance on Meta and Google Ads." Kumi splits it into two subtasks that fetch at the same time, the work card says "Working on 2 things at once," and once both are back Kumi puts them together.

People only handle the checkpoints and confirmations; the process is left to Kumi (see [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)). So the running interface only does three things: lets you see progress and what's slow, lets you correct course with a sentence at any time (see [Say it, and Kumi makes it](/en/philosophy/say-it/)), and lets you cheaply rephrase and try again once it's done. Editing and resending and regenerating both stay in the conversation as branches without overwriting the original answer, so the conversation asset keeps your whole line of thinking. After reading this, you'll know the difference between each button while running, and how to check when something goes wrong.

:::note[Before you start]
- **Who can use it**: Owners, Editors and Members. Viewers can only watch.
- **Related settings**: how many subtasks Kumi can run at once, and the maximum number of turns and time, are set by the workspace Owner under "Run limits" in **Workspace settings → Kumi assistant → Permissions & execution**.
:::

## The fastest way: talk while it runs

While Kumi is running, you can type in the input box as usual:

> US only. (click **Interject**)

> And include Google Ads while you're at it. (click **Interject**)

> When you're done, also check stock on the silver-gray running shoe. (choose **Ask in the next run**)

> Never mind, stop for now. (click the stop button)

## What Kumi does, what you do

| Stage | Kumi does | You do |
|---|---|---|
| Working | Fetches, calculates and reads files step by step; splits work that can be split into several things done at once | Watch progress, interject when needed |
| Reporting progress | The work card title says what it's doing; the bottom bar shows run time and pending items | — |
| Receiving an interjection | Reads it as soon as the current step finishes and adjusts to your addition | Write your addition clearly |
| Something needs your decision | Stops and shows a confirmation or question card; time spent waiting for you doesn't count toward run time | Handle the card |
| Finishing | Gives the final answer; the work card collapses to "N steps · elapsed time" | If you're not happy, edit and resend or regenerate |

## Three ways to send, plus stop

While Kumi is running, the input box is empty and the bottom right shows the stop button ("Stop the current task now"), with the bottom bar hinting "Type a message to interject or queue it." Once you type something, the button becomes **Interject**, and the **▲** (More send options) menu on its right has three items: **Queue**, **Ask in the next run** and **Stop run**. The difference between the four:

| Method | When it's read | Good for |
|---|---|---|
| Interject (the default; Enter does this too) | As soon as the current step finishes ("Interject: read as soon as the current step finishes") | Adding conditions, correcting direction |
| Queue | After this task wraps up, continuing in the same run | Something to do right after |
| Ask in the next run | After this run has completely finished, starting as a new turn | A separate, independent question |
| Stop run | Interrupts immediately | It's going the wrong way, or you don't want to wait |

- Interjections can be up to 4,000 characters. You can also add attachments while it runs; they're sent with the interjection.
- Interjections, queued messages and next-run messages that haven't been read yet are shown above the input box under "Queued messages to the running agent," each marked "Interject," "Queue" or "Next run"; click **Remove from queue** to withdraw one. Ones already read show "This message has already been read, so it can't be canceled."
- When a confirmation card is waiting for you, queued messages wait until you've handled it ("Once you handle the confirmation above, the queued messages will be picked up.").
- After stopping, the work card says "Not finished: the user stopped the run," and steps already completed and data already fetched are all kept. Write actions already sent aren't undone by stopping.

## Reading the work card and the bottom bar

| What you see | What it means |
|---|---|
| Work card title "Analyzing "Last week's Meta ads"" + "Step 3 · 12s" | The title Kumi gave this job and its progress; with no title it says "Working on it" |
| A thin bar just above the input box, "Fetching from Meta · 3 of 8 parts done · Jump to this step" | Only appears when you've scrolled up and the running step is out of view; click it to scroll back. It disappears when you're back where the step is visible, when the step finishes, when it's waiting for your confirmation, or when the run ends |
| "Fetching data from Meta · 3 of 8 parts done" | Fetching in parts |
| "Thinking it through…," "Thought for 8s" | The thinking process when a thinking level is on |
| "Didn't work, retried," "Didn't work, tried another way" | A step failed and Kumi handled it itself (neutral color; not counted as a failure) |
| "Didn't work" (error color) | A step still not done when the run ended, counted in "N failed" |
| Bottom bar "Running · 1m 05s · 2 waiting for you" (with a task title: "Last week's Meta ads · Step 3 · 12s") | Run time and pending confirmations and questions; click to jump to them |
| "This step is slow. You can do something else meanwhile" | The run continues in the background, and the sidebar marks it when it's done |
| When finished, "8 steps · 1m 20s" | Run time; hover over the time to see "plus 2 min waiting for you" |
| "Hit the limit — summary given" | It reached the maximum number of turns or run time, so Kumi wrote a summary from what it had |

## One job split into several done at once

When a question can be split into several independent pieces (for example, analyzing several platforms separately), Kumi hands them to several temporary subtasks that work at the same time. The work card says "Working on 3 things at once," with one line per piece below.

- At most 6 pieces per split. How many run at once follows **Parallel subtasks** under "Run limits" (by default at most 4 at once, up to 8; choose "Don't parallelize" to do them one at a time).
- When the number running at once is full, the rest say "Queued" and "Starts when its turn comes," and the interface explains "Many tasks were running, so these were done one at a time."
- Subtasks can fetch data, calculate and read materials, and can also start write actions (which show a confirmation card as usual, labeled "From subtask · Meta last week"). Asking you questions, showing cards, saving and publishing, creating automations and rules, and writing memory are done only by Kumi itself.
- Subtasks end once used and don't appear in the Library.

## When it's done: edit and resend, regenerate, branches

Edit and resend:

1. Under one of your messages, click **Edit & resend**.
2. The original text goes into the input box, with "Edit & resend · Original message: …" above it.
3. Edit and send; to back out, click **Cancel**.

Regenerate:

1. In the action row of the last answer, click **Regenerate**.
2. Kumi answers the same question again, with the same answerer; if you can no longer use the agent originally mentioned, it tells you that Kumi will answer instead.

Switching branches: editing and resending and regenerating both create a new branch in the same place, and "‹ 2 / 2 ›" appears next to the message; use **Previous branch** / **Next branch** to switch. The conversation continues from the branch you're currently looking at.

Labels: click **Label** on a message (**Edit label** if it already has one) and write a label to make it easier to find later; leave it empty to clear it.

- The answer's action row also has copy and **Save to Library**; Editors and above also have **Add to eval set** under **⋯**.

## View the run trace

On the conversation page, top right, **⋯ → View run trace** opens "Run trace": the time taken and status of every step in this run (sensitive information hidden). Useful for working out "why is it so slow" or "which step is it stuck on," and you can screenshot it to send to an admin.

## Common situations and limits

- **Too many tasks running at once**: the bottom bar says "Queued · 2 ahead of you," explaining "Too many tasks are running at once. This one starts automatically when one ahead of it finishes. You can do something else meanwhile, or stop it if you don't want to wait."
- **The conversation counts as running while waiting for confirmation**: new messages sent then are queued rather than starting a separate run.
- **Leaving the page doesn't interrupt it**: close the tab or switch to another conversation and the run continues in the background; when you come back, it picks up the display from the current progress.
- **A service update interrupts the run**: the conversation says "A service update interrupted the run. Click "Continue" to pick up where it left off." Click **Continue**. Messages queued for the next run may need to be resent; see the troubleshooting page.
- **Kumi repeats the same action**: Kumi is prompted to try something else; if it still repeats, it stops and says "Kumi kept repeating the same step, so it was stopped."
- **Conversations can't be archived or deleted while running**: the menu says "This conversation is running. Stop the run first."

## If something goes wrong

If a run gets stuck, queued messages weren't sent, or the outcome is unknown, see [Confirmation cards expired, runs stuck, result unknown, queueing](/en/troubleshoot/confirm-runs/).

## Related articles

- [Conversations: a conversation is an asset too](/en/ask/conversations/)
- [Confirmation cards: when Kumi asks you to confirm, how to edit, how to undo](/en/ask/confirm-cards/)
- ["Kumi assistant" settings](/en/team/kumi-settings/)
- [The input box: "+", @, /, thinking level and approval mode](/en/ask/composer/)
