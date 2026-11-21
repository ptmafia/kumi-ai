---
title: Set up landing page SEO and sharing, run the AI check and page audit
description: Before publishing, fill in the title, description, keywords, favicon and social share card that appear in search results — Kumi can write them from the page in one go. The AI check looks at issues from both search engines and AI search and applies fixes; the page audit shows where the page sends requests and how heavy it is.
type: how-to
audience: human
assets: [app]
capabilities: [P13]
philosophy: [you-decide, say-it]
roles: [owner, editor]
verified: 2026-11-22@c198fe24
---

By the end of this article your landing page looks right in search results, browser tabs and share cards on LINE, X, WeChat and Slack. For the "CICA Repair Serum Singles' Day coupon page", the title is "CICA 7-day repair serum | A soothing trial kit even sensitive skin can use"; the description says in a sentence or two who it's for, how fast it works, the price and the promise; the favicon is the brand logo; the share image is a 1200×630 landscape. The AI check scored 82, and **One-click fix** added image alt text and structured data for the product, plus an FAQ section at the end of the page. The page audit shows the page only sends requests to Kumi itself and GTM, and weighs 410 KB compressed.

Before publishing everyone remembers to fix the copy, but often forgets what shows in search results or how the link looks when shared — until the live title turns out to be "Untitled landing page". All of this now sits under **SEO & sharing** on the publish page, in the same place you publish. Only the title is required (new pages default to the page name, so it won't block you); other gaps are just reminders. Kumi can read the page and write them for you, and you can undo what it writes (see [Say it and Kumi builds it](/en/philosophy/say-it/)). The checks only give findings and suggestions; whether to change anything is your call (see [You only handle the checkpoints](/en/philosophy/you-decide/)).

:::note[Before you start]
- **Who can do this**: **Editors** and above with edit access to the page; people with view access can see the pre-publish check and results but can't edit or run checks.
- **You need**: a landing page (a draft is fine). **Write with AI from page** and the AI check need a model Kumi can use (counts toward usage per run, source "Landing page SEO and AI check"); **Generate share image with AI** needs a model connection that can generate images.
:::

## The fastest way: say it in a conversation

In the AI panel on the right of the landing page editor:

> Write the SEO title, description and keywords from the page content.

> This page is only for ads — keep search engines from indexing it.

> Change the share title to "A repair serum you can use every day, even when your skin is sensitive".

Kumi reads the current draft and changes the SEO settings as one undoable revision; publishing still stops pages without a title.

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Uses the page name as the title for new pages; suggests a title when it's missing (the draft's first heading or the page name) | Confirm or change it |
| Reads the draft and writes title, description and keywords at once (says the content is too thin under 100 characters of body text) | Withdraw if you don't like it |
| Defaults the favicon to the design guidelines' logo and generates 32 / 180 px versions on publish | Choose another if you like |
| On publish, writes title, description, keywords, share card, favicon, canonical URL and structured data into the page head | — |
| AI check: gives a score, issues and suggestions, and applies fixes | Decide whether to fix, and whether to add the FAQ |
| Page audit: lists external requests, referenced scripts, page weight and possible improvements | Make sure every third-party request is intended |

## Fill it in step by step

1. **Open the publish page**: **Publish…** in the editor's top bar, or click the row in the landing page list. The top shows publishing status, with three tabs below: **Address & versions**, **SEO & sharing** and **Page audit**.
2. **Look at the "Pre-publish check"** (top of **SEO & sharing**): **Pre-publish score N** and five items (page title, description, keywords, favicon, share image). A missing title costs 20 points, each other item 5; click **Fill in** to jump to a missing item, or **Skip** for ones you don't want (remembered only while the page is open; refreshing recalculates).
3. **Fill in "Search results & browser tab"**:
   - **Page title** (required, up to 80 characters, with short / long hints);
   - **Description** (up to 160 characters);
   - **Keywords** (comma-separated, Enter to add, case and order kept, up to 20);
   - **Favicon**: defaults to the design guidelines' logo; **Choose another** / **Choose from image assets** (a square image is best); **Use design spec logo** to go back;
   - **Search engines**: **Indexing allowed** or **Hidden from search engines** (turn off for ad-only pages so they don't compete with your main site; when off, there's no AI check);
   - **Canonical URL**: empty means the page's own address; if the same content lives at several addresses, enter the one you want indexed (must start with https://).
   Or click **Write with AI from page**: Kumi reads the current draft and writes the title, description and keywords at once; the toast offers **Withdraw**. It only changes fields you haven't touched since you started it.
4. **Fill in the "Share card"**: **Share title** (empty uses the page title), **Share description** (empty uses the description), **Share image** (1200×630 recommended; **Choose another / Choose from image assets / Generate share image with AI**).
5. **Check the live previews** on the right: a search result card and a share card (below on narrow screens).
6. **Publish**: go back to **Address & versions** and click **Publish a new version**. SEO settings are saved with each version — roll back to an old version and its SEO comes back too.

When the title is missing: the **SEO & sharing** tab shows a red dot; the pre-publish check in **Address & versions** lets you fill it in place (prefilled with the suggested title); the publish dialog gets a prefilled title row that's filled and published when you confirm — no extra step.

## AI check

In the **AI check** card on **SEO & sharing**, click **Run check**. Kumi reads the current draft from both **Search engines (SEO)** and **AI search (GEO)** angles — heading levels, image alt text, structured data, and whether AI search can quote the page directly. It takes about half a minute.

- Each angle gets a score (80+ Good, 50+ Fair, below that Poor) and a list of issues; AI search also says "AI search would summarize this page as: …".
- After the page changes, old results are flagged ("The page has changed since; these results are for the earlier version.") — **Re-run this one**.
- **One-click fix** → **Optimize**: generates fixes (image alt text, structured data for the product or service, the html language tag, the mobile viewport tag) that are added to the head on publish without changing visible content. Optionally tick **Insert an FAQ section at the end of the page** (using Q&A from the AI check; this changes page content and can be adjusted in the editor). **Withdraw** in the toast reverts both together.
- The check and fixes run in the background; leave and come back, and the results and **Withdraw** are still there.

## Page audit

The **Page audit** tab checks what the next publish will look like (it says so when the draft matches the live version):

- **External requests**: grouped by host into **Third parties (may send data out)**, **External links that only load resources** and **Kumi (analytics beacon, forms): data stays in Kumi**. With third-party requests it says "N third-party requests could send visitor data out; check that each one is intended."
- **Referenced scripts**: external script libraries (versions recognized) and scripts or style sheets that block the first view.
- **Page weight**: how much a visitor downloads to open the page; anything that can't be measured says why (not probed, the server didn't report a size, the probe failed).
- **Possible improvements**: blocking external scripts, external images that aren't WebP, leftover placeholders, more font weights declared than used, and so on. These are hints and don't block publishing.

## What each setting means

| Setting | Default | What changes | Undoable? |
|---|---|---|---|
| **Page title** | Page name | Shown in search results, browser tabs and bookmarks; required to publish | Yes (revision) |
| **Description / Keywords** | Empty | The summary in search results; 5 points each | Yes |
| **Favicon** | Design guidelines' logo | 32 / 180 px versions generated on publish | Yes |
| **Hidden from search engines** | Indexing allowed | The page carries noindex; the AI check card disappears | Yes |
| **Canonical URL** | The page address | Tells search engines which address to index | Yes |
| **Share title / description / image** | Page title and description | Shown when the link is shared | Yes |

## Things to know

- **"Write with AI from page" says the content is too thin**: under 100 characters of body text it won't write; build out the page first.
- **You edited a field while AI was writing**: AI only writes fields you haven't touched since you started it; kept fields are listed in the result notes.
- **The FAQ insert was skipped**: Kumi checks the draft hasn't changed before inserting; if you edited the page meanwhile, it skips and says why. You need an AI check (the AI search part) first to have Q&A to insert.
- **The check didn't finish**: "The last check didn't finish: …" — run it again; a stalled task is marked interrupted after a while.
- **The page audit has a rate limit**: up to 20 per workspace every 10 minutes; the same draft reuses the last result for 5 minutes.
- **The share image isn't a screenshot**: generating it with AI draws a landscape image from the title and description.
- **Older published versions**: versions without an SEO snapshot keep their original head when published; only a missing title is added.

## FAQ

<details><summary>Why does publishing still ask for a title if the button isn't blocked?</summary>

The title is the only required item. New pages default to the page name, so most of the time it's there already; if not, the publish dialog has a suggested title prefilled — just confirm. Change it later under **SEO & sharing**.
</details>

<details><summary>I changed the SEO settings — why didn't the live page change?</summary>

SEO settings travel with versions: **Publish a new version** after changing them. When only SEO changed, **Address & versions** also says "The draft has unpublished changes".
</details>

<details><summary>The page audit lists a third-party request I don't recognize?</summary>

It usually comes from code tags (GTM, ad pixels) or scripts kept during a page import. Check **Code** in the editor's left panel, or turn it off in the folder's **Code tag settings…**; see [Add code tags to landing pages](/en/apps/landing-page-code/).
</details>

## Related articles
- [Turn ad clicks into results with landing pages](/en/apps/landing-pages/)
- [Generate images with AI](/en/assets/generate-images/)
- [Add code tags to landing pages](/en/apps/landing-page-code/)
- [Create design guidelines](/en/assets/design-specs/)
