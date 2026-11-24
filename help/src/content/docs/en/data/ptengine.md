---
title: Connect Ptengine
description: Once connected, Kumi can answer where your website traffic comes from, which landing pages fail to hold visitors, and how many sessions and leads your ads brought in — and it watches your ad landing pages every day. Authorize once; read-only.
type: how-to
audience: human
assets: [connection, ontology]
capabilities: [D07, D15]
philosophy: [answer-first]
roles: [owner]
verified: 2026-11-22@c198fe24
---

Connecting Ptengine lets Kumi use Ptengine's official MCP server, with the Ptengine account you authorize, to read your site's daily sessions, sources, campaign parameters (UTM), landing pages and leads. Once it's connected, when the ad lead at "Kumi Demo" asks "Of the sessions Meta ads brought in during Singles' Day week, which landing page had the most bounces?", Kumi fetches sessions and bounces from Ptengine split by campaign parameter and landing page, matches them against Meta spend, and points out that the "Silver-Gray Runner · New arrival" landing page had a 71% bounce rate, 18 percentage points above the site average.

Ptengine doesn't use an integration. It uses MCP: the provider already offers a complete set of tools and standard authorization, and Kumi knows its official address and authorization method. You don't fill in any address or key; you just sign in to Ptengine and click consent once. It's the shortest path in [answer first, build second](/en/philosophy/answer-first/). This connection's authorization is read-only, and Kumi won't use it to change your site, popups or experiments. Once connected, Ptengine data joins the team's ontology: sessions, bounces, leads and ad spend are read side by side with the same definitions. With an ad platform connected too, Home "Today" lines the two up by campaign every day and alerts you when ads keep spending but the landing page can't hold the traffic (bounce rate jumps, or ad clicks don't reach the site). See [Home "Today"](/en/today/today/).

:::tip[A more direct route: import Ptengine profiles]
In the Library, **New → Import Ptengine profiles…** lets you sign in to Ptengine once and import the profiles you need as Kumi assets: the ontology connects to the profile's data on the spot, who can use it follows the profile's sharing in Kumi rather than one person's authorization, and with an MCP connection too, imported profiles take priority. See [Import Ptengine profiles](/en/data/ptengine-profiles/). What follows is the MCP route, which still works when no profiles are imported.
:::

:::note[Before you start]
- **Who can do this**: the workspace owner. Only the owner can add MCP servers. You authorize once and the whole workspace shares that authorization.
- **What you need**: an account that can sign in to Ptengine, with query access enabled for the site you want to analyze.
- **Read-only**: the authorization scope is read only (`query:read`).
:::

## The fastest way: tell Kumi in one sentence

> Connect Ptengine.

> Which landing page had the most bounces last week? (If it isn't connected yet, **Connect Ptengine** appears under the answer.)

> Connect Ptengine. I want to see the leads Meta ads brought in.

The page header shows **Connecting Ptengine** (or **Connecting MCP**), Kumi builds the MCP connection, and an authorization card appears in the conversation: ""Ptengine" needs authorization", saying "Click "Authorize", sign in and consent in the new window, then come back here and say "done"."

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Builds the MCP connection with Ptengine's official address (this step shows a confirmation card) | Click **Allow** on the confirmation card |
| Shows the authorization card | Click **Authorize**, sign in with your Ptengine account and consent |
| Lists the tools the server offers and recommends turning on the read-only ones | Confirm which tools to enable |
| Lists the sites you can see and the goals in each site; with Meta connected, picks the site on the same domain as your ad landing pages | Choose the **Ptengine site** yourself when it can't be matched; to see leads, also choose the **Lead / conversion goal** |
| Generates the ontology from the Ptengine data pack and returns to the conversation to answer | — |

## Connect step by step

1. **Say the sentence**, and allow the connection to be built on the confirmation card.
2. **Click "Authorize" on the authorization card.** Sign in with your Ptengine account in the new window and consent. If no window pops up, click "No window? Open the authorization page". After authorizing, it renews automatically, so you don't need to sign in again periodically.
3. **Once authorized, Kumi carries on automatically.** The authorization card changes to ""Ptengine" is already authorized" and "Kumi has been told to carry on.", and Kumi says on your behalf in the conversation ""Ptengine" is authorized. Please carry on with what you were doing." Only when this card isn't in the latest turn does it say "Say "done" in the conversation to continue."; in that case, go back to the conversation and say "done".
4. **Confirm which tools to enable.** Kumi recommends turning on all read-only tools (list sites, read the catalog, see which queries are available, run queries, view the current account) and shows a confirmation card. Once you allow it, they're available from the next message on.
5. **Choose a site and goal.** With only one site, it's used directly. With several sites and Meta connected, Kumi reads one page of your ads' landing-page links and picks the site on the same domain (the definitions note says "Site visits are the visits Ptengine counts for kumi.example"); if none or more than one match, pick one of the sites Kumi lists. To calculate leads and lead rate, also pick a goal, such as "Submit form".
6. **"Today" checks again right away.** With an ad platform connected too, Home "Today" looks at your ad landing pages without waiting for the next day.
7. **Once connected, ask away.** The Ptengine connection is under **Workspace → Connections → MCP**.

## What you can get by default once connected

Five object types appear in the ontology, all daily:

| Object type | What it shows |
|---|---|
| **Daily site traffic** | Sessions, visitors, pageviews and bounces for the whole website |
| **Daily traffic by source** | Split by source channel (ads, search, direct, referral, social…) |
| **Daily traffic by campaign (UTM)** | Split by the utm_campaign parameter, which is usually the ad campaign name |
| **Daily landing page sessions** | Sessions and bounces per landing page. When a landing page is a product page it carries the product handle, which can be matched to products if Shopify is connected |
| **Daily leads / conversions** | How many people completed the "Lead / conversion goal" each day, split by campaign parameter |

Metrics: Site sessions, Site visitors, Site pageviews, Site bounce rate, Average session duration (seconds), Sessions by source, Bounce rate by source, Campaign sessions, Campaign bounce rate, Landing page sessions, Landing page bounce rate, Leads, Lead rate.

## What each setting means

| Setting | Meaning | What changes if you change it |
|---|---|---|
| **Ptengine site** | Which website to look at (a site in Ptengine); pick it from the list once connected. When you click **Choose from your account**, the site on the same domain as your ad landing pages is preselected, with "Same domain as your ad landing pages (kumi.example), so it's selected for you"; if you picked another site, it says "Your ad landing pages are on kumi.example. To see visits from your ads, pick “Kumi Flagship”" | Ptengine numbers are fetched from the new site from then on; the site domain changes with it |
| **Lead / conversion goal** | Which Ptengine goal counts as a lead or conversion, for example form submission or order completed; choose the site first, then the goal | "Leads" and "conversion rate" are calculated with the new goal |

Both are in the ontology settings: in the **Settings** row under **Manage** on the shared ontology's overview page, click **Edit settings**.

<!-- shot: mcp-tools-approval | Ptengine's tool list in "Connections → MCP": each tool is marked "Read-only", with the confirmation mode at the end of the row -->

## What you'll see when it's done

- "Ptengine" appears under **Workspace → Connections → MCP** with the status **Connected** and "{selected} / {total} tools selected".
- Ask "Where did last week's site visits come from?", and Kumi answers from Daily traffic by source.
- With an ad platform connected too, Home "Today" gains an **Ad landing pages** category, and the follow-up questions under the first answer include "Last week, what was the bounce rate of visits from each ad campaign?".

Once connected, you can ask:

> Where did last week's site visits come from?

> Which landing page had the most bounces last week?

> How many sessions and leads did Meta ads bring in this month?

> How much higher is the bounce rate on the Silver-Gray Runner landing page than the site average?

## Common situations and limits

- **The ontology's data fetching doesn't depend on whether an agent has these tools ticked**: live fetching for the ontology uses this connection's authorization.
- **Bounce rate and average session duration are converted using session counts before being added up**, so combining several days or pages isn't a simple average.
- **When the authorization expires or the server can't be reached**, the answer says "The authorization for Ptengine has expired, so it wasn't used this time." and offers **Reauthorize Ptengine**. Questions unrelated to Ptengine aren't affected.
- **Read-only**: over MCP Kumi can only read. To have Kumi show popups or sticky bars on your site, or A/B test a Kumi landing page, use an imported profile — see [Say different things to different people with on-site messaging](/en/apps/onsite-messaging/) and [Run an A/B test on a landing page](/en/apps/ab-tests/). Popups you built yourself in Ptengine aren't changed by Kumi.

## Common questions

<details>
<summary>Kumi picked the wrong site?</summary>

Kumi only picks for you when your ad landing pages are on the same domain as exactly one site. If it isn't the one you want, open the ontology settings and click **Choose from your account** under **Ptengine site** to change it. When several sites share the domain, Kumi doesn't pick.
</details>

<details>
<summary>Authorization succeeded, but no numbers come back?</summary>

Ptengine enables query access site by site. Most likely this site hasn't been enabled yet; contact your Ptengine account manager.
</details>

<details>
<summary>Can Kumi change pop-ups or A/B tests in Ptengine?</summary>

The MCP connection can only read. For A/B tests there are two cases: landing pages made in Kumi can be A/B tested directly — first [import the Ptengine profile](/en/data/ptengine-profiles/), then click **New A/B test** on the landing page's **Optimize** tab. The test is created in the profile, Ptengine splits the traffic and calculates the win probability, and every step needs your confirmation; see [Run an A/B test on a landing page](/en/apps/ab-tests/). Popups work the same way: once the profile is imported, popups and sticky bars made in Kumi (on-site messages) are written to the profile and Ptengine delivers them to visitors, on Kumi landing pages or on pages of your own site that have the tracking code. Starting, updating and stopping delivery all need your confirmation; see [Say different things to different people with on-site messaging](/en/apps/onsite-messaging/). Popups and tests you built yourself in Ptengine, and the pages on your site that Kumi didn't make, can't be changed through Kumi yet. When Ptengine opens up write tools in the future, they'll appear after you click **Test connection** on the MCP connection page to refresh the tool list. Those tools default to confirming every time, and once bound as ontology actions they also go through confirmation cards.
</details>

<details>
<summary>Another workspace also needs Ptengine?</summary>

MCP connections and their authorization aren't copied to other workspaces. In that workspace, say "Connect Ptengine" again and authorize.
</details>

<details>
<summary>The connection page says "Couldn't connect when last used"?</summary>

The authorization expired or the server is temporarily unreachable. Click **Reauthorize** or **Retest**. For details, see [Connect MCP servers](/en/data/mcp-connections/).
</details>

<details>
<summary>I'm an editor. Why can't I connect Ptengine?</summary>

Only the workspace owner can add MCP servers. Ask the owner to say "Connect Ptengine" in a conversation; once it's connected, you can just ask.
</details>

<details>
<summary>Why are Ptengine's and GA4's session counts different?</summary>

The two tools count sessions differently (how sessions are split, which visits are filtered out), so a gap between the numbers is normal. Agree as a team which one is authoritative, and name the source when you ask, or set frequently asked metrics as the team default in the ontology. See [Define a metric](/en/ontology/define-metric/). Kumi's answer states which metric it used this time, and you can expand it to see how it was calculated.
</details>

<details>
<summary>If I change the lead goal, do past lead counts change?</summary>

Yes. Once the "Lead / conversion goal" changes, "Leads" and "Lead rate" are fetched again with the new goal, including for past dates. Answers saved to the Library keep the numbers from that time.
</details>

## Ads × site: what each site visit and lead costs

With an ad platform connected too, the ontology gains four definitions you can break down by campaign, channel or date:

| Definition | How it's calculated |
|---|---|
| **Click-to-visit rate** | Site visits recorded for this campaign by campaign parameter ÷ ad clicks |
| **Click-to-lead rate** | Site leads recorded for this campaign by campaign parameter ÷ ad clicks (pick a lead / conversion goal first) |
| **Cost per site visit** | Cost per click ÷ click-to-visit rate — per campaign, spend ÷ the visits attributed to it |
| **Cost per lead (site)** | Cost per click ÷ click-to-lead rate — per campaign, spend ÷ the leads attributed to it; not the same as the platform-reported cost per conversion |

Site visits and leads are matched to campaigns by the campaign parameter actually carried in the ad's landing-page link first, otherwise by campaign name (case-insensitive); anything unmatched isn't counted, and the card says how many. These need daily ad spend and the site data synced to Kumi: the first time you ask, Kumi shows a "Sync data to Kumi" confirmation card, and after you click **Start syncing** it answers from what's synced while backfilling — see [Sync data to Kumi](/en/ontology/sync-to-kumi/). The answer card's source line says where each side comes from, for example "Cost per site visit · First-party · Synced: spend, clicks from Meta; campaign visits from Ptengine".

> What did each site visit cost per campaign over the last 7 days?

> Which campaign had the most expensive leads last month?

## Related articles

- [Import Ptengine profiles](/en/data/ptengine-profiles/)
- [Connect data in a conversation: connect what's missing](/en/data/connect-in-conversation/)
- [Connect MCP servers: authentication, tools, confirmation modes and UI](/en/data/mcp-connections/)
- [Connect GA4](/en/data/ga4/)
- [What an ontology is: helping Kumi understand your business](/en/ontology/what-is-ontology/)
