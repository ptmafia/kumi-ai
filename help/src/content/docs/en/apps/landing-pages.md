---
title: Turn ad clicks into results with landing pages
description: Describe the product, the hook and the audience; Kumi proposes a structure for you to confirm, builds the page block by block in the editor, and after publishing records opens, clicks and submissions daily in the ontology.
type: how-to
audience: human
assets: [app, ontology]
capabilities: [P11, P13, P14, P15, P16, P17, P18, P19, P20]
philosophy: [say-it, you-decide, everything-is-an-asset, assets-as-context]
roles: [owner, editor]
verified: 2026-11-22@c198fe24
---

By the end of this article you'll have a live landing page for your ads — say, a "CICA Repair Serum Singles' Day coupon page". Clicks from social and Meta ads land on it, the hero makes the ¥50-off-first-order offer clear, every button carries a tracking name, and a Kumi form on the page collects leads. From then on, daily opens, CTA clicks and form submissions are recorded under Data and in the ontology — so Today can tell you "this page's submit rate yesterday was 30% lower than last week".

Why not pick a template and fill in boxes? Because what you know is what you're promoting, to whom, and what you want visitors to do. Kumi brings a playbook for ad landing pages (which blocks, how many for cold versus warm traffic, how the copy builds the case), proposes a structure for your product and audience, and once you confirm it writes the page block by block. You make the calls it can't: is the structure right, does the copy sound like your brand, is it ready to go live (see [Say it and Kumi builds it](/en/philosophy/say-it/) and [You only handle the checkpoints](/en/philosophy/you-decide/)). Landing pages and the components inside them are assets you can keep editing, share and reuse on the next page (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)).

:::note[Before you start]
- **Who can do this**: Owners and editors can create, edit and publish; everyone else can only view.
- **You need**: Landing pages turned on for the workspace (the built-in modules under **Workspace settings → Kumi assistant**; on by default). Creating from a sentence and AI edits need a model Kumi can use. Rebuilding from Figma needs a Figma personal access token (read-only); Kumi walks you through connecting it in the conversation.
- If the workspace has [design guidelines](/en/assets/design-specs/), new pages use the most recent set by default (colors, fonts, logo); if the ontology holds context such as your brand and products, Kumi uses it for selling points and tone.
- To settle who it's for, what to say and why first, start with a [plan](/en/apps/what-are-plans/) — making a page from it builds the whole page from the wireframe.
:::

## The fastest way: say it in a conversation

In the home composer, click **+ → Create → New landing page**, then say what you're promoting, to whom, and what visitors should do:

> Promote our CICA Repair Serum 30 ml for Singles' Day: ¥50 off the first order, for women 25–35 with sensitive skin, traffic from social and Meta ads, goal is to claim the coupon and order.

> Make a members' day page: existing members get double points on November 25; get them to sign in to the mini-program to claim it; goal is repeat purchases.

> Build a landing page from this Figma file: https://www.figma.com/design/… (all buttons jump to the form on the page)

A typical exchange:

> **You**: Promote our CICA Repair Serum 30 ml for Singles' Day…
>
> **Kumi**: (a question card to confirm the plan) shows the page structure and headline direction: hero offer and coupon, sensitive-skin needs, product, ingredients and evidence, how to use, reviews, offer rules, FAQ, claim and order; colors pale green and off-white. You can edit that text directly and add the coupon link, the offer rules and the page language.
>
> **You**: Click **Submit**.
>
> **Kumi**: A "Landing page created" card with **Open editor**. Open it to watch the page grow block by block; at the end Kumi tells you what's still missing (for example "the hero image is a placeholder and blocks publishing", "the coupon button has no link yet").

## What Kumi does, what you do

| Step | Kumi does | You do |
|---|---|---|
| Structure | Decides how many blocks, in what order, the headline direction and colors from industry, traffic temperature and goal | Confirm, or edit the structure text |
| Build | Writes the page block by block for desktop and mobile; leaves clearly described placeholders when it has no images | Watch it grow; stop at any time |
| Edit | Changes copy, swaps blocks and adjusts styles from the editor's right panel | Say what to change, or edit by hand |
| Publish | Builds the final page, checks blockers, shows a confirmation card (address and what changed) | Click **Publish** |
| Results | Records opens, clicks on tracked buttons and Kumi form submissions, totals them daily and writes them to the ontology | Watch the submit rate, decide what to change |

## The editor

Click **Open editor** (or go to **Workspace → Built into Kumi → Landing pages** and click a row).

- **Canvas**: desktop (1920) and mobile (375) frames side by side; a change applies to both unless that style is split per device, and the editor tells you which one you're editing. Clicking an element shows a floating toolbar (text, style, animation, click action, settings, and under "⋯" move up/down, group, save to component library, duplicate, delete); you can edit text right on the canvas.
- **Left panel**: **Layers** (block › container › element tree), **Components** (below), **Font** (upload brand fonts, pick Google fonts, fix missing fonts — see [Add fonts](/en/apps/landing-page-fonts/)), **Code** (code tags inherited from folders, this page's code, page source — see [Add code tags](/en/apps/landing-page-code/)).
- **Top bar**: undo / redo, **Insert** (heading, text, button, image, container, block, shape, component), desktop / mobile, **Page check**, preview, **Version** (**Save version**, preview any version, go back to one), data, **Publish…**. Changes save automatically.
- **Inspector**: for the selected element — style, animation (entrance, emphasis, loop, hover), click action (link, a spot on the page, email, phone) and settings.
- **Images**: select an image and click **Replace image**; the picker's first screen is upload and paste-an-address, with Library images below. Uploads are compressed and saved as image assets (see [Manage images](/en/assets/images/)). No suitable image? Click **AI image** to generate one (see [Generate images with AI](/en/assets/generate-images/)).
- **Design guidelines**: a row at the top of the AI panel shows the guidelines this page uses; **Apply design guidelines…** writes their colors and fonts into the page, and if the guidelines change later you'll see **Apply latest** (see [Create design guidelines](/en/assets/design-specs/)).

**Page check** covers three things: CTAs (where each button goes; mark them all on the canvas at once), forms, and tracking (tracking names decide how clicks are counted under Data; **Name tracking with AI** names them all at once). Issues that block publishing (placeholder images, missing images, unpublished forms, missing components and so on) appear in the top bar as a count such as "2 blocking publish". Imported pages also get a "Not restored on import" section, which doesn't block publishing.

## Let the AI edit in the editor

The AI panel on the right is this landing page's Kumi conversation — the same one you started on the home page:

> Make the hero headline shorter and punchier, and highlight "¥50 off your first order".

> Add a reviews block after the ingredients, with 3 placeholders for now.

> Switch the whole page to a warm red palette and make the buttons rounder.

Changes appear on the canvas right away, each with a one-line note, and ⌘Z undoes them. While the AI is working the canvas is view-only and you can stop it at any time. Unsaved manual edits are saved before your message goes out.

**Improve from live data**: once the page is published to your domain and section data is connected, turn on **Section data** in the top bar (shortcut D). Each section's impression rate, average time and exit rate appear next to the canvas, and sections where visitors clearly leave or barely stay are flagged in red. **Suggest changes from section data** above the AI panel's input has the AI read these numbers and give 2–3 changes with evidence; **Preview** them on the canvas, **Apply** one as a change you can undo, or **Make an A/B test** when you're not sure. How to read the numbers and use the suggestions: [Improve landing pages with section data](/en/apps/block-data/).

## Components: save once, reuse on other pages

A block that works well (a "trust badge strip", a "Singles' Day first-order hero") can be saved as a component: select it on the canvas, then in the left panel choose **Components → Save selection to component library**, name it and **Save**. It becomes a "Component" asset in the Library, private by default; share it with the workspace and colleagues can use it too. You can also say "save the hero as a component".

On another landing page, click it under **Components → Component library** to insert it. The component's page lists which landing pages use it. Editing a component never silently changes pages that are already live — republish a page to pick up the new version.

The **Built-in** section also has **Kumi form**: put a Kumi form on the page and submissions go into the form and the ontology as usual (publish the form first). There are also tabs, carousel, common questions, on-page form and countdown.

## Publish

Click **Publish…** in the editor, or say "publish it" in the conversation — Kumi shows a confirmation card with the address and what changed in this version, and nothing happens until you click **Publish**; afterwards Kumi gives you the page address. If something blocks publishing, there's no card: Kumi lists the problems first (for example "replace the hero placeholder"), and you can let it fix them or fix them yourself.

The top of the publish page shows publishing status (which version is live, whether the draft differs, **Open page**, **Take offline**, **Publish a new version**; when an A/B test is running or on-site messages are live, a small tag there takes you to the **Optimize** tab), with three tabs below:

- **Address & versions** (the items below);
- **SEO & sharing**: the title, description, keywords, favicon and share card for search results, plus the AI check and one-click fix — see [Set up landing page SEO and sharing](/en/apps/landing-page-seo/);
- **Page audit**: where the page sends requests, which scripts it references, and how heavy it is.

**Address & versions** has:
- **Address**: one address for desktop and mobile. By default it's a Kumi address (its own site when app publishing is set up for the workspace, otherwise hosted by Kumi) — nothing to choose, just click **Publish**. Once you've connected your own domain, the address becomes one row, `[domain ▾] / [path]`, and the last item in the list, **Add domain…**, adds one on the spot. Before **Publish to new address** moves a live page, Kumi tells you whether the old address redirects or stops working. Why to use your own domain, how to set up DNS, what happens to old addresses, and redirects and 404 pages for a domain: [Publish landing pages on your own domain](/en/apps/custom-domains/). If connecting gets stuck, see [Domain won't connect, certificate not issued, profile can't be deleted](/en/troubleshoot/domains/).
- **Change the address in chat**: while building you can also just tell Kumi "publish to lp.brand.com/spring" or "stop using our domain, move it back to the Kumi address". The confirmation card's title shows the target address and says what happens to the old one: moving back to the Kumi address takes the old address on your domain offline (visitors get a 404), and the tracking code is no longer added automatically.
- **Pre-publish check**: the same checks as Page check in the editor.
- **Versions**: recent versions; you can switch the live page to any of them.
- **Plan information**: only on pages made from a plan — persona, product, channel, goal and core value proposition, with **Open plan** (see [Turn a plan into a landing page](/en/apps/plan-to-page/)).
- **This page in the ontology**: after publishing, the page and its daily numbers go into the ontology, including its address, its domain and which site (Ptengine profile) its traffic counts toward. When the domain moves to another profile or the profile is renamed, the ontology follows; when the page goes offline or leaves your domain, those fields are cleared; add a **Conversion goal** (for example "claim a trial = submit the form"). Once the page's section data is connected, a **Section metrics: N sections connected** row appears: each section's impression rate, average time, exit rate and comparison with the previous version are in the ontology's "Landing page section", so you can ask "which section of this page loses the most people" right away; **Create a reminder** writes "remind me when any section of this page has an exit rate 10+ points higher than the previous version and at least 100 views" into the home input, and once you send and confirm it, it becomes an automated rule whose reminders show up in Today; **View in ontology** lists only this page's sections. When the ontology already has ads pointing at this address, an **Ad landing page match** row appears.
- **Other outputs**: **Download ZIP to self-host** (put it on your own server; opens, clicks and submissions are still recorded under Data) and **Copy the built page to assets** (a page asset you can @-mention in conversations and share).
## See the results

Open the **Data** tab in the landing page's top bar (next to **Publish** and **Optimize**), or ask "what's this landing page's submit rate over the last 7 days?".

- **Ptengine analytics** (at the top): once the page is on a domain assigned to a Ptengine profile, tracking starts automatically (the tracking code and section setup are done when you publish — nothing extra to click). This section says where things stand and what to click next: **Publish to my domain** while the page is still on a Kumi address (switches to the **Publish** tab, scrolls the address row into view and opens the domain list); **Choose a profile** when the domain has no profile; buttons to register the domain in Ptengine, enable the new analytics or reconnect the profile when that is what is needed; when Ptengine already has someone else's sections for this address, **Take over** (asks first, replaces them entirely) or **Keep** (leave it as is and see page-level numbers only; everyone on the team sees the same decision, Kumi doesn't write while it's kept; to switch to Kumi's sections, delete the existing setup in Ptengine and click **Take over instead**, or just take over. Not sure? Click **View in the section heatmap** to see the existing sections first); when the section setup wasn't written, the reason and **Retry**. If a step needs access you don't have, it says who to ask. Once data comes in you see **Visitors**, **Avg. time on page** and **Conversion rate** since the current version went live (conversion uses a Ptengine conversion goal — by default the one named kumi_form_submit, i.e. Kumi form submissions; if the profile doesn't have it yet, this says so and links to **Create in Ptengine**. Anyone with edit access can pick another goal, and then everyone, including the editor's section data layer, uses it. This is separate from the conversion goal sentence under "This page in the ontology"), plus **See section data in the editor** (opens the editor with the section data layer on; see [Improve landing pages with section data](/en/apps/block-data/)) and **Open heatmap** (pick PC or mobile to open your page in a new tab with section and click heatmaps overlaid, covering the time since this version went live. Opening it creates a share link: anyone who has the link can see this page's heatmap, and the link can't be revoked for now, so it requires edit access to the page. The menu also has **Open profile in Ptengine**. Until this is turned on, the button is **Open in Ptengine** and goes to the profile home). Visits count toward the profile's monthly PV quota. Until the page is connected to Ptengine, this is the same **Connect Ptengine first** card as on the **Optimize** tab (see the next section); it doesn't appear until the page has been published once.
- **What Kumi records itself**: Opens, CTA clicks (by tracking name), form submissions (by form) and submit rate per day, split by the workspace time zone. The numbers are also written to the ontology as "Landing page" and "Landing page daily stats", so you can set a rule like "alert me when the submit rate drops sharply".

## Make this page convert better (Optimize)

The **Optimize** tab in the landing page's top bar holds the two things that make this page convert better: **A/B test** and **On-site messaging**, side by side (stacked in narrow windows).

- **Connect Ptengine first**: A/B tests and on-site messages run through Ptengine on your own domain. Until the page is connected, a card at the top of the tab shows how far along the three steps you are — **Publish to your domain** → **Link the domain to a profile** → **Profile starts collecting** — with the button for the current step (**Publish** and **Publish to my domain** switch to the **Publish** tab and open the publish dialog or the domain list; **Choose a profile**, **Reconnect** and **Added in Ptengine, check again** work right there). If you can't do a step yourself, it says who can. Once the page is connected, the card goes away.
- **A/B test**: test a change before you commit to it. When the page is on your domain and the profile's plan includes A/B tests, click **New A/B test** at the top right to make a version B (you can click it before the page is connected — it tells you which step is missing and gives you the same button); Ptengine splits real visitors between the two versions and picks the winner against your conversion goal (**⋯ → New A/B test** in the editor's top bar and **Make an A/B test** on block data suggestions lead to the same place). While a test runs, this card is its live panel; a draft shows how many changes version B has, with **Edit version B in the editor**; below it are this page's ended tests (rolled out, kept original, stopped) — click a name to see the results. You can keep editing and publishing the original during the test: blocks version B changed are locked in both versions, other blocks change in both versions when you publish, and the address can't be changed or the page unpublished — the Publish page and the publish dialog say why. See [Run an A/B test on a landing page](/en/apps/ab-tests/).
- **On-site messaging**: the popups and sticky bars delivered on this page, grouped into **Live**, **Draft** and **Stopped** (collapsed — click to show); **New on-site message** preselects the page (see [Say different things to different people with on-site messaging](/en/apps/onsite-messaging/)); if the workspace has no Ptengine profile yet, click **Import Ptengine profiles…** in the dialog to import one right there. Before the page is connected to Ptengine you can draft messages; they go live once it's connected. When the page moves to a new address, its on-site messages update their delivery to the new address automatically; when the page goes offline or leaves your domain, messages delivered only on this page stop automatically, and messages also delivered elsewhere just drop this page. The take-offline confirmation, the publish dialog and the address confirmation say so first, for example "Taking the page offline also stops 1 on-site messages delivered on it: …".

When this page has an A/B test running or on-site messages live, the status bar at the top of the **Publish** tab shows a small tag (for example **A/B test running** or **2 on-site messages live**) that takes you straight to the **Optimize** tab.

## Other ways to start

Under **Workspace → Built into Kumi → Landing pages**, click **New landing page** to open **Make a landing page**:

- **Start from a sentence**: describe the product, selling points and audience, then click **Propose structure**. You can attach product images or screenshots of old pages, and @-mention brands or products from the ontology. If the workspace has design guidelines, a **Design guidelines** row appears below (default **Most recent**, or **Don't use design guidelines**).
- **Rebuild from Figma**: paste the **Design link** (in Figma, select the whole page's Frame and right-click "Copy link"; keep the mobile design on the same page if you have one), optionally add **Extra instructions**, then **Start rebuilding**. If Figma isn't connected yet, Kumi walks you through connecting it in the conversation and then carries on.
- **Import an existing page**: upload HTML / a ZIP or enter a URL and turn it into an editable page — see [Import an existing page](/en/apps/import-page/).
- **Blank page**: **Blank page** in the header goes straight to the editor.
- **From a plan**: click **Make a page…** in a plan to build the whole page from its wireframe — see [Turn a plan into a landing page](/en/apps/plan-to-page/).

## FAQ

<details><summary>The top bar keeps saying an item blocks publishing?</summary>

Usually it's a placeholder image: Kumi had none of your images, so it left a placeholder describing what goes there. Upload a real image, or ask Kumi to "remove the placeholder for now". **Page check** lists every item.
</details>

<details><summary>Clicks under Data stay at 0?</summary>

Only buttons and links with a tracking name are counted. Under **Page check → tracking**, click **Name tracking with AI**, then publish again.
</details>

<details><summary>I changed a component, but the live page didn't change?</summary>

A live page uses the component as it was when the page was published. Republish the pages that use it to update them.
</details>

<details><summary>Publishing shows an extra "Page title" row?</summary>

The page title is the line shown in search results and browser tabs; you can't publish without it. The publish dialog has a suggested title prefilled (the draft's first heading or the page name) — just confirm, and change it later under **SEO & sharing**.
</details>

<details><summary>I want to replace the hero placeholder but have no image?</summary>

Select the placeholder and click **AI image**; the description is prefilled from the slot and you can include the real product photo. Using it is one undoable change. The workspace needs a model connection that can generate images — see [Generate images with AI](/en/assets/generate-images/).
</details>

<details><summary>Rebuilding from Figma says Figma isn't connected?</summary>

Follow the steps in the conversation to create a read-only personal access token in Figma, enter it in the connection Kumi gives you, then say "done" in the same conversation and Kumi continues.
</details>

## Related articles
- [What is a plan](/en/apps/what-are-plans/)
- [Collect survey answers and leads with forms](/en/apps/forms/)
- [Set up landing page SEO and sharing](/en/apps/landing-page-seo/)
- [Publish landing pages on your own domain](/en/apps/custom-domains/)
- [Improve landing pages with section data](/en/apps/block-data/)
- [Confirmation cards](/en/ask/confirm-cards/)
- [Today](/en/today/today/)
