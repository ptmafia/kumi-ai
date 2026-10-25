---
title: "Interactive cards: metrics, tables, charts, comparisons, checklists, ad and email previews"
description: Kumi shows numbers, versions and checklists as cards. You can sort and filter, switch between chart and table, pick versions and give stars, accept items one by one, and save to the Library or ask colleagues to review. Every number has been checked against its source.
type: how-to
audience: human
assets: [conversation]
capabilities: [C06, X12]
philosophy: [traceable-numbers, you-decide]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

Interactive cards are how Kumi shows results in a conversation: numbers go on metric cards, details go in tables, trends become charts, several versions of copy sit side by side on a comparison card for you to pick from, to-dos become a checklist for you to accept one by one, and ads and emails about to go out are first rendered the way they'll look on the platform. For example, Zhou says "Chart daily spend and ROAS during the Singles' Day warm-up, then give me three versions of Meta copy for the silver-gray running shoe." The conversation shows a line chart (hover to see each day's numbers; you can switch to a table) and a comparison card (three versions side by side; Zhou selects version B, adds the note "make the tone stronger," and clicks **Use the selected version**).

Cards solve two problems. First, they make numbers trustworthy: every number on a card has a source in the fetched results, and anything without one is flagged instead of being blended into fluent prose (see [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/)). Second, they let you act only where judgment is needed: picking versions and accepting suggestions happen by clicking on the card, and Kumi continues based on your choice (see [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)). Cards are the part of the conversation asset that gets reused most: they can be saved to the Library on their own or handed to a colleague for review, and saved cards look the same on the asset's detail page. After reading this, you'll recognize every kind of card and know what each button on it does.

:::note[Before you start]
- **Who can use them**: Owners, Editors and Members can click buttons on cards and save cards; requesting a review requires edit permission on the conversation. For Viewers, and in archived conversations, cards don't show reply buttons, Save to Library or Request review; you can only view cards, sort and filter, and expand "How it's calculated."
- **The switch**: Kumi's interactive cards are controlled by the workspace Owner under **Workspace settings → Kumi assistant → Permissions & execution**, on by default. Dedicated agents have "Interactive cards" under "Built-in capabilities" on the "Capabilities" tab of their edit page. When off, cards and question forms no longer appear and answers are text only; confirmation cards for write actions aren't affected.
- **When there are no cards**: runs started by API keys, apps and external systems have no interface, so no cards.
:::

## The fastest way: just ask Kumi

Usually you don't need to name a card; Kumi chooses based on the content. You can also just say what you want it to look like:

> How did ads do last week? (usually metric cards and a chart)

> List the 5 campaigns with the lowest ROAS in a table, with spend and conversion value. (table)

> Write three headlines for the silver-gray running shoe and let me pick. (comparison card)

> Make a pre-launch checklist for this big sale. (checklist card)

> Turn this member win-back email into a preview so I can take a look first. (email preview)

## What Kumi does, what you do

| Stage | Kumi does | You do |
|---|---|---|
| Choosing a card | Chooses a metric card, table, chart, comparison, checklist or preview based on the content | To change the format, say "Switch to a table" |
| Filling in numbers | Quotes the fetched results; the server checks each one against its source | When you see "no source found," go by "How it's calculated" |
| While it's being made | First shows a card skeleton (just the title and column names, with "Numbers appear once checked" where the numbers go), then fills everything in at once after checking | Wait a few seconds |
| Receiving your choices | Your selections, stars and notes on the card are sent to Kumi as a message | Make your choices, then click the button on the card |
| Keeping it | — | Use the ⋯ menu to save it to the Library or request a review |

## What each card can do

| Card | Used for | What you can do |
|---|---|---|
| Metric card | 1–6 key numbers, with a comparison period and change | See the change (the color depends on whether up or down is good for this metric); when one period is incomplete it says "Incomplete, change not shown" |
| Table | Details and rankings, up to 200 rows | Click a column header to sort; with more than 8 rows you can **Filter this table**; with more than 20 rows the first 20 show, then click **Show all N rows**; columns that don't fit go into each row's **More**; some tables let you tick rows |
| Chart | Line, bar, stacked bar, donut | Hover to see values; click the legend to toggle a series; use "View" to switch to **Table**; when two series differ by orders of magnitude, they're split onto left and right axes automatically, and the legend says "· right axis" |
| Comparison | 2–12 versions side by side: copy, plans, creatives | Select one or several, give stars (1–5), write notes ("Notes are sent to the agent with the button you choose") |
| Checklist | Up to 50 to-dos or suggestions, which can be marked high / medium / low | Click **Accept** or **Ignore** on each one; the card says "3 accepted, 1 ignored" |
| Schedule | A timeline of campaigns or content | See where each item sits in the whole period |
| Before / after | A comparison of before and after a change, such as a budget adjustment | See "Before / After" and the rate of change |
| Meta ad preview | What a Facebook / Instagram ad looks like in the feed or in Stories | Switch between mobile and desktop; primary text over 125 characters is truncated as on the platform |
| Google search ad preview | What it looks like in search results | Click **Show another combination** to see headlines and descriptions rotate; see all assets and their lengths |
| Email preview | Sender, subject, preview text, body | Switch between HTML / plain text and desktop / mobile; external images only load when you click **Show images** |
| Social post preview | What a post looks like on other social platforms | See the text, images, links and scheduled publish time |

Default card states: tables are in the order Kumi gave, showing the first 20 rows; charts show all series; nothing is selected on comparison and checklist cards. Your selections, stars, notes and acceptances on a card can be changed any time before you click a button; once you click and it's sent, it can't be withdrawn, but you can say "Switch to version C."

## Buttons on cards

1. **Reply buttons** (for example "Use the selected version"): clicking one sends your choices on the card to Kumi, shown in the conversation as a sentence such as "Clicked "Use the selected version"; selected "Version B"; note on "Version B": make the tone stronger." Buttons that require a selection are unavailable until you select something, and the card says "Select something on the card, then choose "Use the selected version"." If Kumi is running, this is queued to start after the current turn ends.
2. **Save**: saves the card to the Library; see the next section.
3. **Open**: opens the asset or web page linked to the card.
4. **Request review**: hands the card to a colleague for review; see [Reviews](/en/ask/reviews/).

Buttons on cards never make any change directly: clicking just tells Kumi your choice. When it's time to actually change an ad or send an email, Kumi shows a separate confirmation card for you to allow as usual; see [Confirmation cards](/en/ask/confirm-cards/). On cards with buttons, the button bar sticks to the bottom of the conversation, so the buttons stay visible as you scroll down a long card.

## Save cards, ask colleagues to review

1. Click **⋯** (Card actions) at the top right of the card.
2. Choose **Save to Library**, give it a name (the card title by default) and save. Afterwards, that menu item becomes **Open saved card**.
3. Or choose **Request review**: only comparison and checklist cards and the various ad, email and post preview cards have this option; it isn't shown if you don't have edit permission on the conversation, or if the card is already under review.

A saved card is a "Message" type asset in the Library. Its body is a text version of the card, and the detail page shows it with the same card styles. Afterwards, reference it with **@** in any conversation, or let Kumi find it in the Library based on what you mean, and it becomes context for the next answer (for example "Use the format of @Last week's ROAS ranking for this week"). To show a card to a colleague, save it as an asset and share it, or share the whole conversation; see [Sharing and permissions](/en/assets/share-permissions/).

## Number checks and downgraded display

Numbers on a card that need checking (metric card values and comparison values, number columns in tables, chart data points, before/after numbers, email recipient counts) must have a source in this fetch's results; copy isn't checked:

- All matched: the bottom of the card shows "Source: …"; clicking it scrolls to the matching fetch step. When there's an ontology metric, **How it's calculated** sits next to it.
- A few cells in a table don't match: only those cells are flagged, and the top says "N numbers have no source and are marked in the table." When a whole column doesn't match, it says "No source was found for any number in "CPA"; each cell is marked."
- A metric card or chart doesn't match: the whole card becomes text, the top says "No source found for these numbers, so they're shown as text only," and a chart becomes a table.
- When Kumi produces a new card with the same name, the old one collapses to a single line, ""Last 7 days of ads" was replaced by the card below," and you can still expand it to see the original.

A spreadsheet you uploaded doesn't count as a source by itself; Kumi has to read it first and quote the row it read. See [Upload attachments and spreadsheets](/en/ask/attachments/).

## Channel hints

Ad and email previews give hints based on platform rules (they only warn; they don't block):

| Channel | Hints |
|---|---|
| Google search ads | A hint when a headline exceeds 30 characters, a description 90 or a path 15 (Chinese, Japanese and Korean characters count as 2); 3–15 headlines and 2–4 descriptions are hard requirements |
| Meta | Primary text over 125 characters says it "may be truncated"; headlines are recommended to be no more than 40 characters and descriptions no more than 30 |
| Email | A hint when the subject exceeds 60 characters or the preview text exceeds 90; when no unsubscribe link is found it says "No unsubscribe link found" |

## What you'll see when it's done

- The card first appears as a skeleton with "Numbers appear once checked" where the numbers go, then the numbers appear in place once checked. At the bottom is "Source: …," with **How it's calculated** next to it when there's an ontology metric.
- After you click a reply button, your choice appears in the conversation as a sentence ("Clicked "Use the selected version"; selected "Version B""), and Kumi goes on to the next turn.
- On a card you've saved, that ⋯ menu item becomes **Open saved card**; a card under review shows "In review · 0/2" underneath.

## Common situations and limits

- **At most 8 cards per run**; when there's more content, Kumi merges it or shows it across turns.
- **Tables show at most 6 columns**; other columns go into each row's "More." Kumi prioritizes the name column and the number you asked about.
- **External images on cards**: only image URLs that have appeared in this conversation load; others first show **Show images** and only load when clicked.
- **Card language**: card text is in the same language as the answer; metric names from the ontology are shown in your interface language.
- **Viewers and archived conversations**: cards can be viewed, sorted and filtered, but reply, Save to Library and Request review buttons aren't shown; question cards say "Viewers can't answer questions."

## If something goes wrong

If numbers on a card don't match the platform or show "no source found," see [Wrong numbers, incomplete data, two people getting different results](/en/troubleshoot/answers/).

## Related articles

- ["How it's calculated" and "Choices I made for you"](/en/ask/how-calculated/)
- [Reviews: ask colleagues to review a conclusion](/en/ask/reviews/)
- [Save answers, cards and pages as assets](/en/assets/save-answers/)
- [Card reference (for people writing skills or building apps)](/en/dev/ref/cards/)
