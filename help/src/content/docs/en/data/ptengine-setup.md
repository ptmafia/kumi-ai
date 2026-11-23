---
title: Finish setup after importing a profile
description: After you import a Ptengine profile, Kumi prepares ontology data, the tracking code, domains and the new analytics one by one in the background and lists them in a checklist; you only handle the items marked "Needs you".
type: how-to
audience: human
assets: [connection, ontology]
capabilities: [D16]
philosophy: [answer-first, you-decide, proactive]
roles: [owner, editor]
verified: 2026-11-24@37652817
---

By the end of this article the Ptengine profile you imported is fully in use: your ontology pulls data straight from Ptengine, landing pages published on your domain get the tracking code automatically and count toward this profile, and you can see section data in the editor. Say you just imported "CICA Lab JP". The last step of the import dialog reads ""CICA Lab JP" imported. Kumi is getting everything it can ready", followed by a checklist: the ontology is connected to Ptengine data, the tracking code needs nothing installed, your existing `shop.cicalab.jp` was assigned to this profile automatically because it shares a root domain with the tracked domain, it suggests putting landing pages on `lp.cicalab.jp`, and the new analytics is enabled. You only need to do the one or two items marked "Needs you" — for example, adding records in DNS.

## Why there's a checklist

Setting up a web analytics tool used to mean a string of chores: wiring the data into your metric definitions, installing the tracking code on every page, confirming which domains get tracked, finding out which features are enabled. Miss one and the data doesn't add up, often without anyone noticing for weeks. When you import a profile, Kumi already knows the profile's tracked domains and which domains and landing pages your workspace has, so it does what it can right away. For what it can't do (changing DNS, enabling features in Ptengine, confirming ontology changes), it tells you exactly which step is missing and where to click.

This is "answer first": right after importing you can ask about your data, without building a whole setup first (see [Answer first, build later](/en/philosophy/answer-first/)). Anything that affects others or needs your call — confirming ontology changes, adding DNS records, withdrawing an automatic assignment — is still yours to do (see [People only handle the checkpoints and confirmations](/en/philosophy/you-decide/)). Unfinished items don't quietly disappear: the checklist stays in the profile details, and Kumi can pick it up in a conversation (see [No need to ask: proactive "Today" and automations](/en/philosophy/proactive/)).

:::note[Before you start]
- **Who can do this**: anyone who can see the profile can see the checklist. **Retry** and **Check again** need Editor or above plus edit access to the profile. **Withdraw** for an auto-assigned domain needs manage access to the profile (the person who imported it, or someone it was shared with as "can manage").
- **You need**: to [import Ptengine profiles](/en/data/ptengine-profiles/) first. Setup starts automatically the moment the import finishes; there's nothing else to click.
:::

## The fastest way: say it in a conversation

> Finish setting up "CICA Lab JP".

> What's left in the Ptengine profile setup?

Kumi reads the checklist, retries the steps that can be retried (ontology data pack, auto-assigned domains, checking the new analytics), then tells you what's left and where to do it. Withdrawing an automatic assignment, reconnecting, confirming the ontology draft and adding a domain aren't done in the conversation; Kumi tells you where to click in the interface. 30 days after import the setup record is cleared, so this is no longer available in conversations; check the profile's status in its details.

## What Kumi does, what you do

| Checklist item | Kumi does | You do |
|---|---|---|
| Profile and connection | Saves the connection credentials and renews them automatically | Reconnect when the connection expires |
| Ontology | Adds the Ptengine data pack to the ontology; connects it directly if nobody has built the ontology yet | If the ontology was built by your team: review and publish it in the ontology |
| Tracking code | Adds it to landing pages published on the profile's domains | Nothing |
| Domain | Suggests a landing page domain based on the tracked domains | Add it and change DNS if you want to use it |
| Auto-assigned domains | Assigns existing domains with the same root domain to this profile and adds the tracking code to their pages | Withdraw if you don't want it |
| Pages on Kumi addresses | Tells you how many published pages don't count in Ptengine yet | Publish them on the profile's domain if you want them counted |
| New analytics | Checks read-only whether the profile has it enabled | Enable it in Ptengine if it isn't |

## Where to find the checklist

- **When the import finishes**: the last step of the import dialog is the checklist. Its title reads ""X" imported. Kumi is getting everything it can ready", and once everything is done, ""X" imported. Kumi has everything it can ready". If some items didn't finish, it says so and that you can retry them. When you import several profiles at once, each profile gets its own group. Items in progress update on their own without refreshing, and closing the dialog doesn't stop items running in the background — you can click **Later**.
- **The Setup card in the profile details**: come back anytime. Collapsed, it shows "3 / 5 done" and which items are left; once everything is done, it shows **Setup complete**.

Each item has a marker in front: **Completed**, **Needs you**, **Running**, **Not finished**, **Optional** or **Description**. Items that need you, failed, are in progress or are optional suggestions are expanded one per row; completed items are folded into one row, "Done (N): …".

## What each item means

### Profile and connection

"Profile added to the library; its connection renews automatically". If the connection expires, this item becomes "The profile's connection has expired": the ontology and agents can't get this profile's data for now. Someone who can manage the profile clicks **Reconnect** and signs in to Ptengine once to restore it (see "When the connection stops working" in [Import Ptengine profiles](/en/data/ptengine-profiles/)).

### Ontology

| You see | Meaning | You do |
|---|---|---|
| Ontology: Ptengine data connected | Agents pull visits, sources, landing pages and conversions straight from Ptengine | Go back to Home and ask |
| Ontology: Ptengine data pack added to the draft | Your team built the ontology, so Kumi doesn't change it directly; the pack waits in the draft for you to confirm | Click **Review changes in the ontology (N)**; data is available once you publish. Most items are standard Ptengine metrics, so you can confirm them all at once |
| Ontology: this profile's data is used automatically when the ontology is built | There's no ontology yet; it will use this data when built | Nothing |
| Ontology: uses data from "X" | The ontology is already connected to another profile; an ontology currently connects to one site | To use this profile instead, change **Ptengine site** in the ontology settings |
| Couldn't add the Ptengine data pack to the ontology | This step failed | Click **Retry** |

### Tracking code

"Tracking code: nothing to install" — Kumi landing pages published on this profile's domains include the profile's tracking code automatically. For pages on your site that weren't made in Kumi, install it following Ptengine's instructions (the profile details have **Copy code**).

### Domain

This item only appears when custom domains are turned on in Kumi.

- **Domain: we suggest hosting landing pages on lp.cicalab.jp** (optional): a subdomain suggested from the profile's tracked domains. Below it, a line says whether you'll need to change anything in Ptengine after adding it: "cicalab.jp is already tracked, so visits count right away — no change needed in Ptengine", or "Only you can change DNS. After adding it, register cicalab.jp in the Ptengine profile settings". Click **Add lp.cicalab.jp** to open the add domain dialog with the profile already selected.
- **Domain: add your own domain for landing pages**: when the suggested name is already taken, click **Add domain…** and enter your own.
- **Domain: start by adding your own domain**: this profile has no tracked domains in Ptengine yet; after adding one, register it in the Ptengine profile settings.
- **Domain: lp.cicalab.jp isn't connected yet**: it's been added but DNS isn't set up yet. Click **View setup guide**.
- **Domain: lp.cicalab.jp is connected**: landing pages published here include the tracking code automatically.

For adding a domain, changing DNS and publishing, see [Publish landing pages on your own domain](/en/apps/custom-domains/).

### Auto-assigned domains

Domains already in your workspace that aren't assigned to any profile and share a root domain with this profile's tracked domain (for example, the tracked domain is `cicalab.jp` and you already have `shop.cicalab.jp`) are assigned to this profile by Kumi, acting as the person who imported it. Pages already published on them are redeployed in the background with the tracking code. Each domain gets its own row:

- "It shares the root domain cicalab.jp, so it was assigned to this profile automatically. Adding the tracking code to its pages (2)" → when done, "Its pages now include the tracking code".
- If some pages didn't get it, the row says "Pages that didn't get the tracking code: N — retry from the domain details" and has **Retry update** (with many pages it works in batches and shows **Continue updating**).
- If the domain isn't connected yet, it says "It isn't connected yet — it takes effect once DNS is set up as the guide shows", with **View setup guide**.
- If you don't want it: click **Withdraw**. The domain goes back to "No profile", and its pages are redeployed without the tracking code. After withdrawing, **Revoke** puts it back. Domains you've withdrawn, or whose profile you changed yourself, are never auto-assigned again.
- If someone moved it to another profile in the domain details after setup, the row says "lp.cicalab.jp was moved to another profile". You can't undo that here; change it back in the domain details.

Only domains the importer can edit are assigned; the rest are skipped. You can withdraw and revoke in this checklist at any time, and a domain's profile can also be changed directly in its details.

### Pages on Kumi addresses

"Published landing pages still on a Kumi address: N": visits to these pages don't count in Ptengine. To count them, publish them on this profile's domain (change the address on the Publish page). This item is informational only and doesn't block anything.

### New analytics

Kumi uses the profile's credentials to check once, read-only, whether the profile has Ptengine's new analytics enabled:

- **New analytics is enabled**: once pages are live, you can see [section data](/en/apps/block-data/) in the editor.
- **New analytics isn't enabled yet**: section data and segments need the new analytics on this profile; basic data such as visits and sources isn't affected. Click **Enable in Ptengine** (opens in a new window), then come back and click **Check again**.
- **Couldn't check whether new analytics is enabled**: Ptengine didn't answer for now. Click **Retry**.

### Page view quota

The bottom of the checklist reminds you: landing page visits count toward the profile's monthly PV quota; if the quota runs out, the whole profile stops collecting data.

## What if something didn't finish

Each step succeeds or fails on its own: one failed step doesn't affect the others, and each has its own **Retry**. Retrying queues that step in the background again without redoing the parts already done. Common causes:

- "The person who imported this profile is no longer in the workspace": auto-assignment has to act as the importer, so ask someone with edit access to **Retry** from the profile details.
- "Someone just updated the setup. Try again.": a colleague just clicked the same button. Click again.
- Ptengine didn't respond for a moment: **Retry** later.

## FAQ

<details><summary>What should I do first after importing?</summary>

Look at the items marked **Needs you**. The two most common: if your team built the ontology, click **Review changes in the ontology (N)** and publish; if you want landing pages on your own domain, click **Add lp.…** and add the records in DNS. Kumi has done the rest, so you can go back to Home and ask about this site's data.
</details>

<details><summary>My domain was assigned to this profile automatically, but I never agreed to that?</summary>

Only domains in the workspace that never had a profile and share a root domain with the tracked domain are assigned, and all it does is add this profile's tracking code to their pages. If you don't want it, click **Withdraw**: the pages are redeployed without the tracking code, and a withdrawn domain is never auto-assigned again.
</details>

<details><summary>I closed the import dialog. Where did the checklist go?</summary>

It's in the **Setup** card in the profile details, where you can come back anytime; closing the dialog doesn't affect steps running in the background. You can also say "Finish setting up "X"" in a conversation.
</details>

<details><summary>What does it affect if the new analytics isn't enabled?</summary>

You can still ask about basic data such as visits, sources, landing pages and conversions. What's missing is per-section data and segments. After enabling it, click **Check again**.
</details>

## Related articles
- [Import Ptengine profiles](/en/data/ptengine-profiles/)
- [Publish landing pages on your own domain](/en/apps/custom-domains/)
- [Improve landing pages with section data](/en/apps/block-data/)
- [Changes, reviews, publishing, versions and rollback](/en/ontology/publish-review/)
