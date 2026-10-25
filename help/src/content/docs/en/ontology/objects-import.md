---
title: "Objects: view, export and import from uploaded spreadsheets"
description: See each type's actual data on the "Objects" tab. Data from platforms is queried live with your credentials; team-maintained data can be created, edited and exported as CSV. When internal data is missing, import a CSV, Excel or JSON spreadsheet in one go as team-maintained objects; anything containing personal information needs the workspace Owner's consent.
type: how-to
audience: human
assets: [ontology, file]
capabilities: [O12, O13]
philosophy: [shared-understanding, your-permissions]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

Objects are the individual instances of an object type: the campaign "2611_SilverGray_Acquisition," order #10234, the marketing initiative "Singles' Day." The **Objects** tab on the Ontology page lists each type's actual data. Data from platforms (campaigns, orders) is queried live every time you open it, using **your own integration credentials**, with no copy stored in Kumi; team-maintained data (marketing initiatives, budgets, creator lists, background info) is stored in Kumi, and can be created and edited, or imported by uploading an existing spreadsheet. For example, the paid media team has a "Marketing initiative list.xlsx." Once uploaded, each row becomes a marketing initiative object; link the campaigns to them and you can ask "How much did we spend on Singles' Day?"

Why have this layer? Kumi's answers ultimately come down to specific things: which campaigns, which batch of orders. The Objects tab lets you check the data Kumi used with your own eyes. Uploading and importing handle the data that "the platforms don't have and only lives in the team's spreadsheets": how marketing initiatives are split, how much budget there is, how much was sold offline. Once imported into the ontology, this data can be linked, calculated and watched by automated rules just like platform data, becoming an asset the team shares rather than a file sitting on someone's computer (see [Ontology: your team's shared understanding of the business](/en/philosophy/shared-understanding/)). Live queries always use your own credentials, so accounts you can't see aren't visible here either (see [Acting with your permissions](/en/philosophy/your-permissions/)).

:::note[Before you start]
- **Who can do this**: everyone can view; Editors and above can create, edit and delete team-maintained objects, and can upload and import. When someone who isn't the workspace Owner imports a file containing personal information, it's only written after the Owner consents.
- **You need**: a published ontology. Imports can only go into **published team-maintained types**; if there's no suitable type yet, first have Kumi grow one from the spreadsheet (see [Object types and properties](/en/ontology/types-properties/)).
- **Limits**: each file can be up to 20 MB and 5,000 rows; CSV, Excel (.xlsx) or JSON. The total number of objects is capped by plan.
:::

## The fastest way: just ask Kumi

> Import this attachment into "Marketing initiative." (with the spreadsheet attached in the input box)

> Import the "November budget sheet" from the Library into Budget.

> I've uploaded the creator partnership spreadsheet. Import it into the ontology, and create a new type if there isn't a suitable one.

> List all active campaigns under Singles' Day.

When importing, Kumi previews first: it reads the file, gives the "column → property" mapping and the reasons, points out columns it's unsure about, and shows a confirmation card on which the mapping can be changed; nothing is written until you confirm. For imports containing personal information, the confirmation card always appears.

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Recognizes encodings (UTF-8, GB18030, Shift_JIS and others), date formats, thousands separators, currency symbols and percentages | Choose the file |
| Gives up to 3 candidate properties for each column with reasons, marking uncertain ones "Please check" | Check the mapping and fix anything wrong |
| Matches existing objects by primary key: matches are updated, the rest are added; total rows are skipped automatically | — |
| Checks every row against the validation rules, giving the reason for rows with problems and skipping them | Decide whether to fix and import again, or import the rows without problems first |
| Stops to ask when the decimal separator is unclear (is "1.234" one point two or one thousand two hundred?) | Choose whether the decimal point is "." or "," |
| Warns you when it finds columns that look like personal information, and asks the workspace Owner for consent when needed | The Owner: read the consent statement carefully before consenting |

## View objects

1. Open the ontology and switch to the **Objects** tab. Choose a type on the left (a dropdown on narrow screens).
2. The top says where this type comes from:
   - From a platform: "Queried live with your integration credentials each time and not saved. To change the data, change it in the source system." The status line reads "Live · from Meta · up to 1,000 records," with **Date range** (last 7 / 30 / 90 days, custom) and **Refresh** next to it, plus "Fetched 10:42."
   - Maintained in Kumi: "Created and edited in Kumi. Validation rules are checked on write." (Members see "Maintained in Kumi. You can view it; editors can create and edit.")
   - Shared types referenced in a scenario: "Maintained in the shared ontology. You can view it here and read or write this scenario's extension properties."
3. Click column headers to sort; narrow things down with filter conditions (each condition can be removed with **Remove this condition**, or use **Clear filters**); with segments, choose **Segments**; with owners, choose **All / Only mine**.
4. Scroll down to **Load more**; the bottom says "50 of 312 records shown."

<!-- shot: ontology-objects | The Objects tab: the type list on the left, the team-maintained "Marketing initiative" table on the right, with New, Export CSV and Import from file at the top -->

### The object drawer

Click a row to open the object drawer:

- **Properties**: the top row is **Owner** (only for types with owners, with **Change / Claim** next to it); contact details and personal information show only masked values, with "Contact details and personal information are masked."
- **Synonyms**: other names for this object, such as "Singles' Day sale"; people who can edit can remove them.
- **Relationships**: which objects it's connected to, with **Add links**, **Unlink**, and **View in graph** (jumps to the data view on the Relationships tab).
- **Violations**: which validation rules it breaks; if none, "No validation rule violations."
- **Version history** (team-maintained): "Maintained in Kumi · v3 · updated by Kobayashi yesterday 18:20." Every change keeps a version, and imports, actions and manual edits all record their source.
- Objects from platforms also show **ID in the source** and **Fetched at**.

Team-maintained objects have **Edit** and **Delete** at the bottom. Delete: "Its relationships are removed too. The data is kept for 30 days, then permanently deleted."

### Create and edit

For team-maintained types, click **New** and fill in the form: "Fields marked * are required. Validation rules are checked when you save, for example that the end date isn't before the start date." When editing, "The primary key can't be changed." Breaking a "Blocks saving" rule doesn't save; breaking a "Warns only" rule saves anyway, with "Saved, with 1 warnings."

### Export CSV

Team-maintained types have **Export CSV**, which exports by the current filters, sort and segment, with the type name as the file name. Platform types don't have an export button; to export them, ask Kumi in a conversation to look them up and save them as a table. Properties marked as personal information are masked in exports too.

## Import from an uploaded spreadsheet

1. On the Objects tab, click **Import from file** (or the button with the same name in the type drawer or in the "Data connections" list on the overview).
2. **Import into**: choose the target type. The description reads "Import data from CSV or Excel into "…". The first row holds column names and each row below is one record. Records that match an existing primary key are updated; the rest are added."
3. Choose the file: drag it in, click **Select file**, or **Choose from Library** (search for spreadsheets). When an Excel file has several sheets, choose the **Sheet**.
4. Check the **Column-to-property matches**: which property of the target type each column in the file goes to. Each column has candidate properties next to it, marked "Primary key," "Required," "Looks like personal info," "Please check" or "Couldn't confirm"; choose **Don't import** for columns you don't want; empty columns say "This column is empty." When unsure, click **Ask Kumi to map the fields** to have Kumi help you map them in a conversation.
5. Look at the **Preview**: what the first few rows will look like after importing, plus the result for all rows, "All 312 rows: 280 new · 24 updated · 6 unchanged · 2 with problems." **Rows with problems** lists things like "Row 18: The end date can't be before the start date"; those rows are skipped during import, and the rest are imported as usual.
6. When the decimal separator is unclear, the import stops first with two buttons: "Decimal point is "." (1.234 = 1.234)" and "Decimal point is "," (1.234 = 1234)"; choose one, then preview again.
7. Click **Import N rows**. It writes in batches of 200, showing progress; when done it says "Imported into "Marketing initiative": 280 new · 24 updated," and the data status changes from "Empty" to "Has data."

<!-- shot: ontology-import-mapping | Import from file: the column-to-property matches, a preview of the first few rows, and the result for "All N rows" -->

### What each option means

| Option | What it means | Default | What changes |
|---|---|---|---|
| **Import into** | Which team-maintained type to write into | The type you were on when you opened it | The mapping is recalculated for the new type |
| **Column → property** | Which property each column is written into | The highest-scoring candidate; when two tie for first, it says it's unclear and you need to choose | The preview is recalculated |
| **Don't import** | This column isn't written | Sensitive information columns aren't imported by default | This column's data is discarded and not stored |
| **Decimal point** | Whether numbers use "." or "," as the decimal point | Inferred from the whole column; only asked when unclear | Every number in this column is read accordingly |

## Personal information and consent

Properties marked as personal information (contact info, personal information, sensitive information) show only masked values in the interface, exports and agents. Storing them in Kumi requires the **workspace Owner's** consent:

- **The Owner imports it themselves**: the import dialog has a consent statement; tick "I've read the above and, as the workspace owner, consent to storing this personal information," and the button is still **Import N rows**.
- **Someone else imports it**: the button becomes **Send to owner for consent**: "This file contains personal information, which can only be stored with the workspace owner's consent. The owner will be notified when you submit, and the import runs automatically once they consent." The Owner clicks **Review and consent** under "Imports awaiting your consent" in the ontology's **Overview → Manage → Personal information and consent**, reads it, and clicks **Consent and import** or **Decline**. Once consented, it's imported automatically as the requester; if declined, "… won't be imported, and none of its data will be stored. The requester can remove the personal information columns and import again."
- **Properties already consented to** don't need consent again next time: ""Phone" has already been consented to; no consent needed this time. The interface and agents only see masked values."
- **Withdrawing**: the Owner clicks **Withdraw** under "Personal information you've consented to store": "Once withdrawn, the phone numbers on every object in "Customer" are cleared immediately… and neither agents nor the interface can see them again; the rest of the data is kept. To store this information again, consent has to be given again."
- **Properties not marked as personal information are stored as-is**, and the interface and agents can see the original values; to mask them, first mark them as personal information in the type.

## What you'll see when it's done

- The imported objects appear on the Objects tab; the type drawer's data status is "Has data," and the first few records appear in the sample data.
- When you ask about them in a conversation, Kumi's work card says "Queried Marketing initiative · 312 records · Maintained in Kumi."
- The item "Upload Marketing initiative to answer" disappears from the "Data connections" list on the overview, and more benchmark questions can be answered.

## Common situations and limits

- **More than 5,000 rows**: "The file has 6,200 rows, but up to 5,000 can be imported at once. Split it into several files."
- **Not a spreadsheet file**: "Only CSV, Excel (.xlsx), or JSON tables can be imported."
- **Total rows**: a first or last row that's the sum of the other rows is recognized by its structure and skipped, not treated as a record.
- **Dates without a time zone**: interpreted in the time zone set in the ontology settings.
- **Import interrupted**: it shows "Import stopped: …," and the batches already written are kept; import the same file again, and rows matched by primary key are updated rather than added twice.
- **Importing is one-off**: it isn't synced on a schedule; when the spreadsheet is updated, import it again to update existing objects by primary key.
- **Live queries show at most 1,000 records**: when a list of platform objects exceeds that, only the first 1,000 are shown; narrow the date range or add filters. Metric calculations aren't limited by this (up to 20,000 records).
- **Objects from platforms can't be changed in Kumi**: to change the data, change it in the source system; for operations such as pausing or changing budgets, use [actions](/en/ontology/actions/).

## If something goes wrong

- Numbers came in as different values (for example 1.234 became 1234): check the decimal point choice for that column; see [Wrong numbers, incomplete data, two people getting different results](/en/troubleshoot/answers/).
- The number of objects has hit the plan limit: see [Out of credits, at the plan limit, not enough seats](/en/troubleshoot/plans-limits/).

## Related articles

- [Bring in the spreadsheets your team maintains](/en/scenarios/team-sheets/)
- [Object types and properties](/en/ontology/types-properties/)
- [Validation rules and AI instructions](/en/ontology/constraints-guidance/)
- [Segments, grouping rules and owners](/en/ontology/segments-owners/)
