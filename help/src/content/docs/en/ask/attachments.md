---
title: "Upload attachments and spreadsheets: exact references and personal data masking"
description: Bring spreadsheets, images and documents into a conversation. Kumi reads every row and references specific cells when calculating; personal information such as phone numbers, email addresses and ID numbers is masked before it reaches Kumi.
type: how-to
audience: human
assets: [conversation, file]
capabilities: [C10, C11]
philosophy: [traceable-numbers, your-permissions]
roles: [owner, editor, member]
verified: 2026-10-25@fff2ba85
---

Attachments are files you bring to Kumi with a message: a campaign report exported from an ad platform, a member list, a screenshot of a creative, a competitor's plan. Spreadsheet attachments (CSV, TSV, XLSX, JSON) are read by Kumi as structured rows; every number on a card references a specific row and column, and totals and averages are calculated exactly over the whole sheet. For example, Kobayashi in operations drags "Singles' Day member list.csv" into the input box and asks "How much did Gold members spend in total, and who are the top 10?" Kumi reads 3,200 rows, gives the total from whole-sheet statistics, and lists the top 10 in a table. The phone numbers and email addresses in the list were masked as "***9572" and "a***@example.com" before reaching Kumi, so the original values never appear in the answer or the conversation record.

Uploading attachments means "bring what's missing": when data isn't connected to a system yet, answer the question with a spreadsheet first instead of waiting for an integration (see [Answer first, build later](/en/philosophy/answer-first/)). Numbers in attachments need a source just like platform data; Kumi won't estimate a total from memory (see [Get it right, and be able to say how it was calculated](/en/philosophy/traceable-numbers/)). Personal information is masked automatically because Kumi acts with your permissions and should only see what it needs for the job (see [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)). Attachments are saved with the conversation as part of that asset; spreadsheets you use often are better saved to the Library or imported into the ontology, where they become team assets.

:::note[Before you start]
- **Who can upload**: Owners, Editors and Members. Viewers can't send messages or upload.
- **Limits**: up to 8 attachments per message; each file no more than 20 MB; a message's attachments no more than 40 MB in total.
- **Which files can be read**: Kumi reads spreadsheets (CSV, TSV, XLSX, JSON) directly as rows. Plain text files are read in full when each is no more than 64 KB and the message's total is no more than 160 KB. Images are shown to Kumi directly when the current model supports images. PDF, Word and similar files, and larger text, need code to be run in the execution environment. Running code is a built-in Kumi capability with no switch: it works when the platform has enabled the execution service; when it hasn't, **Workspace settings → Kumi assistant → Permissions & execution** says "The platform hasn't enabled the execution service yet, so Kumi can't run code or work with files for now. Contact your platform admin."
:::

## The fastest way: drag it in and ask

Drag a file into the input box (or paste it, or click **+ → Upload attachments**), then ask as usual:

> This is last week's report exported from Meta. Calculate ROAS by campaign and flag the ones below 1.5.

> How much did Gold members in the list spend in total? Who are the top 10?

> This is the lead list exported from our CRM. Show me cost per lead and closed deals for each channel.

> The second sheet in this spreadsheet is returns. Calculate the return rate by category.

> Look at this creative screenshot. Is the headline text over 40 characters?

Kumi writes "Read "Singles' Day member list.csv": rows 1–200 of 3,200" in the work card, then shows cards.

## What Kumi does, what you do

| Stage | Kumi does | You do |
|---|---|---|
| Uploading | Starts uploading as soon as you pick the file, with progress shown | Wait until everything has uploaded, then send |
| Reading | Reads the spreadsheet as rows and columns, with the first row as the header; gives the total, average, minimum and maximum for numeric columns across the whole sheet | Tell it which sheet and which columns to look at |
| Masking | Recognizes personal information columns and formats and masks them before they reach Kumi | Nothing |
| Calculating | Takes totals and averages straight from the whole-sheet statistics; cards reference the specific rows read | Look at the cards and sources |
| Answering | States how many rows it read and whether it read only part | Have it keep reading when needed |

## Upload step by step

1. In the input box, click **+ → Upload attachments** and choose files; you can also drag files into the input box, or paste a screenshot or files copied from a folder.
2. Attachment tags appear above the input box with progress such as "Uploading 42%." Images show a thumbnail.
3. If a file fails, its tag says "Couldn't upload"; click the retry icon to upload again, or click **×** to remove it.
4. Once everything has uploaded, write your question and send. While attachments are still uploading, the send button is unavailable and the bottom bar says "Uploading attachments — you can send once they're done."
5. Sent messages show their attachments above them; click an attachment to download it, or an image to view it larger.

You can also add attachments while Kumi is running: for example, if Kumi asks you for a spreadsheet, upload it and click **Interject**, and the attachment is sent with the interjection.

## How spreadsheets are read and referenced

| Rule | Details |
|---|---|
| Header | The first row is the header; empty headers are named `col_1`, `col_2`, and duplicates get `_2` |
| Numbers | Plain numbers become numbers; "1,234," "12%" and "¥1,200" are kept as-is and are still recognized when checking |
| How much is read at a time | 200 rows by default, up to 500; one read returns no more than 64 KB, and beyond 60 columns only the first 60 are read. If it can't read everything, Kumi keeps reading, and the work card says "Read "list.csv": rows 201–400 of 3,200" |
| JSON that isn't table-shaped | Read as-is, only the first 64 KB |
| Sheets | XLSX reads the first sheet by default; you can say "look at the second sheet" or name the sheet |
| Whole-sheet statistics | Numeric columns (where at least 80% of non-empty cells are numbers) get whole-sheet total, average, minimum and maximum; when Kumi gives a total or average it copies these rather than adding rows up itself |
| Group and summarize | Group by a column, filter, then total, count or average (how many deals each channel closed, how many conversions each content type brought). Kumi calculates right on this sheet, with no import first; personal information is masked before it calculates; the work card says ""CRM_leads.csv": 4 groups" |
| Exact references | Numbers on cards reference the specific cells read, for example "Spend" in row 4; the attachment itself doesn't count as a source and must be read first |
| Personal information columns | Not included in whole-sheet statistics |

For spreadsheets you use often (such as a member list updated monthly), have Kumi import them into the ontology so you don't have to upload each time; see [Objects: view, export and import from uploaded spreadsheets](/en/ontology/objects-import/).

## How personal information is masked

The content of spreadsheet and text attachments is masked before it reaches Kumi. Kumi never gets the original values, so they don't appear in answers, cards or the conversation record either. Spreadsheets are checked three ways:

| How it's detected | What it recognizes | How it's masked |
|---|---|---|
| By column name | Column names like "mobile," "phone," "email" | The whole column is masked, keeping a small recognizable part: "***9572," "a***@example.com" |
| By column name | Column names like "ID number," "ID," "passport," "address," "bank card," "birthday" | The whole column is masked entirely as *** |
| By content | When the column name doesn't make it clear, Kumi judges from the header and content whether the column is personal information | Contact details keep a small part; ID numbers, birthdays and the like are fully masked |
| By format | Columns not recognized by the first two methods are checked cell by cell by format: mobile numbers, international phone numbers starting with +, email addresses, 18-digit Chinese ID numbers and so on | Masked by format |

- **Names aren't masked**: questions like "Who are the Gold members?" need names.
- Plain text attachments (such as TXT files or a copied list) are masked by format: mobile numbers, international phone numbers, email addresses, ID numbers and the like.
- Masking works the same for every way Kumi reads assets: uploaded spreadsheet and text attachments, files and data tables you @-reference, and content Kumi finds by searching the Library.
- **When nothing is masked**: images such as screenshots are shown to Kumi as-is, so personal information in them isn't hidden. For PDF, Word and similar files processed in the execution environment, Kumi sees the original file while processing, and only phone numbers, email addresses and ID numbers recognized by format in the results are masked.
- Masking only applies to what Kumi sees: the original file is still saved in the conversation, and anyone who can see the conversation can download it.
- If you need to look someone up by their full phone number, you can't once it's masked. For that kind of need, import the data into the ontology and mark that property as personal information in the type, so the Owner decides who can see the original values; see [Data security and privacy](/en/account/privacy-security/).

## What you'll see when it's done

- Attachment tags above the message, which you can download.
- A step in the work card such as "Read attachment" or "Read "file name": N rows."
- "Source:" at the bottom of the card points to the step that read the attachment; when there are personal information columns, the card shows the masked values.

## Common situations and limits

- **File too large**: you're told right when you pick it: ""report.xlsx" is larger than 20 MB," and that file isn't uploaded. Remove columns you don't need or split it into several files first.
- **Too many attachments**: more than 8 shows "A message can have at most 8 attachments."
- **Attachments never sent**: attachments uploaded on Home and not sent within 24 hours expire; sending then shows "The attachment doesn't exist or has expired. Please add it again."
- **Sent attachments can't be removed**: attachments are saved with the message in the conversation; to delete them, you have to move the whole conversation to Trash.
- **Files that can't be read**: when the platform hasn't enabled the execution service, Kumi can't read the content of PDF, Word and similar files, and says why in the answer. The workspace Owner can't change this either; contact your platform admin.
- **Number checks**: totals and averages Kumi gives in its answer are checked against the whole-sheet statistics, and the answer is rewritten if they don't match.
- **Spreadsheets don't update on their own**: Kumi reads the copy you uploaded this time, once. When the sheet has new data, upload the new file in the conversation and ask again; automations and other conversations can't see files you uploaded in this one.

## If something goes wrong

If uploading fails or a file can't be read, see [Apps that won't build or open, skill script errors, missing environment variables](/en/troubleshoot/apps-skills/); if numbers don't match the spreadsheet, see [Wrong numbers, incomplete data, two people getting different results](/en/troubleshoot/answers/).

## Related articles

- [The input box: "+", @, /, thinking level and approval mode](/en/ask/composer/)
- [Interactive cards](/en/ask/cards/)
- [Data security and privacy](/en/account/privacy-security/)
- [Scenario: your team's spreadsheets](/en/scenarios/team-sheets/)
