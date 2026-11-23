---
title: Import Ptengine profiles
description: Sign in to Ptengine once in Kumi and import the profiles (tracked sites) you need as assets. The ontology connects to Ptengine data right away, who can use it follows Kumi sharing, the connection credentials renew automatically, and one reconnect restores them if they stop working.
type: how-to
audience: human
assets: [connection, ontology]
capabilities: [D15, D16]
philosophy: [answer-first, your-permissions, everything-is-an-asset]
roles: [owner, editor]
verified: 2026-11-22@c198fe24
---

By the end of this article your workspace has one or more Ptengine profile assets, and Kumi answers questions about site visits, sources, landing pages and leads straight from them. Say one marketer runs both the UK and Japan sites: sign in to Ptengine once in Kumi, tick "CICA Lab UK" and "CICA Lab JP", and import them. The shared ontology connects to the first profile's data (the UK site) on the spot; when you ask about the other profile — "which landing page on the Japan site had the highest bounce rate last week?" — Kumi queries Ptengine directly for the Japan profile (the ontology connects to one profile at a time; to switch it to the Japan site, change it in the ontology settings, see below). From then on, whether teammates can use these profiles' data depends on how they're shared in Kumi — nobody needs to sign in to Ptengine themselves.

Compared with [Connect Ptengine](/en/data/ptengine/) (via MCP, authorized per account), importing profiles is the more direct route: Ptengine is a sister product, so Kumi calls Ptengine's read endpoints directly — no tools to install or pick. Once a profile is an asset (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)), it can go into folders, be shared, and show its connection status in the Library. The Ptengine sign-in is used only at import time; after that, who can see and use it follows Kumi permissions entirely (see [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)). After import the ontology can answer right away, with nothing else to build first (see [Answer first, build later](/en/philosophy/answer-first/)).

:::note[Before you start]
- **Who can do this**: workspace **Owners** and **Editors** can import (the Library's **New** menu only shows for them). Reconnecting needs manage access to the profile (whoever imported it, or someone it's shared with as "Can manage"). Using a profile's data only needs being able to see it.
- **You need**: the email and password of a current Ptengine account. If you sign in to Ptengine with Google, set a password in Ptengine first; legacy Ptengine Insight accounts can't be used.
- **Reads data, writes only what Kumi made**: Kumi reads Ptengine data. The only things it writes to Ptengine are things made in Kumi — a page's block configuration when the page is published to the profile's domain, A/B tests you confirm on a confirmation card (see [Run an A/B test on a landing page](/en/apps/ab-tests/)), and on-site messages you confirm for delivery (popups and sticky bars made in Kumi; see [Say different things to different people with on-site messaging](/en/apps/onsite-messaging/)). Other pages on your site, popups you built yourself in Ptengine and the profile's tracking settings aren't changed.
- You sign in on the Kumi web page; API keys can't import.
:::

## Import step by step

1. **Open import**: in the **Library** header, **New → Import Ptengine profiles…** (when you filter by profiles, the empty state has this button too).
2. **Sign in to Ptengine**: enter **Ptengine email** and **Password** and click **Sign in**. The password is used only this once; Kumi doesn't store it.
3. **Two-factor verification** (if the account has it on): enter the 6-digit code from your authenticator app (Google Authenticator or similar) and click **Verify**.
4. **Choose profiles to import**: the profiles this account can see are listed (name, profile ID, tracked domains). With 3 or fewer not yet imported, all are ticked by default; with more than 8 you can **Search by name, ID, or domain**; **Select all not yet imported**. Profiles already imported show **Imported** with **Open**; ones in Trash say "Restore it from Trash in the asset library to keep using it". Click **Import N profiles**.
5. **Import complete**: lists what was imported and skipped ("N were already imported and weren't imported again", "N are no longer visible to this account and weren't imported") and whether the ontology was connected:
   - "The ontology's Ptengine data source is connected and uses "X": questions about visits, sources, landing pages, and leads now pull straight from Ptengine" — if the shared ontology had no Ptengine site yet, the first imported profile is chosen automatically;
   - "The ontology keeps using the Ptengine site it already had ("X"). To switch to a newly imported one, change "Ptengine site" in the ontology settings";
   - "Couldn't connect it to the ontology automatically. Choose the imported profile as "Ptengine site" in the ontology settings".

   If the shared ontology has no Ptengine data yet (for example you made landing pages or forms first, so it only has the types they added), the import also applies the Ptengine data pack: if nobody has built the ontology yet, it's connected with default definitions right away, and the home page shows "Ptengine connected — ask away", just like a new workspace; if the ontology was built by someone, the pack goes into the ontology draft with "The site is selected and the Ptengine data pack has been added to the ontology draft: review and publish N changes in the ontology, then data can come from Ptengine" — click **Review in ontology** and publish.
   When you imported just one, there's **Open profile**.

   This step is also a setup checklist: Kumi gets the ontology, tracking code, domains and new analytics ready in the background and marks the items that need you; see [Finish setup after importing a profile](/en/data/ptengine-setup/).

## What Kumi does, what you do

| Kumi does | You do |
|---|---|
| Exchanges your email and password for connection credentials, stores them encrypted, never stores the password | Sign in once; enter the code if you use two-factor |
| Imports based on the server's own fresh list; each profile is imported only once per workspace | Tick the profiles to import |
| Connects the first imported profile if the shared ontology has no site yet | Change it in ontology settings if needed |
| Applies the data pack if the ontology has no Ptengine data yet: connected directly if nobody built it, into the draft if someone did | For a built ontology: review and publish it |
| Renews credentials automatically when half their lifetime has passed, regardless of who's online | — |
| Marks "Needs reconnecting" if renewal is refused and notifies the profile's managers | Sign in again once with the same Ptengine account |
| Checks every data request: only this profile's own data can be queried | Decide who can use it through sharing |

## Profile details

Open a profile in the Library:

- **Connection status**: **Connected** ("Connected with the Ptengine account {email}; the credential renews automatically"), or **Needs reconnecting** with the reason (the credential expired, or Ptengine no longer accepts it — the account may have changed its password, been deactivated, or lost access to the profile).
- **Profile ID** (copyable), **Region** (Global (EN) / Japan (JP)), **Time zone**, **Connected account**, **Last connected**.
- **Tracked domains**: from Ptengine — only visits on these domains are tracked. To add or remove one, change it in the profile settings in Ptengine. The list updates when you reconnect, import this profile again, or click **Added in Ptengine, check again** on a domain, and the Ptengine registration of the domains assigned to this profile is recalculated with it.
- **Setup**: how far the things Kumi does in the background after import have got — connecting the ontology to Ptengine data, the tracking code, a suggested domain for landing pages, assigning existing domains with the same root domain to this profile, and checking whether the new analytics is enabled. Handle the items marked "Needs you", retry unfinished ones item by item, or click **Continue in chat**. What each item means and what to do: [Finish setup after importing a profile](/en/data/ptengine-setup/).
- **Tracking code**: add it to the `<head>` of every page on the site so Ptengine can track visits, clicks, and heatmaps; click **Copy code**.
- **Used in**: which ontology uses it as its Ptengine data source; if none, "Choose this profile as the "Ptengine site" in the ontology settings to use it".
- **Open in Ptengine**.

## Who can use a profile's data

- Profiles are shared with the workspace as "members can view" by default (like integrations); narrow or widen it under **Share…**, and inside a folder it follows the folder's sharing.
- People who can see a profile get its data in ontology queries, Kumi's answers and agents querying Ptengine. For people who can't see it, the source isn't available.
- Only people who can manage the profile can **Reconnect**, change sharing, or move it to Trash.
- Whether teammates have Ptengine accounts, or what they can do there, doesn't matter — Kumi fetches with the profile's credentials from import time and records which Kumi user is using it.

## Use it in the ontology and conversations

- **Ptengine site** in **Ontology settings** lists the profiles you can see in Kumi; whichever you choose is where data comes from. If there's also an MCP connection, imported profiles take priority, and the MCP connection is the fallback only for sites that weren't imported.
- The object types and metrics in the ontology are the same as in [Connect Ptengine](/en/data/ptengine/) (daily site visits, daily source visits, daily campaign visits, daily landing page visits, daily leads / conversions).
- Just ask in a conversation:

> Which landing page on the Japan site had the highest bounce rate last week?

> How many visits and leads did Meta ads bring this month? (UK site)

> Where did visits to the Singles' Day campaign page come from?

Kumi will "Query Ptengine" (read only) when needed; with several profiles, it asks which one to use.

## When the connection stops working

When Ptengine refuses a renewal (for example, the importer changed their password, the account was deactivated, or it lost access to the profile), the profile is marked **Needs reconnecting**, and the profile's managers get a notification: "The Ptengine profile "X" lost its connection, so the ontology and agents can't get its data for now. Open the profile and click "Reconnect" — signing in to Ptengine once restores it". Questions that need this profile's data say "The Ptengine profile "X" lost its connection. Ask the profile's manager to click "Reconnect" on the profile page and sign in to Ptengine again".

1. Open the profile and click **Reconnect…**.
2. Sign in with the same Ptengine account used for the import (another account is refused: "This profile is connected with the Ptengine account X. Sign in with X to reconnect it").
3. You'll see ""X" is reconnected", and the ontology and agents get data again immediately; permission settings aren't affected.

## Things to know

- **Sign-in errors**: "The email or password is incorrect. Try again" (it doesn't reveal whether the account exists); "This Ptengine account hasn't been set up for the current Ptengine yet"; "This Ptengine account is deactivated or not activated yet"; "This Ptengine account restricts sign-in by IP, and Kumi's servers aren't allowed. Add them to the IP allowlist in Ptengine, or use another account". Signing in too often means waiting a few dozen seconds.
- **Verification codes**: after 5 wrong codes you have to sign in again; use the latest 6 digits in your authenticator.
- **Profile-level two-factor**: if the profile has its own two-factor verification turned on in Ptengine, data requests fail until the connected account completes that profile's verification in Ptengine.
- **A profile used by the ontology can't be deleted**: "The Ptengine profile "X" is still the data source for Y. Change the Ptengine site in the ontology settings first, then move it to Trash".
- **Profiles in Trash can't be used**: after restoring, no reconnect is needed (unless the credentials expired meanwhile).
- **Site not imported**: if the site chosen in ontology settings isn't an imported profile and there's no MCP connection, you're told to "Import it from the asset library (New → Import Ptengine profiles), or switch to an imported site in the ontology settings".
- **Tracking code**: when a Kumi landing page is published to a domain that belongs to the profile, the profile's tracking tag is added automatically — you don't need to place it. Pages on your site that Kumi didn't make still need it installed as Ptengine describes.
- **Only what Kumi made can be changed through Kumi**: landing page block configuration (written when you publish), A/B tests and on-site messages (starting, updating and stopping delivery all need your confirmation). Domain registration, profile settings, other pages of your site themselves, and popups you built yourself in Ptengine can't be changed through Kumi yet.

## FAQ

<details><summary>A Ptengine profile shows "Needs reconnecting" — what do I do?</summary>

Ask the profile's manager to open it, click **Reconnect…** and sign in once with the Ptengine account used for the import. If that account can no longer see the profile in Ptengine, restore its access in Ptengine first.
</details>

<details><summary>I already connected Ptengine via MCP — do I still need to import profiles?</summary>

Not required, but recommended: once imported, the ontology fetches through the profile (ahead of MCP), and who can use it follows Kumi sharing rather than the authorization of whoever connected MCP. The MCP connection stays as a fallback for sites that aren't imported.
</details>

<details><summary>A teammate needs it too — do they need a Ptengine account?</summary>

No. Share the profile with them (members can view by default), and they can ask about its data.
</details>

<details><summary>Can I import profiles from another account?</summary>

Yes. Run **Import Ptengine profiles…** again and sign in with the other account. Each profile exists only once per workspace.
</details>

## Related articles
- [Connect Ptengine](/en/data/ptengine/)
- [Finish setup after importing a profile](/en/data/ptengine-setup/)
- [Connections: integrations, MCP, data packs, read and write](/en/data/connections-overview/)
- [What is an ontology: helping Kumi understand your business](/en/ontology/what-is-ontology/)
- [Add code tags to landing pages](/en/apps/landing-page-code/)
