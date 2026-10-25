---
title: Bring in the spreadsheets your team maintains
description: Data that only lives in team spreadsheets, such as creator partnerships, offline sales and campaign budgets, can first be attached so Kumi answers from it directly, then imported as team-maintained objects in the ontology, so it's answered with the same definitions alongside your ad and store data.
type: scenario
audience: human
assets: [ontology, file, conversation]
capabilities: [O13, O12, C10, C11, L04]
philosophy: [answer-first, shared-understanding, your-permissions]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

Not all data lives in platforms. Creator partnership fees, offline store sales and the marketing team's campaign budgets often exist only in a spreadsheet the team maintains itself. At "Kumi Demo," Zhou, who runs content, works with a dozen or so running creators every month, and the fees, partner campaigns and publish dates are all recorded in one Excel file. Kobayashi, who runs paid media, wants to know "including creator fees, what's the overall return on the silver-gray running shoe this month?" and used to have to merge both spreadsheets and calculate by hand. Now Zhou drops the spreadsheet into Kumi and can ask right away; if it looks like something to use often, one more sentence, "Import it into the ontology," turns the spreadsheet into team-maintained objects, answered with the same definitions alongside Meta and Shopify data.

The biggest problem with team spreadsheets is that "only the person who made it understands it, and the only copy is on that person's computer." Kumi works in two steps. First, answer first and build later: answer from the spreadsheet as an attachment, without making you build a model first (see [Answer first, build later](/en/philosophy/answer-first/)). Once it's clearly something you use often, import it as objects in the ontology, with columns matched to properties and business descriptions written out, so the whole team uses the same set of books (see [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/)). When a spreadsheet contains personal information such as phone numbers or email addresses, it's masked before being passed to the model, and storing it in the ontology requires the workspace Owner's consent (see [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)).

<!-- shot: scenario-team-sheets | The "Import from file" dialog: which property of "Creator partnership" each column in the file goes to, "Please check" and "Looks like personal info" markers, and a preview of the first few rows -->

## The assets in this scenario

| Asset | What it does here | How to build it in one sentence |
|---|---|---|
| Attachment (a spreadsheet uploaded in a conversation) | Answers one-off questions straight from the spreadsheet, with exact references down to the cell | In the input box, "+" → "Upload attachments," or drag the file in, then ask |
| Spreadsheet file in the Library | Saves the spreadsheet to the Library so you can @-reference it or pick it directly when importing | After uploading, "Save to Library," or when importing, "Or choose a table from the Library" |
| Ontology: a team-maintained object type (can go into a scenario ontology) | Each row in the spreadsheet becomes an object with a primary key, properties and business descriptions, and can be linked to campaigns and products | "Import this spreadsheet into the ontology, and call the type "Creator partnership"" |
| Consent for personal information | Columns that look like personal information are only stored with the Owner's consent; sensitive columns aren't imported | When importing, the Owner ticks consent in the dialog |
| Results: table cards, metric cards | Calculated with your definitions alongside platform data | "Including creator fees, what's the return on the silver-gray running shoe this month?" |
| Data table (optional) | An app's data tables can also be filtered, have rows added, edited or deleted, and be exported as CSV in the Library | Created by Kumi when building an app; see [The Library](/en/assets/library/) |

## Build it from scratch

**Turn 1 · Ask with it as an attachment first**

Zhou drags "November creator partnerships.xlsx" into the input box:

> **Zhou**: How much did we spend on creators this month in total? Break it down by partner campaign.

Kumi reads the spreadsheet and answers with a table card, stating which file and which sheet the numbers came from. The "Contact email" and "Phone" columns were masked before being passed to the model (phone numbers keep the last 4 digits; email addresses keep the first letter and the domain), so the original values never appear in the answer.

**Turn 2 · Decide to import**

> **Zhou**: This spreadsheet will be updated every month. Import it into the ontology, call the type "Creator partnership," and map it to campaigns by creator and partner campaign.

Kumi first looks at the spreadsheet's structure and drafts a team-maintained object type, "Creator partnership": the primary key, the property and business description for each column, and the relationship to "Campaign." The confirmation card is an ontology change list. Zhou is an Editor: when Zhou can publish this ontology, the button reads **Save and approve**, and for changes that each take effect directly it reads **Save and apply**. Clicking it puts the changes into a draft or applies them directly.

**Turn 3 · Map the fields**

Next, Kumi shows the import confirmation card (you can also do this yourself by clicking "Import from file" on the ontology's "Objects" tab). In the dialog:

- "Which property of "Creator partnership" each column in the file goes to": one row per column, with sample values. Uncertain ones are marked "Please check," and ones that look like personal information are marked "Looks like personal info."
- When a number column's decimal separator is ambiguous, it asks whether the "Decimal point is "."" or the "Decimal point is ","".
- "Preview of the first N rows": each row shows the outcome (new, update, or a problem). Rows with problems are skipped during import, and the rest are imported as usual.
- Rows that match an existing object by primary key update it; rows without a match are added.

**Turn 4 · Consent for personal information**

The spreadsheet has "Contact email," so the card shows "Contains personal information · Needs the workspace owner's consent to store." Zhou isn't the Owner, so after clicking import it shows "Sent to the workspace owner for consent," and the file is held until the Owner deals with it. The Owner sees the notification, opens it, checks the consent statement and the columns, ticks "I've read the above and, as the workspace owner, consent to storing this personal information," and imports. Sensitive columns such as ID numbers aren't imported. Columns that have been consented to don't need consent again next time, and the interface and agents only see the masked values.

**Turn 5 · Ask together with platform data**

> **Kobayashi**: Including creator fees, what's the overall return on the silver-gray running shoe this month?

Kumi calculates it from Meta spend, creator partnership fees and the Shopify order total with the team's definitions, and the source states where each part came from: "Creator partnership · Maintained in Kumi · Imported to Kumi."

**Turn 6 · Next month's update**

> **Zhou**: Here's December's creator spreadsheet. Import it into "Creator partnership."

Existing objects are updated by primary key and new ones are added. Importing is a one-off, not a scheduled sync; import again whenever there's a new spreadsheet.

## How it works

- **Attachments**: up to 8 attachments per message, each no more than 20 MB, 40 MB in total.
- **Import**: CSV, Excel (.xlsx) or JSON, with column names in the first row, up to 20 MB and 5,000 rows; split larger spreadsheets into several files and import them separately. Total rows are skipped.
- **Data status**: after importing, the type's data status changes from "Empty" to "Has data." The object list can be filtered and exported, and clicking an object shows its fields and relationships.
- **Validation rules**: if the ontology has validation rules (for example "Fees can't be negative"), they're checked during the import preview, and rows that don't comply are flagged in the preview.
- **Withdrawing consent**: once the Owner withdraws consent, the values in those columns are cleared.

## What gets more accurate the longer you use it

- **Business descriptions**: every property has a one-line description (for example "Fee: tax included, per the contract amount"), and Kumi interprets it that way when answering, for anyone who asks.
- **Relationships**: once creator partnerships are linked to campaigns, you can ask "Which creator brought in the most orders?" and Kumi follows the relationship to calculate it.
- **Synonyms**: when the team says "KOL" or "influencer," once these come up enough times they're added automatically as synonyms for "creator."
- **Background**: "Note this down: Creator A's rate goes up 20% next month" is recorded as a decision record and cited when making budget recommendations.

## Variations

- **Asking just once**: no need to import; asking with the attachment is enough.
- **Offline sales sheets, budget sheets**: import them as team-maintained types the same way; those with a date column can be calculated by day or week.
- **Spreadsheets in another system**: tables that can be read through an integration can be synced by Kumi as background info or objects via that integration; see [Connect other platforms and in-house systems](/en/data/other-platforms/).
- **Warehouse stock sheets**: import them as team-maintained inventory; the featured-product stockout check in Home "Today" currently reads only Shopify's inventory.

## Permissions and plans

- Uploading attachments and asking about them: Member and above.
- Importing into the ontology and creating types: you must be able to edit the ontology (Editor and above).
- Only the workspace Owner can consent to or withdraw consent for personal information.
- The number of objects and relationships in the ontology is capped by plan: 50,000 objects on Free, 500,000 on Starter, 2 million on Pro and above. Beyond that, new imports are blocked, while existing data can still be read.

## FAQ

<details>
<summary>It says ""…" has N rows, but up to 5000 can be imported at once. Split it into several files"?</summary>

Split it into several files and import them separately; they're merged into the same set of objects by primary key.
</details>

<details>
<summary>Why didn't one column get imported?</summary>

Columns judged to be sensitive information (such as ID numbers or birthdays) aren't imported, and columns that aren't mapped to any property are ignored. When mapping fields, you can change a column to map to a different property.
</details>

<details>
<summary>I just want Kumi to map the fields for me?</summary>

Click "Ask Kumi to map the fields" in the import dialog to start an ontology build, and Kumi maps them for you in the conversation.
</details>

## Related

- [Objects: view, export and import from uploaded spreadsheets](/en/ontology/objects-import/)
- [Upload attachments and spreadsheets](/en/ask/attachments/)
- [Data security and privacy](/en/account/privacy-security/)
- [Shared ontology and scenario ontologies](/en/ontology/public-and-scenario/)
- [Answer first, build later](/en/philosophy/answer-first/)
