---
title: Run an A/B test on a landing page
description: Test a change before you commit to it — make a version B of the same landing page, let Ptengine split real visitors between the two and pick a winner against your conversion goal, roll out the winner in one step, and keep the conclusion for future plans and redesigns.
type: how-to
audience: human
assets: [app, ontology]
capabilities: [P18]
philosophy: [one-gate, assets-as-context, everything-is-an-asset]
roles: [owner, editor]
verified: 2026-11-23@83a6efa3
---

By the end of this article you can run an A/B test on your own landing page: make a version B of the same page, send part of your real visitors to the original and part to B, find out which one brings more sign-ups or orders, and make the winner the page itself. Say the hero of "CICA Repair Serum · Trial" has always read "¥99 for a 7-day trial — this week only", and someone in planning suggests "7 days of calm, made for sensitive skin". Nobody is sure. Instead of arguing, make a version B that only changes the hero and adds a "Customer voices" block, and publish it to half your visitors. Nine days later the panel says "Version B won · win probability 97% · conversion rate +33%". You click **Roll out version B…** and the page becomes version B. The conclusion also goes into your ontology, so the next time someone plans a CICA page, Kumi tells them up front: "The trust angle in the hero was tested and won."

Why it works this way: version B isn't a separate page but a revision branch of the same page — the address, the data and the page in your ontology stay together, and rolling out simply writes B as the page's next version (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)). Ptengine does the split and the win probability; it already collects data on your site, and its math matches Ptengine's own reports. Every step that affects real visitors — publishing, changing traffic, stopping, rolling out, keeping the original — happens only after you confirm on a card, even when Kumi starts it (see [Everything with consequences goes through one gate](/en/philosophy/one-gate/)). And the result doesn't sit in a report: it goes back into your team's context, where future plans and redesigns use it (see [Assets are context](/en/philosophy/assets-as-context/)).

:::note[Before you start]
- **Who can do this**: **Editors** and above who can edit the landing page. Publishing, changing traffic, stopping and rolling out also need edit access to the Ptengine profile behind the page's domain. People who can only view the page can see the test and its results but can't change them.
- **The page must be on your own domain**: the page is already [published to your domain](/en/apps/custom-domains/), the domain belongs to a Ptengine profile, and the profile is connected (see [Import Ptengine profiles](/en/data/ptengine-profiles/)). Pages on a Kumi address can't be A/B tested, because Ptengine does the split in your visitors' browsers on your site.
- **The profile's Ptengine plan includes A/B tests.**
- **One test per page at a time**: start the next one after the current test has ended (rolled out, original kept, or stopped) or been deleted.
:::

## The fastest way: say it in a conversation

In the AI panel on the right of the landing page editor, or in the page's build conversation:

> Change the hero to "7 days of calm, made for sensitive skin" and make it an A/B test.

> Write a test name and hypothesis for this A/B test.

> Did version B win? Should we roll it out?

Kumi creates the test, edits version B and writes the hypothesis right away (none of that affects visitors, and it can be undone). When it's time to publish, change traffic, stop, roll out or keep the original, a confirmation card appears in the conversation explaining what will happen, and nothing happens until you click it — even if you turned off confirmations in the **Kumi assistant** settings, these cards are never approved automatically.

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Checks whether the page can be tested; if not, says why and offers the button for the next step | Follow the prompt: publish to your domain, pick a profile or upgrade the plan |
| Copies the live version into version B; edits B as you ask or from a block data suggestion | Decide what to test; edit B in the editor or the conversation |
| Writes the test name and hypothesis from the changes and picks the page's conversion goal | Take a look and adjust if needed |
| Publishes: redeploys the page, creates the test in Ptengine, verifies it, binds the goal, publishes | Click **Publish test** on the confirmation card |
| Fetches both versions' results every hour, judges the winner by strict criteria, and alerts you when there is one | Decide whether to roll out, keep the original or stop |
| Rolls out: writes B as the page's new version, republishes, stops the test in Ptengine, writes the conclusion to the ontology | Click **Roll out version B** on the confirmation card |

## Step by step

### 1. Create: three entry points, one test

- **Optimize tab**: the **Optimize** tab in the landing page's top bar (next to **Publish** and **Data**) has **A/B test**, which says "Test a change before you commit…" along with which profile and address the test will use. Click **New A/B test** at the top right. If the page isn't connected to Ptengine yet, the **Connect Ptengine first** card at the top of the tab says which step is missing and gives you its button.
- **Editor**: in the top bar, **⋯ → New A/B test**.
- **Block data suggestions**: every suggestion on the card the AI writes from your [section data](/en/apps/block-data/) has **Make an A/B test**. When you're not sure whether to adopt a suggestion outright, use it to create a test: version B already contains the suggested change, and the test name and hypothesis come from the suggestion.

If the page isn't ready, the entry point is still there with a line explaining why. Clicking it opens a dialog whose title says exactly what's in the way (for example "Publish the page to your domain first", "This profile can't publish A/B tests yet", "The profile needs to be reconnected"), with the button that fixes it: **Publish to my domain**, **Upgrade in Ptengine**, **Check again** and so on. If it isn't something you can fix, the dialog says who can.

If the original's draft has unpublished changes, Kumi asks first: the test compares against the live version, and unpublished changes in the draft won't be part of it. Choose **Publish original first** or **Create from live version**.

Once created, you land in version B in the editor, with the message "New A/B test created. Version B is a copy of the live version" and an **Undo** button.

### 2. Edit version B

The editor's top bar gets an **Original | Version B** switch (you can also switch with the keyboard). Above version B a line reads "Editing version B: change only the blocks you want to test. Unchanged blocks are the same in both versions. SEO, code tags, fonts and the theme are shared, so change them in the original."

- In version B you can change a block's content, add blocks, delete blocks and move blocks. Changed blocks are marked **Changed in B** in the layers panel and on the canvas, deleted blocks are listed at the end of the layers panel, and the switch says "Version B · N changes".
- Select a changed block and the floating toolbar offers **Compare with live** (shows the live block on the canvas for a moment without changing version B) and **Revert to live version** (⌘Z undoes it).
- In version B, the AI panel only changes version B, and your messages are marked "In version B". What you say in the original only changes the original.
- Editing version B doesn't affect visitors: until you publish the test, visitors only see the original.

Keep a test to one or two things you want to prove (the hero's angle, button text, a block of evidence). The more you change, the harder it is to tell which change made the difference.

### 3. Test settings

Version B's top bar has **Test settings**, which opens a drawer on the right (changes save automatically while the test is a draft):

| Setting | What it means | Default |
|---|---|---|
| **Test name** / **Hypothesis** | What you're testing and why you think B will do better. **Let AI write** writes them from version B's changes | Prefilled by AI from the changes; editable |
| **Traffic split** | How visitors are split between the original and version B; always adds up to 100% | 50 / 50 |
| **Conversion goal** | What counts as "better": a form submission or a click on a button on the page, or an existing Ptengine conversion goal in the profile | The page's conversion goal |
| **Winner criteria** | Minimum conversions per version, minimum days, and the win probability to reach — all must be met to call a winner | 100, 7 days, 95% |
| **Anti-flicker** | Hides the moment where a visitor sees the original before it switches to version B | On |
| **Target** | All visitors — A/B tests don't target segments | Read-only |

Showing different content to different segments (for example only to new customers) is on-site targeting, not an A/B test, so there's no audience picker here.

If the profile is on Ptengine's list for the new A/B tests, the test uses Ptengine's new version, where **Win probability of** and **Run for at least** are fixed by Ptengine at 95% and 7 days. Those two fields are read-only in the drawer, with a note that the new version's thresholds are fixed by Ptengine; **Conversions per version, at least** can still be changed.

At the bottom of the drawer is the **Pre-publish check**. Items under "Blocks publishing" (version B has no changes, no conversion goal yet, traffic doesn't add up to 100%, the profile needs reconnecting, the profile can't publish) keep **Publish test…** disabled until they're fixed, and each has a button that takes you there. Items under "Reminder" (such as no hypothesis yet) don't block publishing.

### 4. Publish the test

Click **Publish test…** and a confirmation card spells out:

- The page will be republished once with what both versions need — extra styles, images and component scripts for version B. Visitors still see the original first, and Ptengine swaps in version B in the browser.
- Which Ptengine profile the A/B test is published in, and how real visitors (all visitors) are split between the two versions.
- Which blocks version B changes, in plain words ("Hero: ¥99 for a 7-day trial → 7 days of calm, made for sensitive skin").
- Which Ptengine goal the conversion goal maps to. If it isn't mapped yet, you can **Choose an existing conversion goal…** right on the card.

After you click **Publish test**, Kumi works through six steps in the background, ticking each one off: redeploy the page with both versions → generate version B's changes → create the test draft in Ptengine → verify the changes in Ptengine → bind the conversion goal → publish to real visitors. You can leave the page; you'll be told when it's done. A published test usually takes effect within a few minutes.

If a step fails, Kumi stops there, explains why and notes that the page still shows the original, with two choices: **Retry** (continue from that step — finished steps aren't redone) or **Discard publish** (delete the draft in Ptengine, restore the page to the original only and return the test to draft; you can publish again later). A half-published test is never left behind.

### 5. While the test runs: results and traffic

**A/B test** on the **Optimize** tab and the test's asset details show the same panel (while the test runs, the status bar at the top of the **Publish** tab also shows an **A/B test running** tag that brings you here):

- **Results for both versions**: visitors who saw it, conversions, conversion rate, uplift and win probability. Until there's enough data, uplift and win probability show "—", with how many more visitors and conversions each version needs.
- **Winner criteria**: a progress bar for days, visitors per version, conversions per version and win probability. All must be met to call a winner; until then, an estimate of how many more days it will take.
- **Block results**: each block's exit rate in both versions, with the biggest difference spelled out ("Version B's hero has an exit rate 9 points lower") to help you see why one won.
- **Change traffic…**: drag the slider to a new split and confirm.
- **Stop test…**: visitors see only the original; you can also **Record a conclusion: no winner**.
- **View version B on your site**: opens version B on your live page in a new tab. Only you see it, and the visitor split isn't affected.
- **Open report in Ptengine**: see the same test in Ptengine. 4.0 tests always have this button; tests on the new version don't — Ptengine's current interface can't show them yet. It will be added once Ptengine opens that up.
- **Updated** time and refresh: the panel reads results straight from Ptengine and is at most 10 minutes old when you open it; refresh fetches the latest (once a minute). The daily results in your ontology sync every hour.

Once a winner is found, the person who created the test gets a notification, "A/B test found a winner", with **Roll out version B** right on it (or **Keep the original and end** when the original wins). The alert is an ordinary automated rule in your ontology and, like other rules, is checked once a day (9:00 by default, in the ontology's time zone), so the notification arrives by the next morning at the latest. **Manage alert** on the panel lets you change the check time or turn it off. Each test is only alerted once.

While the test runs, you can still edit and publish the original as usual:

- **Blocks in the test are locked in both versions**: blocks that version B changed, added, deleted or moved are marked "In test · editable after you stop or roll out" in the original. If you change one, the edit is undone on the spot with an explanation — changing it would mean the two versions no longer compare the same thing.
- **Other blocks can be edited as usual**; when you publish a new version, both versions update and the test carries on. The panel records "Original published during test" to remind you that data before and after isn't fully comparable.
- While the test runs, you can't change the page's address or unpublish it; the Publish page says why.

### 6. Wrap up: roll out, keep the original, or stop

| Outcome | When | What happens |
|---|---|---|
| **Roll out version B…** | Version B won | Version B is written as the page's new version and republished (visitors get B's page directly — no swapping in the browser, no flicker) → all visitors are shown B first → wait for the new page to take effect everywhere (about 5 minutes) → the test in Ptengine is stopped → the conclusion is written to the ontology |
| **Keep the original and end…** | The original won, or you decide not to change | The test in Ptengine is stopped → the page goes back to the original only → the conclusion is written to the ontology |
| **Stop test…** | No clear difference and you don't want to wait | Stops serving → the page goes back to the original only; optionally record "No winner" |

You can also wrap up before a winner is found: the panel says "You can also wrap up now:".

Rolling out and keeping the original both run step by step in the background. If a step fails, Kumi stops, explains why and what the page looks like right now, and offers **Retry**, plus, depending on the situation:

- **Skip the wait and continue**: for when Kumi can't read the new page on your site and never sees it take effect. The confirmation spells out the consequence: visitors who still get the old page see the original until their cache updates (usually a few minutes).
- **Abandon rollout…**: for when the page hasn't switched to version B yet. The test goes back to running, the version B just written into the draft is undone, and you can roll out again later.

After rolling out, the panel says "Rolled out: the page is now version B (version N)…" with **Undo rollout…**. Undoing republishes the original; the test doesn't start again and the conclusion stays. If the page has been published again since the rollout, or a new test has started on the same page, it can't be undone here (the reason is shown) — to go back to the original, pick that version in the Publish page's versions and publish it again.

### 7. Delete a test

An ended test has **Delete test…** at the bottom of its asset details (you need to own the landing page or the workspace). Deleting can't be undone and also removes the record in Ptengine and the conclusion in your ontology (the Ptengine record is deleted in the background and retried automatically if it can't be deleted right away). A test that's still running must be stopped or rolled out first.

In the Library, A/B tests sit alongside your other assets: set **Type** to **A/B test** to see only them, with each row showing its status (Draft, Running, Rolled out…). Tests that aren't running can be moved to the Trash and restored (unless the page has another test by then); running tests, and landing pages with a running test, can't go to the Trash. Who can see an A/B test follows its landing page: anyone who can see the page can see the test, so to let someone see it, share the landing page.

## Where the conclusion goes

Every ended test leaves a one-line conclusion, for example "“CICA Repair Serum · Trial” hero: price angle → trust angle (changed the hero and customer voices) — version B won, win probability 97%, conversion rate +33%", linked to the page, the plan it came from and the plan's product:

- Your **ontology** has "A/B test", "Test version" and "Daily test results", with daily results, conclusions, win probability and uplift, so you can ask "Which A/B tests won last month?"
- **Future plans**: before choosing an angle, Kumi checks what was tested for the same product and says so in its proposal ("The trust angle in the hero was tested; version B won").
- **The landing page AI**: when redesigning or proposing a new test, it first looks at the page's earlier tests and doesn't repeat a direction that already has a conclusion.
- Tests stopped with "No winner" are found too: "this change made no difference" is a useful conclusion.

People who can't see the landing page can't find its test conclusions either, and deleting a test removes its conclusion.

## How it relates to Ptengine

- The A/B test is created in the Ptengine profile behind the page's domain, and Ptengine splits the traffic and calculates the win probability. In Ptengine you'll find an A/B test record with the same name as your test in Kumi.
- Profiles on Ptengine's list for the new A/B tests use the new version; all others use Ptengine 4.0 A/B tests. This is decided when the test is created and doesn't change. Both look and are judged the same way in Kumi.
- Kumi's winner criteria are stricter than win probability alone: each version needs at least 100 visitors, at least the set number of conversions and the set number of days, plus the win probability threshold, before a winner is called. Ptengine's own reports follow its rules; the Kumi panel doesn't compare against them item by item.
- After a rollout, the test in Ptengine is stopped and the page itself is the winning version — it no longer depends on swapping content in the browser, which is better for loading speed and search engines.
- Page views count toward the profile's monthly PV quota, as usual.

## FAQ

<details><summary>"New A/B test" says "Publish the page to your domain first"?</summary>

Ptengine splits the traffic in your visitors' browsers on your own site, so A/B tests only run on your own domain. Click **Publish to my domain** in the dialog, pick your domain in the address row and publish once, then come back. If you haven't connected a domain yet, add one in the Library first; see [Publish landing pages on your own domain](/en/apps/custom-domains/).
</details>

<details><summary>It says "This profile can't publish A/B tests yet"?</summary>

The dialog gives the exact reason. If the profile's Ptengine plan doesn't include A/B tests, click **Upgrade in Ptengine**, then **Check again** after upgrading. If the profile is on Ptengine's new-version list but hasn't turned on the new analytics, turn it on in Ptengine and check again. If it says Ptengine hasn't enabled A/B test publishing for the profile, contact your Ptengine account manager.
</details>

<details><summary>Can't change SEO, fonts or code tags in version B?</summary>

Those are shared by both versions — change them in the original and both versions change. A/B tests only compare the blocks on the page.
</details>

<details><summary>Can't edit the original's hero while the test runs?</summary>

The hero is in the test (version B changed it), so it's locked in both versions and marked "In test · editable after you stop or roll out". Other blocks can be edited and published as usual. To change a block in the test, wrap up the test first.
</details>

<details><summary>The original published a new version and version B asks to "Align to new live version"?</summary>

While the test was still a draft, the original published a new version, but version B was copied from the old one. Click **Align to new live version**: blocks without conflicts follow automatically; where both sides changed the same block, you choose block by block whether to keep version B's or use the live one. You can undo it afterwards.
</details>

<details><summary>Publishing stopped at a step?</summary>

The panel shows which step and why, and the page still shows the original. Usually Ptengine didn't respond for a moment — click **Retry** to continue from that step. If it says the profile needs reconnecting, reconnect it first, then retry. If you no longer want to publish, click **Discard publish**.
</details>

<details><summary>The rollout is stuck at "Wait for the new page to take effect everywhere"?</summary>

Kumi needs to read the new page on your site before it continues. If your site is temporarily unreachable, or Kumi can't access it, the rollout stops here and offers **Skip the wait and continue**: after you confirm, it goes on to stop the test in Ptengine, and the few visitors who still get the old page see the original for a few minutes.
</details>

<details><summary>Undoing the rollout says the page was published again?</summary>

The page has published a new version since the rollout, and undoing would replace those changes too, so it can't be undone here. In the Publish page's versions, pick the version from before the rollout and publish it again.
</details>

<details><summary>Why is "Open report in Ptengine" missing?</summary>

Tests on the new version can't be viewed in Ptengine's current interface yet (that part of the new interface is only open inside Ptengine), so the button would lead to a page that won't open — Kumi doesn't show it. The results in the Kumi panel are just as complete; the button will be added once Ptengine opens it up.
</details>

<details><summary>Why can't I change the win probability and days for a new-version test?</summary>

For the new version of A/B tests, Ptengine fixes these at 95% and 7 days. Kumi judges by the same thresholds, so it matches Ptengine's report. You can still change the minimum conversions per version.
</details>

## Related articles
- [Turn ad clicks into results with landing pages](/en/apps/landing-pages/)
- [Import Ptengine profiles](/en/data/ptengine-profiles/)
- [Turn a plan into a landing page](/en/apps/plan-to-page/)
- [Confirmation cards](/en/ask/confirm-cards/)
