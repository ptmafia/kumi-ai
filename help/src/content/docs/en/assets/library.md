---
title: "The Library: find, organize, preview, restore"
description: "The Library holds the team's pages, files, saved answers, data tables, apps and all kinds of configuration: filter by scope and type, search the content, organize with folders, preview and look back at versions, edit data tables, and restore anything deleted by mistake from Trash within 30 days."
type: how-to
audience: human
assets: [file, conversation, app]
capabilities: [L01, L03, L04, L05, L10, L12]
philosophy: [everything-is-an-asset, assets-as-context]
roles: [owner, editor, member, viewer]
verified: 2026-11-22@c198fe24
---

The Library is where the team's work comes together: saved answers and cards, pages and reports Kumi made, uploaded files, data tables apps write to, published apps, plus configuration such as ontologies, automations and skills. Here you can find them by type, organize them in folders, and search for a sentence in their content. For example, Zhou wants to find the conclusions of last month's Singles' Day review and searches the Library for "Singles' Day." The results include not just pages with "Singles' Day" in their name, but also saved messages that mention Singles' Day in their content. Zhou moves them into a "Promotion review" folder, then shares the whole folder with the brand team.

The Library is the "keeping" part of the loop: what Kumi makes settles here, gets combined into scenarios, and becomes Kumi's context (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)). When Kumi answers questions, it searches and reads the assets you have permission to view based on what you mean, so the better organized the Library, the more accurately Kumi finds past conclusions (see [Assets are context](/en/philosophy/assets-as-context/)). After reading this, you'll be able to find any asset in the Library, organize folders, preview and look back at versions, manage data tables, and restore things deleted by mistake from Trash.

:::note[Before you start]
- **Where it is**: the "Workspace" menu at the bottom of the sidebar → **Library**. You can also press ⌘K (Ctrl+K on Windows) to search directly.
- **Who can do what**: Owners, Editors and Members can save assets and organize assets they can edit; **New** in the header (folder, design guidelines, import Ptengine profiles) is only available to Owners and Editors; Viewers can view and download assets shared with them but can't change or delete them.
- **Plans**: the Library itself isn't limited by plan; the number of rows in app data tables is capped by plan.
:::

## The fastest way: just ask Kumi

> Save this review in the "Weekly reports" folder in the Library.

> Find the return rate mentioned in last month's Singles' Day review.

> Use the format of @Last week's ad review to write this week's.

For the second one, Kumi searches the Library, with steps such as "Search assets for "Singles' Day review": 3 results" and "Read "Singles' Day review"," then quotes the original text in its answer.

## What Kumi does, what you do

| Stage | Kumi does | You do |
|---|---|---|
| Putting things in | Files Kumi generates and saves in the execution environment, and apps it publishes, go into the Library automatically; pages previewed in a conversation are only saved when you click **Save to Library** | Click **Save to Library** on good answers and good cards |
| Finding | Searches the assets you have permission to view based on what you mean when answering | Search and filter in the Library, or specify with **@** |
| Organizing | — | Create folders, move, rename, write descriptions |
| Cleaning up | Content in Trash is deleted for good automatically after 30 days | Delete, restore, empty Trash |

## Find assets

![The Library: folders, pages, files and apps together, with preview and search](/screenshots/en/library.webp)

1. Open the Library. The page says "All your team's assets live here. Organize them into folders and share them with members."
2. Narrow things down with the filters at the top:

   | Filter | Options | Notes |
   |---|---|---|
   | Scope | All, Mine, Shared with me, Trash | "Mine" is what you own; "Shared with me" is what others own and you can see (shared with you individually, open to workspace members, or in a folder shared with you) |
   | Type | All types, Page, File, App, App template, Eval set, Review, Message, Data table, Conversation, Agent, Skill, MCP, Integration, Memory, Ontology, Automation, Layout, Plans, Landing pages, Components, Forms, Design guidelines, Profile, Domain, A/B test, On-site messaging | At the top level, in "Mine" and when searching, "All types" excludes conversations (it reads "All types (excluding conversations)"); to see conversations, choose "Conversation" |
   | Sort | Recently updated, Name, Size | Folders always come first |

3. Type keywords in "Search assets." Search matches names, descriptions, file names, and the body text of pages and saved messages; spaces in names can be left out (searching "Singles'Day" also finds "Singles' Day ads").
4. The list columns are "Name," "Owner," "Sharing," "My access" and "Updated." "Sharing" says how open the asset is to others, for example "Private," "Members can view," "Follows folder" or "Public link (anyone can view)"; "My access" says what you yourself can do (Can view, Can edit, Can manage), and hovering that cell shows "My access: Can edit." When the window is narrower than 1100 pixels, the Owner, Sharing and My access columns collapse.
5. Click a row to open it. Pages, files, messages and data tables open on the asset detail page; configuration such as agents, skills, ontologies and automations goes to its own management page.

## Images

**Image** in the header opens the image view ("Library › Image"): a grid, source filters (Uploaded, From pages, From Figma, AI generated, Not used), grouping by use, where each image is used, replace everywhere and the image trash. Images auto-saved from external links, Figma and AI generation don't appear in the "All types" list by default — only here. See [Manage images: upload, pick and replace everywhere](/en/assets/images/).

## Organize with folders

1. Click **New → Folder** in the header (only Owners and Editors have this menu) and enter a name. Folders can be nested. The same menu has **Design guidelines…** (see [Create design guidelines](/en/assets/design-specs/)) and **Import Ptengine profiles…** (see [Import Ptengine profiles](/en/data/ptengine-profiles/)).
2. In the row menu for the asset ("Actions for name"), choose **Move to…**.
3. In the "Move to" dialog, choose the target folder: at the top is "All assets (top level)," then "Recently moved to," then all folders; you can search by name, path or pinyin.
4. Below, choose "Sharing after the move": **Follows folder** (when moving out to the top level, **Restore default sharing**) or **Keep current sharing**. The dialog spells out the effect, for example "After the move it follows the folder "Promotion review". Everyone in the workspace: Can view." When access would narrow, it says so in a warning color, "This narrows access: …," listing who would lose access, and the button becomes **Move (narrows access)**; when access would widen, that's stated too.
5. Click **Move**.

Folders, pages, files, messages, conversations, apps, app templates, eval sets, agents, skills, MCP, integrations, plans, landing pages, components, forms, design guidelines, profiles and on-site messages can go into folders. Landing pages in a folder inherit the folder's code tags (**⋯ → Code tag settings…** on the folder's row; see [Add code tags to landing pages](/en/apps/landing-page-code/)). Ontologies, automations, memory and layouts can't.

The folder you most recently moved something into becomes the default location for saving answers and cards from conversations. This default is remembered in your browser on this device, so on a different computer or browser you'll need to move something once again.

## Preview, versions and download

On the asset detail page:

- **Pages**: two views, "Preview" and "Code"; you can open in a **New window** and **Download**.
- **Files**: images, PDFs and the like preview directly; PDFs the browser can't embed prompt you to click "Download" or "Open in new window"; types that can't be previewed on the page say "Files like "name" can't be previewed here. Click "Download" in the top right and open it in a desktop app."
- **Project package (zip)**: you can see "Files," or switch to "Run preview" and click **Start preview** to run the project in the execution environment; it closes automatically after about 30 minutes with nobody viewing it. Starting a preview requires Owner or Editor permission.
- **Publish as app**: pages and project packages can be published with **Publish as app**, deployed once you enter an app name; see [Create an app](/en/apps/create-app/).
- **Versions**: the version picker in the header lists "Current · v3" and earlier versions such as "v2 · Saved 10/18 14:02." When you pick an old version, the page says "Viewing v2 (saved …). Older versions are read-only.," and **Back to current version** returns you. Changing the description also saves a new version.
- **Source**: assets that came from a conversation have "From conversation ↗" in the header; click it to go back to that conversation.
- **⋯ (Asset actions)**: rename, transfer ownership…, and **Move to Trash**.

## Data tables

Data written by apps becomes a "Data table" asset. On a data table's detail page:

- The top says "128 rows"; click **Filters** to add conditions ("Match all of these conditions"), choosing equals, contains, greater than, is empty and so on by column.
- Click **Add row** to add data; required columns must be filled in ("Checked against the table's structure. Required columns must be filled in.").
- Click **View row** or **Edit row** on a row to change it or **Delete row** ("This can't be undone.").
- Click **Export CSV** to download the current data.
- Some tables only let people edit rows they added, and say so: "In this table, people can only edit rows they added."
- Tables an app no longer uses say "The app no longer uses this table. The data is still here: you can view or export it, and delete it when you no longer need it."

When you @ a data table in a conversation, Kumi can query it by condition and summarize it by group. Adding or changing rows requires the workspace Owner to first turn on "Write to tables" under **Workspace settings → Kumi assistant → Permissions & execution** (off by default), and needs your confirmation every time.

## What each option means

| Option | Where | Default | What changes | Can you undo it? |
|---|---|---|---|---|
| Scope | Top of the Library | All | See only what you own, what others own, or Trash | Switch back any time |
| Type | Top of the Library | All types | See only one type | Switch back any time |
| Sort | Top of the Library | Recently updated | Sort by name or size; folders always first | Switch back any time |
| Sharing after the move | Move to… dialog | Follows folder | With "Keep current sharing," it doesn't follow the folder | Move it again, or change it in sharing settings |
| View version | Asset detail page header | Current version | See an old version (read-only) | Click **Back to current version** |
| Move to Trash | Asset actions menu | — | Moves it to Trash | **Restore** within 30 days |
| Delete permanently / Empty Trash | Trash | — | Deletes immediately | Can't be undone |

## What you'll see when it's done

- After creating a folder, moving or renaming, you'll see a notice such as "Moved," and the list updates immediately; assets moved into a folder show "Follows folder" in the Sharing column.
- After moving something to Trash, the notice has **Undo**; its row in Trash says "Deleted in N days," and hovering shows "Moved to Trash: time."
- After restoring, you'll see "Restored," and the asset goes back to its original folder.

## Deleting and Trash

| Type | After deleting |
|---|---|
| Pages, files, messages, conversations | Moved straight to Trash; the notice offers **Undo** |
| Folders | After confirmation, moved to Trash along with their contents |
| Ontologies | After confirmation, moved to Trash, with its objects and relationships deleted too; agents bound to it can no longer use it |
| A/B tests | Tests that aren't running move to Trash and can be restored (unless the page has another test by then); running ones (publishing, running, rolling out) must be stopped or rolled out first. **Delete test…** in the test's details deletes it for good, together with its record in Ptengine and the conclusion in your ontology — see [Run an A/B test on a landing page](/en/apps/ab-tests/) |
| On-site messages | Drafts and stopped messages move to Trash and can be restored; ones that are publishing, scheduled, live or updating must be stopped first. Deleting one for good also deletes the learnings it recorded in your ontology — see [Say different things to different people with on-site messaging](/en/apps/onsite-messaging/) |
| Other types (apps, agents, skills and so on) | After confirmation, deleted for good and can't be restored; published apps are disabled first |

Choose **Trash** as the scope in the Library: each row shows a countdown, "Deleted in 5 days," and hovering shows "Moved to Trash: time." Click **Restore** to put it back where it was; click **Delete permanently** to delete it immediately (can't be restored). **Empty Trash** only deletes what you yourself moved to Trash: "The 12 items you moved to Trash will be permanently deleted. This can't be undone. Items other people moved to Trash aren't affected." Content in Trash is deleted for good automatically 30 days after it was moved there.

## Common situations and limits

- **A colleague says they can't see an asset I saved**: new personal content is visible only to you by default. Open the sharing settings and change "Workspace members" to Can view, or add the person individually; see [Sharing and permissions](/en/assets/share-permissions/).
- **Opening a folder says "Folder not found"**: the folder was deleted, is in Trash, or hasn't been shared with you.
- **The asset is too large to edit its description**: it says "This asset is too large, so its description can't be edited here for now."
- **Not even the workspace Owner can see your private content**: private pages, files and conversations are visible only to you and people you've granted access.
- **Does Kumi look for material in the Library on its own?** Yes, but only within what you have permission to view. To specify a particular one, reference it with **@**. If the workspace Owner turns off "Read workspace assets" under **Workspace settings → Kumi assistant → Permissions & execution**, Kumi only reads what you @.

## If something goes wrong

If you can't see or edit something, or a link won't open, see [Can't see, can't edit, invite link not working, sign-in problems](/en/troubleshoot/access/).

## Related articles

- [Assets: static, dynamic, apps and capabilities](/en/assets/what-are-assets/)
- [Save answers, cards and pages as assets](/en/assets/save-answers/)
- [Sharing and permissions](/en/assets/share-permissions/)
- [Transfer ownership and hand over when a member leaves](/en/assets/transfer/)
