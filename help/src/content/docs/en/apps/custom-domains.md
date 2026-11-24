---
title: Publish landing pages on your own domain
description: Connect a domain like lp.brand.com to Kumi so your landing pages open at your address with the Ptengine tracking code added automatically. You only change DNS; Kumi handles checking, HTTPS certificates and redirects after an address change.
type: how-to
audience: human
assets: [app, connection]
capabilities: [P17]
philosophy: [you-decide, everything-is-an-asset, one-gate]
roles: [owner, editor]
verified: 2026-11-24@37652817
---

By the end of this article your landing pages open at your own address, for example `lp.cicalab.com/spring`: ads and QR codes point to your brand's domain, pages get the Ptengine tracking code automatically, and visits count toward the Ptengine profile you choose. You only do the one thing Kumi can't — add two DNS records at your DNS provider. Checking, issuing the HTTPS certificate, renewing it and redirecting old addresses after a change are all done by Kumi.

## Why publish on your own domain

A Kumi address (the address Kumi provides) is enough to preview, show colleagues and get started. But once a page really has to carry your ad traffic, putting it on your own domain gives you a few more things:

- **Data comes back**: Ptengine can only track pages on your own domain. Once a page is published on a domain assigned to a profile, which section visitors saw and where they left flows back into the editor (see [Improve landing pages with section data](/en/apps/block-data/)) and the ontology, and "Today" can alert you based on it.
- **You can test and target**: [A/B tests](/en/apps/ab-tests/) and [on-site messaging](/en/apps/onsite-messaging/) are run by Ptengine in your visitors' browsers on your site, so they only work on your domain.
- **Code tags work fully**: on a Kumi address, code tags in the page can't read or write cookies, so code that depends on cookies — visitor identification, retargeting — doesn't work. On your domain it does (see [Add code tags to landing pages: GTM, ad pixels and page code](/en/apps/landing-page-code/)).
- **Visitors recognize you**: links in ads, text messages and print use your brand's domain, which people trust more than an unfamiliar address.

A domain is also an asset in Kumi (see [Everything is an asset: the core idea behind Kumi](/en/philosophy/everything-is-an-asset/)): it has its own details page, the Ptengine profile it belongs to and the pages on it, and it can be shared and moved to the Trash.

:::note[Before you start]
- **Who can do this**: workspace **Owners** and **Editors** can add domains. Assigning a domain to a Ptengine profile also needs edit access to that profile. People who can only view the profile can add the domain first and ask someone who can edit the profile to assign it later.
- **You need**: to be able to sign in to your DNS provider (where you bought the domain or manage its DNS) and change DNS records.
- **To count visits in Ptengine**: [import a Ptengine profile](/en/data/ptengine-profiles/) first. Without a profile you can still add domains and publish pages; the pages just won't have the tracking code.
- Each workspace can connect up to 20 domains. When custom domains aren't turned on in Kumi, the Library has no Domain type and the Publish page only offers the Kumi address.
:::

## The fastest way: say it in a conversation

In the AI panel on the right of the landing page editor, or in the page's build conversation:

> Connect lp.cicalab.com and count it toward the "CICA Lab JP" profile.

> Publish this page to lp.cicalab.com/spring.

> Stop using my own domain and go back to the Kumi address.

Kumi shows a confirmation card first. The card for adding a domain lists the hostname, which Ptengine profile it counts toward (you can **Change** it on the card), the two DNS records to add, and whether the domain still needs to be added in the Ptengine profile settings. The domain is only added after you click **Add**, and the same place then shows the setup guide and live check status. The card for publishing to an address shows the new address and what happens to the old one, and only takes effect after you click **Publish**. Publishing to a domain changes what visitors see, so you have to click even when Kumi started it, and confirmation-free settings don't let it through (see [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)). You still change DNS yourself; Kumi tells you what to add and checks automatically once you're done.

## What Kumi does, what you do

| Step | Kumi does | You do |
|---|---|---|
| Add | Checks the name can be used, suggests a profile by tracked domain, works out the DNS records to add | Enter the domain, choose a profile |
| Connect | Checks automatically at intervals, issues the HTTPS certificate, tells you when it's ready | Add the TXT and CNAME at your DNS provider |
| Domain already in use | Verifies with TXT only first and issues the certificate in advance, then asks you to switch the CNAME | Switch the CNAME once the certificate is ready |
| Publish | Writes the routes (usually live worldwide within 1 minute), adds the profile's tracking code | Choose the domain and enter a path on the Publish page |
| Change address | Redirects old addresses that can redirect with a 301; says up front which ones will stop working | Confirm; replace links in your ads when needed |
| Day to day | Checks daily, renews the certificate automatically, alerts you if the CNAME is changed | Fix things as prompted when you get an alert |

## Step by step

### 1. Add the domain

Open the **Library**, set the type to **Domain** and click **Add domain** in the header (or use **New → Domain…**; the last item in the address dropdown on a landing page's Publish page, **Add domain…**, adds one on the spot; and after you import a Ptengine profile, the [setup checklist](/en/data/ptengine-setup/) suggests one, for example **Add lp.cicalab.com**).

In the dialog:

1. Enter the domain, for example `lp.cicalab.com`. You can paste a full URL; Kumi keeps only the domain ("Will be added as lp.cicalab.com (domain only; the protocol, path, and port were removed)").
   - **Use a subdomain if you can** (`lp.`, `go.`). A root domain (`cicalab.com`) also works, but your DNS provider must support ALIAS or CNAME flattening (most do).
   - Wildcards (`*.cicalab.com`), IP addresses, localhost and addresses with a port aren't supported. Internationalized domain names work; Kumi shows the form to use in DNS.
2. **Profile**: choose which Ptengine profile pages on this domain count toward. Kumi preselects one based on the profiles' tracked domains (**Suggested by domain**). With **No profile**, pages don't get the tracking code and don't count in Ptengine data. If the workspace has no profiles yet, this shows **Import a Ptengine profile first…**.
3. The line below says whether Ptengine will track this domain:
   - "Already within the profile's tracked domains (cicalab.com). Nothing to change in Ptengine." — the profile's tracked domains already include the same root domain.
   - "After adding, add lp.cicalab.com or one of its parent domains in Ptengine" — until you do, Ptengine won't track pages on this domain; the domain itself works as usual.
   - When Kumi can register it for you, this is a checkbox: "Add this domain's root domain to the tracked domains of "X"". Kumi registers it with the profile's connection credentials and records it in the audit log. You can add the domain without checking it.
4. Click **Add and view DNS settings** to go straight to the setup guide.

### 2. Add two records in DNS

The setup guide lists the **DNS records to add**: one TXT (proves the domain is yours) and one CNAME (points traffic to Kumi). Each has a **Host** and a **Value** you can copy with a click. Sign in to your DNS provider and add both at once.

- In **Host**, enter only the prefix (for example `lp`). Some providers want the full name; hover over the record to see it.
- If your DNS provider has a proxy or acceleration switch (such as an orange cloud), set this CNAME to DNS only. Don't put another CDN or proxy in front either, or the certificate can't be issued.
- Don't keep an A record on the same hostname.

You don't have to watch it once they're added: Kumi checks automatically at intervals, and each record shows **Found**, **Not found yet** or **Points elsewhere** (along with the value it actually found). To see the result right away, click **Check now** (if it was just checked, wait a few dozen seconds).

**Setup progress** goes **Prove ownership → Point to Kumi → Issue certificate**, and the matching statuses in the list are **Waiting for DNS**, **Waiting for CNAME**, **Issuing certificate** and **Connected**. Issuing the certificate usually takes a few minutes; opening the domain over https in the meantime may show a certificate error, which is normal. Once connected, Kumi notifies you: "The domain lp.cicalab.com is connected. You can publish landing pages to it now".

If verification isn't finished within 7 days of adding, the domain becomes **Expired**: Kumi stops checking and releases it. Click **Restart** to start the clock again.

### 3. Domain already in use? No downtime

If the domain already points to another site when you add it (an old website, another site builder), the dialog says "lp.cicalab.com is in use (it now points to …). No downtime needed: add the TXT record first. Kumi issues the certificate in advance and tells you when to switch the CNAME." The records then appear in stages:

1. Add only the TXT for now. The CNAME is marked **Switch after the certificate is ready** — leave it alone; the old site keeps working.
2. Once ownership is verified, the status changes to **Waiting for TXT verification** and two more TXT records appear (**Verify hostname** and **Verify certificate**; the second is usually generated within 1 minute). Add them too.
3. When the certificate is ready, the status changes to **Certificate ready, switch the CNAME** and Kumi notifies you. Now replace this hostname's current record with the CNAME from the guide (delete any A record with the same name), then click **Switched, check now**. Switching doesn't interrupt access.

If you don't switch the CNAME within 7 days of the certificate being ready, it expires; just restart. A few DNS services don't support issuing the certificate in advance. Kumi then says "This domain can't get its certificate in advance" and switches to a direct cutover: switch when traffic is low, and the certificate is issued within a few minutes.

### 4. Publish a page to the domain

Once the domain is **Connected**, open the landing page's Publish page. Under **Address & versions**, the address becomes a row: `[domain ▾] / [path]`.

- The dropdown is split into **Kumi address** and **Your domains**. Domains still being connected are grayed out with their progress; domains set to redirect show **Redirects to …** and can't be chosen.
- Enter the path on the right, using only letters, numbers and `- _ /`. **Empty = root path**: visitors who open the domain itself get this page (a domain has only one root path page). `__kumi` and `.well-known` are reserved paths.
- The full address is shown live below. If another page already uses the path, you're told on the spot: "choose another path, or take that page offline first".
- The same row shows Ptengine tracking: "Counts toward profile "X" and gets the Ptengine tracking code automatically.", or "This domain has no Ptengine profile, so the page won't have a tracking code."
- If a Kumi form in the page only accepts submissions from other sites, you're warned that submissions will fail and offered **Add lp.cicalab.com to allowed origins**.

If the page has never been published, choose the address and click **Publish**; if it has, click **Publish to new address**. Routes usually take effect worldwide within 1 minute. The Publish page also has a **QR code**: scanning it opens the live page, and the download is an SVG that scales without loss, suitable for print.

### 5. What happens to the old address when you change it

Before a published page changes address, Kumi confirms what happens to the old one. There are three cases:

| From → to | What happens to the old address | What you do |
|---|---|---|
| Kumi address → your domain | Redirects to the new address automatically | Nothing: printed QR codes and ad links keep working |
| App publish address → your domain | 301 redirect to the new address; search engine indexing carries over | Nothing |
| Only the name in the Kumi address changes, or the old address was already on your domain | Stops working within 1 minute (opens as 404) | Change running ads and shared links to the new address; the confirm button is the red **Publish and retire old address** |

If ads in your ontology still use the old address as their landing page, the confirmation says so (for example "2 ads in the ontology still point to the old address, which will stop working: change their landing page to the new address in the ad platform first"). A name another page just released has to wait for caches everywhere to expire (up to 1 minute), with a countdown under the name.

While a page is running an A/B test, it can't change address or be unpublished; the Publish page explains why. [On-site messaging](/en/apps/onsite-messaging/) targeted at the page updates to the new address automatically.

## Domain details: day-to-day management

Click a row in the Library's domain list to open its details. The list is grouped by profile, and each row shows **Status · Next step**, **Ptengine tracking** and how many pages use it. When something is stuck, the status has **How to fix** or **How to resolve** next to it.

- **Setup guide / DNS settings**: once connected, this shows "HTTPS certificate valid · renews automatically" with all records found. Keep these records when you change DNS later.
- **Ownership**: which Ptengine profile the domain counts toward. Click **Change…** (or **Assign a profile…** when there's none) to change it. If the domain has published pages, changing the profile says "N published pages use this domain. After you change the profile, their Ptengine tracking code changes and they're redeployed in the background" — you don't republish them one by one.
- **Ptengine tracking**: whether this domain is in the profile's tracked domains yet. If not, it says which domain to add in the Ptengine profile settings. Once you've added it, click **Added in Ptengine, check again**; a newly added domain usually takes effect within a few minutes.
- **Tracking code**: "Added automatically (profile "X")" or "Not added (no profile assigned)".
- **Access settings**:
  - **Redirect to another domain**: often used to pick between www and the root domain. Visitors who open any path on this domain get a 301 to the same path on the chosen domain. A domain set to redirect can't host pages, and it can only redirect to another connected domain in the same workspace that doesn't redirect itself (visitors are redirected at most once). **Stop redirecting** removes it at any time.
  - **404 page**: choose one of the pages published on this domain for visitors who open a path that doesn't exist; the status code is still 404. Without a choice it's the **Default 404 page** (unbranded). If that page is unpublished or changes address, it goes back to the default automatically.
- **Pages on this domain**: one row per path. **Live** pages can be opened directly; unpublished ones show **Offline · 404** — the address is kept, republishing brings it back here, and it's released if another page wants the path.
- **Status and history**: when it was added, when ownership was verified, when it first became available, the last check and the next automatic check. If it isn't connected yet, it says when it will expire.
- **Delete domain**: you can't delete a domain while pages on it are live. Unpublish them first, or use **Unpublish all and delete** (visitors then get a 404 at those addresses). Deleting moves the domain to the Trash, where it can be restored within 30 days; after restoring, Kumi checks ownership again. If Kumi registered the domain in the profile's tracked domains for you, you can check "Also remove lp.cicalab.com from the tracked domains of "X"" when deleting.

## FAQ

<details><summary>My domain is already running an old website. Will connecting it cause downtime?</summary>

No. When Kumi sees the domain is in use, it switches to adding only the TXT first and issuing the certificate in advance. Switch the CNAME after it tells you the certificate is ready; switching doesn't interrupt access. See "Domain already in use? No downtime" above. If your DNS service doesn't support issuing the certificate in advance, Kumi says so and suggests switching when traffic is low.
</details>

<details><summary>Can I use only the root domain, cicalab.com?</summary>

Yes, but your DNS provider must support ALIAS or CNAME flattening. If you're not sure, use a subdomain (for example `lp.cicalab.com`) — it's simpler. When the root domain is flattened, the setup guide may show "Found an A record". That isn't necessarily a problem; what matters is whether the certificate gets issued.
</details>

<details><summary>How many landing pages can one domain hold?</summary>

No limit; they're told apart by path: `lp.cicalab.com/spring`, `lp.cicalab.com/trial`… Only one page can use the root path.
</details>

<details><summary>The page is on my domain, so why is there no data in Ptengine?</summary>

Check **Ptengine analytics** on the landing page's **Data** tab (or **Connect Ptengine first** at the top of the **Optimize** tab). Most likely it says **Awaiting registration**: the tracking code is in place, but the domain isn't in the profile's tracked domains yet. Add it in the Ptengine profile settings, come back and click **Added in Ptengine, check again** — no need to republish. If the domain has no profile, click **Choose a profile**.
</details>

<details><summary>What if the certificate expired or someone changed the CNAME?</summary>

Kumi checks daily and notifies you when it finds a problem. The list shows **Needs attention**; click **How to fix** to see the cause and the next step. For every way it can get stuck, see [Domain won't connect, certificate not issued, profile can't be deleted](/en/troubleshoot/domains/).
</details>

<details><summary>It says "lp.cicalab.com is already connected by another Kumi workspace"?</summary>

The hostname belongs to whoever proves ownership in DNS first. If that workspace is also yours, delete it there first; otherwise use a different subdomain.
</details>

## Related articles
- [Turn ad clicks into results with landing pages](/en/apps/landing-pages/)
- [Improve landing pages with section data](/en/apps/block-data/)
- [Import Ptengine profiles](/en/data/ptengine-profiles/)
- [Domain won't connect, certificate not issued, profile can't be deleted](/en/troubleshoot/domains/)
