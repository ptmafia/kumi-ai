---
title: Collect survey answers and leads with forms
description: Say what you want to collect, Kumi drafts the questions for you to confirm and builds the form; once it's out, responses flow into the ontology so Today, metrics and rules can use them.
type: how-to
audience: human
assets: [app, ontology]
capabilities: [P10]
philosophy: [say-it, you-decide, everything-is-an-asset]
roles: [owner, editor]
verified: 2026-11-22@c198fe24
---

By the end of this article you'll have a form that is already collecting responses — say, a "CICA Repair Set post-purchase survey". Customers fill it in from a link, a QR code or a popup on your site, and each response shows up in analytics seconds later. Every response becomes a "Form response" in the ontology, and people who left an email become "Leads". The next morning Today can tell you "NPS is 8 points lower than last week", and you can set a rule such as "notify me when a new lead hasn't been followed up within 10 minutes".

Why not start by dragging questions around? Because what you know is what you want to learn and from whom — not which question type to use or how to split it into steps. Kumi writes the questions for that purpose and arranges the steps and branching; you check the questions and click publish (see [Say it and Kumi builds it](/en/philosophy/say-it/) and [You only handle the checkpoints](/en/philosophy/you-decide/)). The form is an asset, and its responses are ontology data that later questions, reports and rules can use (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)).

:::note[Before you start]
- **Who can do this**: Owners and editors can create, edit and publish. Members can view analytics and generate AI reports. Viewers can only view.
- **You need**: Forms turned on for the workspace (the built-in modules under **Workspace settings → Kumi assistant**; on by default). Creating from a sentence, AI edits, AI translation and AI reports need a model Kumi can use.
:::

## The fastest way: say it in a conversation

In the home composer, click **+ → Create → New form**. A "New form" tag appears above the composer; then describe what you want to collect:

> Make a post-purchase survey for customers who bought the CICA Repair Set: NPS, their favorite product, whether they'd buy again, and an email for follow-up.

> Make a sign-up form for a new-product trial: name, phone, email, skin type (dry / oily / combination / sensitive), and which products they want to try (multiple choice).

> Turn the attached survey from last year into a form exactly as it is — don't change any question or option.

You can also skip the **+** and just say "make a … form"; Kumi goes into the same flow. A typical exchange:

> **You**: Make a post-purchase survey for customers who bought the CICA Repair Set…
>
> **Kumi**: (a question card to confirm the questions) lists four questions: likelihood to recommend 0–10, favorite product, intent to buy again, follow-up email (optional). Confirm the outline, or choose to change it and write what to change.
>
> **You**: Confirm.
>
> **Kumi**: A "Form created" card with **Open editor**.

When you list the questions yourself, Kumi uses them as written and only picks the best question type for each. If something can't be done here (for example two mutually exclusive options in one question), it says so in the list and asks you first instead of quietly dropping options.

## What Kumi does, what you do

| Step | Kumi does | You do |
|---|---|---|
| Questions | Writes questions for the goal, picks types, decides which are required and the order | Check them; change a line or confirm |
| Build | Steps, intro, ending, design; checks branching and answer references | Wait a few seconds |
| Edit | Changes what you ask for in the editor's right panel; the preview updates at once | Say what to change, or edit by hand |
| Publish | Prepares a confirmation card: which version, what changed | Click **Publish** |
| Results | Analytics computes counts, completion, funnel and per-question results; AI reports only write insights on top of those numbers | Read the findings, decide what's next |

## The editor: the middle shows what respondents see

Click **Open editor** (or go to **Workspace → Built into Kumi → Forms** and click a row).

- **Left**: four tabs at the top — **Edit / Logic / Design / Languages**. Edit has the question tree (steps, questions, start and ending pages) and the selected question's properties: type, question, description, required, show on condition, and field name (used for export columns and the Submit API; changing it doesn't affect responses you already have). **Add question / text / step** adds content.
- **Logic**: jump to a later step or an ending based on answers; there's also a logic map showing where everyone goes.
- **Design**: accent color, background color, text color, font, corner radius, and whether to show the form title and description, progress bar, step count, question numbers and the "Powered by Kumi" footer, plus auto-advance after a single choice. When the workspace has design guidelines, **Design guidelines** sits at the top of Design: choose a set and click **Use these** — the accent becomes the guidelines' CTA color, and background, text color and body font change too; ⌘Z undoes it (see [Create design guidelines](/en/assets/design-specs/)).
- **Languages**: add a language and choose **Add and translate with AI** to fill in every missing translation at once, or add it and translate yourself. Respondents see the version that matches their browser; add `?lang=en-US` to a link to force one. Chinese, English, Japanese, Korean, German, French and Arabic (right-to-left) are supported.
- **Middle**: the real form page — click a question to select it.
- **Right**: the AI panel, see the next section.
- **Top bar**: undo / redo (⌘Z), **Preview**, **Version**, **Export**, **Data** (analytics), **Publish…**. Changes save automatically.

For image choices and start / ending page images, click the picker button next to the image address field to choose from the Library, upload or paste an address; uploads are compressed into image assets (see [Manage images](/en/assets/images/)). In a published form, moving an image to Trash doesn't affect the form page.

There are 15 question types: single choice, multiple choice, dropdown, image choice, NPS, rating, scale, matrix, short text, long text, email, phone, number, date and consent. A later question can quote an earlier answer ("Why do you like {Repair Serum}?") or list only the options picked in an earlier multiple-choice question.

## Let the AI edit in the editor

The AI panel on the right is this form's Kumi conversation — the same one you started on the home page, so Kumi remembers what you discussed. Just say:

> Make "favorite product" a single choice: Repair Serum, Repair Cream, Soothing Toner, Repair Mask, plus "Other".

> For anyone who scores NPS below 6, also ask "what disappointed you?".

> Add English and Japanese.

Each change lands in the preview one step at a time with a one-line note in the panel. Press ⌘Z to undo, or say "undo that last step". While the AI is working the editor is view-only and you can stop it at any time. Your unsaved manual edits are saved first, so they aren't overwritten. **History** switches to an earlier chat or starts a **New chat**.

## Publish and share

Click **Publish…** in the editor, or say "publish it" in the conversation — Kumi shows a confirmation card (first publish, or what changed since the last version) and nothing happens until you click **Publish**. If the pre-publish check fails (for example a jump points at a deleted question), fix it as described and try again. After publishing, Kumi gives you the form link.

The publish page has these tabs:

- **Share**: the **Public link** and QR code (fixed at the first publish and unchanged by later versions); a **Preview link** for colleagues to see the draft (submissions aren't counted or saved); **Add to your website**: **Embed**, **Popup** (on page load, after some seconds, at a scroll depth, on exit intent, and how often per visitor) and **Manual trigger** (open it from your own button). All three share responses with the link, and analytics can filter by source. **Custom events**: when the form is on your own site, it dispatches events during answering for GTM, analytics tools or your code (the Kumi-hosted link page doesn't dispatch them). Two built-in events always fire, so you don't need to add them: `kumi_form_submit` (submitted) and `kumi_form_step_complete` (finished a step). The same name goes to page events, `dataLayer` and Ptengine (when the page has the Ptengine tag), with the form ID and response ID but no answers; forms inside Kumi landing pages on your domain send them too. Custom event names can't start with `kumi_`.
- **Collection rules** (take effect immediately, no republish): **Due**, **Response limit**, **One submission per browser**, submit mode (every step / last step only), **Save progress**, **Allowed origins**, **Response language**.
- **Where responses go**: see the next section. Also **Forward to a URL** (Kumi sends each complete response as JSON to your address in the background) and the **Submit API** (submit from your page, app or server; **Generate key**, field reference and examples, and **Send test response**, which checks against the live version whether a response would be accepted without saving it).
- **Push to Shopify**: using the Shopify connection already in the workspace, finds the customer by the email question, adds tags and writes customer custom fields; with a push log, automatic retries and manual re-push.
- **Version**: one version per publish, with its response count and what changed; **Roll back** to any version (published as a new version).

While collecting you can **Pause collecting** / **Resume collecting**; responses already received aren't affected.

## Responses in the ontology

**Where responses go** has two switches, both on by default:

- **Write each response as a "Form response" object**: submitted time, completed or not, NPS score, satisfaction score, and an answer summary.
- **Save contact details as "Leads"**: when the form has an email or phone question, responses become "Leads" (name, email, phone, source form, first submitted time), de-duplicated by email — the same person submitting again only updates their lead.

On the first publish Kumi prepares both types in the ontology. "Leads" contains contact details, so it only starts recording after the **workspace owner** consents: the owner clicks **Go to Ontology**, finds "Leads" under pending items, clicks **Consent to store**, reads the consent text and clicks **Agree and approve**, then **Check and publish** the ontology. Anyone who isn't the owner sees **Ask owner to consent** in the same place, which notifies the owner. Responses received before that aren't lost — they're written in once the ontology is published.

Once they're in the ontology you can just ask:

> What's this month's NPS from the post-purchase survey? How does it compare with last month?

> How many new leads came in over the last 7 days, and from which forms?

Or set a rule: "notify me when a new lead hasn't been followed up within 10 minutes".

## See the results

Click **Data** in the editor's top bar, or ask "how many responses has this form got?". Analytics has three tabs:

- **Overview**: completed responses, completion rate, incomplete responses, average time, daily trend, funnel (people who started → finished each step → submitted, with the biggest drop marked), source / device / language, and per-question results. Filter by date, completion, source or answer, or search the answers.
- **Individual responses**: one at a time; you can delete them.
- **AI report**: ask what you want to know ("Overall, what are people most and least satisfied with?"). The AI plans the analysis, the program computes it from the raw responses, and the AI only writes conclusions from the computed numbers. Ask follow-ups, save it as a tab, or export HTML. Needs at least 3 complete responses.

**Export** (top right) downloads CSV or XLSX (answers as text, using the version and language each response was given in). You can also export the whole form with its responses as JSON and **Import JSON** it into another workspace.

## Other ways to start

Under **Workspace → Built into Kumi → Forms**, click **New form**:

- **Start from a sentence**: as above — write one line and click **Draft questions**. You can attach last year's survey or @-mention products from the ontology so options use real product names.
- **Or start from a template**: customer satisfaction, NPS, product feedback, website feedback, checkout exit, contact sales, event registration, event feedback — click one and it opens in the editor.
- **Import JSON**: a file exported from Kumi, or another survey arranged in the import format (imports with responses start with collection paused).

## FAQ

<details><summary>I clicked Publish on the card, but there's no link in the conversation?</summary>

The public link and QR code are under **Publish… → Share** in the editor; you can also ask "what's the form link?" in the conversation.
</details>

<details><summary>"Leads" keeps saying it's in the ontology draft?</summary>

It contains contact details, so the workspace owner has to **Consent to store** it under pending items on the ontology page and publish the ontology. Responses received before then are written in after publishing.
</details>

<details><summary>Submitting says the site isn't an allowed origin?</summary>

When the form is placed on another website, add that site (with `https://`) under **Collection rules → Allowed origins**. Leaving the list empty allows any site.
</details>

<details><summary>Can I edit by hand while the AI is editing?</summary>

During an AI turn the editor is view-only; stop it or wait for it to finish. Unsaved manual edits are saved before your message is sent.
</details>

## Related articles
- [Turn ad clicks into results with landing pages](/en/apps/landing-pages/)
- [What is the ontology](/en/ontology/what-is-ontology/)
- [Rules](/en/today/rules/)
- [Confirmation cards](/en/ask/confirm-cards/)
