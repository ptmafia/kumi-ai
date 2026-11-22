---
title: "Add code tags to landing pages: GTM, ad pixels and page code"
description: Add GTM or custom code once on a Library folder and every landing page inside picks it up; a single page can turn off inherited tags and add its own code. Changes take effect immediately — no republishing.
type: how-to
audience: human
assets: [app]
capabilities: [P15]
philosophy: [one-gate, your-permissions]
roles: [owner, editor]
verified: 2026-11-22@c198fe24
---

By the end of this article your landing pages carry analytics and ad code automatically, without adding it page by page. Say your team keeps all its Singles' Day landing pages in a Library folder called "2026 Singles' Day": add a GTM container `GTM-K7Q2M9` and a Meta pixel snippet to the folder, and every landing page in it — now and later — carries them. One page is for existing members and shouldn't count toward ad conversions, so in that page's **Code** you turn the Meta pixel **Off on this page**; another page needs a LINE Tag as well, so you add it to that page's own code. The moment you save, pages already live switch to the new code — no republishing.

Tracking code used to be pasted into each page's source: changing a GTM container meant editing dozens of pages, missing one meant missing data, and nobody could say who changed what on whose page. Code tags turn this into a setting on a folder: tags add up from the root down to the page's folder, and each page clearly lists which tags it inherits and from which folder. Because a change hits live pages immediately — possibly other people's — the affected pages are listed for you to confirm before saving, and every save is audited (see [Every consequential action goes through one gate](/en/philosophy/one-gate/)). Which folders you can change follows your permissions in Kumi (see [One Kumi, working within your permissions](/en/philosophy/your-permissions/)).

:::note[Before you start]
- **Who can do this**: changing code tags on a folder needs workspace **Editor** or above plus edit access to that folder (only then does the menu show **Code tag settings…**); changing one page's code needs edit access to that page.
- **Limits**: each folder and each page can have up to 30 tags, 64 KB in total.
- **GTM**: only the container ID (`GTM-` plus uppercase letters or digits); the code is generated for you.
:::

## The fastest way: say it in a conversation

In the AI panel on the right of the landing page editor (this page's code only):

> Add a LINE Tag to this page at the end of body: (paste the code)

> This page shouldn't inherit the Meta pixel.

> Which code does this page carry right now?

If the page isn't published, the change is made directly; if it's published, Kumi always shows a confirmation card listing the change, and it only takes effect when you click **Allow**. Kumi doesn't change folder code; it points you to the Library.

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Expands a GTM container ID into the official code (a script in the head plus noscript at the start of body) | Enter the container ID |
| Validates custom code: code placed in the head can't close the head early | Choose the position and paste the code |
| Adds tags up from the root to the page, then the page's own | Decide which folder gets the tag |
| Lists other people's published pages a save would change | Confirm with **Save anyway** |
| Injects the new code when serving Kumi-hosted pages; redeploys pages on standalone sites from their published version | Check the result and retry failures |
| Audits every save | — |

## Add code tags to a folder

1. Open the **Library**, and on the folder's row click **⋯ → Code tag settings…**.
2. Click **Add code tag**:
   - **Add a GTM container**: enter the **GTM container ID** and a name (e.g. Site-wide GTM).
   - **Add custom code**: enter a name (e.g. Meta pixel), paste the code, and choose the **Position**: **head**, **Start of body** or **End of body**.
3. Click **Save**. If it would change pages others have published, "This changes pages others have published" appears first, listing them (pages you can't see are only counted); click **Save anyway**. The button then reads **Save and update**.
4. **Reorder**: drag, or use Space to pick up, arrow keys to move, Space to drop (Esc cancels, Alt + up/down moves one step). Order matters: earlier tags are injected first.
5. **On / off**: each tag has a switch; turned-off tags stay in the list.

Every action (add, edit, delete, drag, toggle) saves immediately; a failure reverts only that action. The top of the dialog shows progress and results of the live update. The folder's row shows "N code tags" on its second line.

## Turn off or add code on one page

1. Open the landing page editor and click **Code** in the left panel. The top part is **Code tags**; below is the existing **Page source**.
2. **Inherited from folders**: lists each tag from parent folders, labeled "From "X"". To drop one, turn off its switch (**Off on this page**, shown struck through); turn it back on any time. Tags turned off in the folder show "Turned off in the folder" and can't be changed here.
3. **This page's code**: click **Add code tag** to add this page's own GTM or custom code, edited in the dialog. On a published page the save button reads **Save and update**.

## When changes take effect

- **Kumi-hosted pages**: immediately on save — the code is injected when the page is served; no republishing, no new version.
- **Pages on a standalone site**: automatically redeployed from the published version. A change to the page's own code redeploys it right away; a change to folder code updates in the background, up to 200 pages per run. The result appears at the top of the dialog: "Live pages updated", "Updated N live pages, M failed" (listing the failures), "Updated N live pages; M haven't been updated yet" (with **Continue updating**), or "Couldn't update live pages" (with the reason and **Retry update**). You can leave and come back to it.
- **Pages not yet published**: "It takes effect once the page is published".
- **ZIP**: ZIP downloads include the merged code. The editor canvas, version previews and copies to the Library don't (code doesn't run in the editor).
- After a page or folder is moved, its inheritance changes and updates immediately too.

## What each setting means

| Setting | Meaning | Default | What changes |
|---|---|---|---|
| **GTM container ID** | Only the ID; the code is generated | — | Can't save if the format is wrong |
| **Position** | head / Start of body / End of body | head | Only tags like script, style, meta and link belong in the head; anything else gets "Placed in the head, this code would close the head early" — move it to the start or end of body |
| **On** | Whether the tag is active | On | Off stops it on every page that inherits it |
| **Off on this page** | Turn off one inherited tag for this page only | Not off | Only affects this page; turn it back on any time |

## Things to know

- **Code doesn't follow versions**: page code, like folder code, takes effect immediately; rolling back to an old version keeps the current code.
- **Third-party code can't use cookies on Kumi-hosted pages**: Kumi-hosted pages run in an isolated environment; with code tags, https scripts may load, but third-party code reading or writing cookies or local storage fails, so analytics may undercount. Publishing on your own domain removes this limit. While the page is on a Kumi address, the editor's Code panel says so too.
- **Parent folders you can't see**: without view access to a parent folder, you only see "You don't have access to this folder, so its name and code are hidden".
- **Only new or changed tags are validated**: old saved tags pass as they are, so one bad old entry doesn't block the whole save.
- **"Managed by the system"**: tags with a lock are maintained by the system and can't be edited, deleted or dragged.
- **Concurrent edits**: if it changed elsewhere, you're told and it reloads; nobody's fresh save is overwritten.

## FAQ

<details><summary>Why isn't "Code tag settings…" in the menu?</summary>

You need the workspace Editor role or above, and edit access to the folder. Ask the folder's owner to share it with you as "Can edit".
</details>

<details><summary>After adding GTM, the page audit shows lots of third-party requests?</summary>

GTM loads whatever tags are configured in the container. Check each is intended; turn off the ones you don't want in GTM, or turn them **Off on this page**.
</details>

<details><summary>Can Kumi change folder code?</summary>

No. Folder code affects many pages at once, possibly other people's, so only a person can change it in the Library dialog. Kumi only reads inherited code and changes this page's code.
</details>

## Related articles
- [Turn ad clicks into results with landing pages](/en/apps/landing-pages/)
- [Set up landing page SEO and sharing](/en/apps/landing-page-seo/)
- [Import an existing page](/en/apps/import-page/)
- [Audit log, data and storage, deleting a workspace](/en/team/audit-data/)
