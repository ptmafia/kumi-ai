---
title: Changelog
description: New things Kumi can do, newest first. Each entry marks which kind of asset it involves, says "You can now…" and links to the related articles.
type: reference
audience: both
philosophy: [everything-is-an-asset]
verified: 2026-11-22@c198fe24
---

This page records new things Kumi can do, newest first. Each entry starts by marking which kind of [asset](/en/philosophy/everything-is-an-asset/) it involves (conversations and answers, pages and data tables, ontology, automations, connections, apps, skills, or agents / memory / layout) so you can read only what matters to you. Then it says what you can do now and where to find the details. The "Recently updated" section on the Help Center home page shows the three newest entries.


## 2026-11-24 · Landing page Optimize tab: A/B tests and on-site messaging in one place

**Assets: apps.** The landing page's top bar is now **Publish | Data | Optimize**. You can now see this page's A/B tests (running, draft and ended) and on-site messages (live, draft, stopped) together on the **Optimize** tab and start a new one from each; until the page is connected to Ptengine, one card at the top of the tab shows how far along the three steps you are (publish to your domain → link the domain to a profile → profile starts collecting) with the button for the current step, instead of three places saying it separately. When an A/B test is running or on-site messages are live, a small tag on the **Publish** tab's status bar takes you straight there. Visitors, average time on page, conversion rate and heatmaps are at the top of the **Data** tab. See [Turn ad clicks into results with landing pages](/en/apps/landing-pages/) and [Run an A/B test on a landing page](/en/apps/ab-tests/).

## 2026-11-24 · On-site messaging: say different things to different visitors

**Assets: apps, ontology.** You can now start from a segment, a persona or a single sentence—via **New → On-site message…** in the Library, an ontology segment, a plan's persona card, or a landing page's Publish page—and have AI write a popup or sticky bar delivered on your Kumi landing pages or on pages of your site that have the tracking code. Ptengine decides, as visitors browse, who belongs to the audience and when it appears. Starting, updating and stopping delivery all need your click on a confirmation card, even when Kumi starts them. Not sure? Make it an A/B test (show vs. don't show, or two creatives). The **Data** tab spells out where viewers, click rate, close rate, form submissions and goal rate come from, and AI reads the numbers to suggest changes; results are saved to the ontology as learnings that Kumi finds the next time you plan or propose. Home "Today" suggests an idea card when a featured product runs low or a seasonal theme starts, and creates a draft only when you click **Generate draft**. See [Say different things to different people with on-site messaging](/en/apps/onsite-messaging/).

## 2026-11-23 · A/B tests on landing pages: test first, roll out the winner in one step

**Assets: apps, ontology.** You can now click **New A/B test** on a landing page's Publish page (or **⋯ → New A/B test** in the editor, or **Make an A/B test** on a block data suggestion) to make a version B of the same page that changes only the blocks you want to compare. Once you confirm publishing, Ptengine splits real visitors between the two versions and calculates the win probability against your conversion goal; the panel shows how much more data is needed and roughly how many more days, and you're alerted when there's a winner. If version B wins, click **Roll out version B…** and the page becomes version B while the test in Ptengine stops; if the original wins, keep it. The conclusion goes into your ontology, linked to the page, plan and product, so Kumi finds it the next time you plan, redesign a page or propose a new test. See [Run an A/B test on a landing page](/en/apps/ab-tests/).

## 2026-11-22 · Import Ptengine profiles so the ontology reads site data directly

**Assets: connections, ontology.** You can now go to **New → Import Ptengine profiles…** in the Library, sign in to Ptengine once, and import the profiles (tracked sites) you need as Kumi assets. The ontology connects to the profile's data right away, so questions about visits, sources, landing pages and leads go straight to Ptengine. Who can use the data follows the profile's sharing in Kumi; the connection credentials renew automatically, and if they stop working, the profile's manager reconnects once. See [Import Ptengine profiles](/en/data/ptengine-profiles/).

## 2026-11-22 · Landing pages: SEO & sharing, fonts, code tags, page import

**Assets: apps, pages and files.** You can now fill in search results and the share card under **SEO & sharing** on the landing page publish page (Kumi can write them from the page in one go), run an AI check and apply the fixes, and see in **Page audit** where the page sends requests and how heavy it is. Upload brand fonts or pick Google fonts in the editor's **Font** panel — only the characters you use ship when you publish. Add GTM and ad pixels to a Library folder and every landing page inside picks them up, live, without republishing. And import an old page's HTML, ZIP or URL as an editable landing page. See [Set up SEO & sharing](/en/apps/landing-page-seo/), [Add fonts](/en/apps/landing-page-fonts/), [Add code tags](/en/apps/landing-page-code/) and [Import an existing page](/en/apps/import-page/).

## 2026-11-22 · Image assets, AI images and design guidelines

**Assets: pages and files, apps.** You can now see every image your landing pages, forms and design guidelines use under **Image** in the Library: where it's used, alt text, replace everywhere, trash. Swapping an image in the editor takes the same steps as before; the picker now also offers the Library and **Generate**. Select an image and click **AI image** to generate one (you can include the real product photo) — this needs a model connection with "Image generation" turned on, or Kumi-hosted image generation (billed per image in credits) where the platform offers it. Use **New → Design guidelines…** in the Library with your website or brand book, and Kumi extracts the logo, colors, fonts and tone; new landing pages use it by default and form appearance takes it in one step. See [Manage images](/en/assets/images/), [Generate images with AI](/en/assets/generate-images/) and [Create design guidelines](/en/assets/design-specs/).

## 2026-11-22 · Plans: think it through before you build the page

**Assets: apps, ontology.** You can now create a plan under **Workspace → Built into Kumi → Plans**. Kumi researches online and reads your ontology, drafts personas, competitors, appeal axes and 20 copy lines, and you compare and adopt them. Then outline the sections, draw the wireframe, let a simulated user read it, and **Make a page** — the landing page is built from the wireframe in one go and Kumi runs a first design pass automatically. If the plan changes later, update the same page (undoable); save good brief cards back to the ontology. See [What is a plan](/en/apps/what-are-plans/), [Create a plan](/en/apps/plans/) and [Turn a plan into a landing page](/en/apps/plan-to-page/).

## 2026-10-27 · Follow-ups without waiting again, and new workspaces start on the recommended model

**Assets: conversations and answers, ontology, connections.** Follow-up questions and weekly reports no longer wait for the platform to fetch the day before yesterday and earlier again for 15 minutes (the card still says when the data was fetched). "New customers" and "new-customer repeat rate" no longer page through every old customer in the store, so they come back in seconds instead of being cut off. When a name you say only partly matches (a product name in another language, a campaign from a ranking with "same name · #N"), Kumi either calculates the product it matched and says which one it took, or lists the close ones and asks which you mean, instead of saying it found nothing. In new workspaces Kumi starts on the model marked "Recommended"; when its model is below that level, it says so in one line when you change a definition, analyze a spreadsheet or ask across several levels, and owners can click "Switch model". See [Kumi assistant settings](/en/team/kumi-settings/) and [Numbers are wrong, incomplete, or two people got different results](/en/troubleshoot/answers/).

## 2026-10-27 · Tell us when an answer is wrong, in one click

**Assets: conversations and answers.** You can now click the thumbs-down under any answer (hover text "This answer is wrong"), write what's wrong and send it. The start of the answer and a link to the conversation go to the Kumi team to look into, with no screenshots or emails needed. Viewers can use it too. See [Conversations: a conversation is an asset too](/en/ask/conversations/).

## 2026-10-27 · A reference line on reviews, and pausing again after a restore

**Assets: conversations and answers, ontology.** When someone asks you to review a proposal in "Waiting for you", and your team has written down Strategy & principles that apply to it, Kumi now adds one line of reference ("Retargeting is 70% ($35,000), above the 40% cap; check the split"). It says clearly that it's only a reference and the call is yours. If you restored campaigns a rule had paused and want them paused again, click **Pause campaign again**; it also waits 5 seconds so you can undo. See [Notifications and "Waiting for you"](/en/today/notifications/).

## 2026-10-26 · Everything that needs your call on one page: "Waiting for you"

**Assets: conversations and answers, automations, ontology.** When you click "Waiting for you" in the sidebar, it now opens one page. Confirmations and questions waiting for your go-ahead in conversations, actions prepared by automated rules, reviews you're asked to give and access requests from members sit at the top under "Holding things up", with anything still spending money first; stopped automations, uncertified metric definitions and ontology changes to review sit below under "When you have time". Each item says what Kumi recommends and why, and the primary button is the recommended action; platform actions such as pausing ads wait 5 seconds so you can undo, and can be restored after they run. The top line of Home "Today" tells you how many there are and which is most urgent; ask "What do I need to decide right now?" in any conversation and the same list appears under the answer. See [Notifications and "Waiting for you"](/en/today/notifications/).

## 2026-10-25 · "See why" follows up with the same numbers as Home

**Assets: automations and Home "Today".** When you click "See why" on a metric-anomaly item in Home "Today", the message sent to Kumi now carries the numbers from the alert: yesterday's value, the average of the previous 7 days, which days were compared and how much it changed. The follow-up and the alert use the same numbers and the same period, so Home won't say "down 16%" while the conversation calculates something else. See [No need to ask: proactive "Today" and automations](/en/philosophy/proactive/) and [Home "Today"](/en/today/today/).

## 2026-10-25 · Campaign names no longer go missing when grouping by campaign

**Assets: ontology.** When you ask for numbers grouped by campaign (for example "spend per campaign last month"), Kumi now gets every campaign's name even when there are more than 50 campaigns, so older campaigns no longer show up as IDs. When the platform can't return a name, Kumi uses the campaign name that comes with the spend data. See [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/).

## 2026-10-24 · Get an answer the first time you open Kumi

**Assets: conversations and answers, connections, ontology.** The first time you open Kumi, you can now connect a platform right inside the "Get started with Kumi" conversation, get your first answer calculated from your own data on the spot, and decide whether to have what needs attention put in Home "Today" every morning. Colleagues who are invited in see the team's definitions and a few common questions first. See [5 minutes: from "Get started with Kumi" to your first answer](/en/start/first-answer/), [After you're invited to a team](/en/start/invited/) and [Answer first, build later](/en/philosophy/answer-first/).

## 2026-10-24 · Change the sidebar and Home "Today" with one sentence

**Assets: layout.** You can now tell Kumi "I check automations every day, put it back in the sidebar; show what's waiting for me first on Home." Confirm the before/after card and it takes effect immediately; you can undo at any time or restore the team default. Your layout is stored in the Library, where you can compare it, roll back to a version, or copy a colleague's with "Use this layout." Owners can maintain the team's default layout. In Home "Today", "Waiting on you" and "Connections to re-authorize" can be reordered but not removed. See [Your layout is an asset too: adjust the sidebar and "Today"](/en/ui/ui-config/).

## 2026-10-24 · A cleaner sidebar: build-related entries move into "Workspace"

**Assets: layout.** The sidebar now holds only what you use every day: New conversation, Search, Waiting for you (only when something is waiting) and your conversation list. Ontology, Library, Automations, Connections, plus pinned apps and All apps, move into the "Workspace" menu at the bottom of the sidebar. ⌘K can also open apps by name. See [Getting around Kumi: the sidebar, the Workspace menu, ⌘K search and the account menu](/en/start/interface/).

## 2026-10-24 · The Help Center launches

You can now look up how to use Kumi and read the developer docs here, in Simplified Chinese, English and Japanese. Every article has a Markdown version, and the site index is at [/llms.txt](/llms.txt) so AI assistants can read it. See [A help site agents can read](/en/dev/agent-readable/).

## 2026-10-23 · Skills can bring their own keys

**Assets: skills.** When a skill's scripts need to call external APIs such as exchange rates or shipping, authors can now declare the environment variables they need in `SKILL.md`. The values are filled in under "Environment variables" in the skill's details: the Owner fills in the ones shared across the workspace, and each person can also fill in their own. They're passed to the script only while that skill's script runs, and the first use asks you to confirm. If one is missing, a "Set value" button appears right under the answer. See [Use and upload skills, and fill in environment variables](/en/skills/use-skills/).

## 2026-10-20 · When Kumi can read but not change, it tells you the missing step

**Assets: connections.** When you ask Kumi to pause ads or change a budget and that platform is only connected with read access, the answer now always says ""Meta Ads" is read-only for now, so this can't be done yet: …" with a "Turn on write access" button next to it, so you don't have to hunt for the setting. See [Turn on write access: let Kumi pause ads and change budgets](/en/data/write-permissions/).

## 2026-10-19 · "Take a look" in "Today" no longer recalculates

**Assets: automations and Home "Today".** When you click "Take a look" on a goal-progress item in Home "Today", Kumi now answers with the same progress shown on Home instead of recalculating from scratch, so the numbers match Home and you don't have to wait as long. See [Home "Today"](/en/today/today/).
