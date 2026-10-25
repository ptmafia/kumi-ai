---
title: Write an app that reads the ontology and has write tools
description: Have Kumi build a "ROAS Watch" app that lists the campaigns with the lowest ROAS using your team's definitions, can pause them (confirmed every time), and gives agents a write tool for adding campaigns to a watchlist. Covers how to write kumi-app.json and how publishing and authorization work.
type: how-to
audience: both
assets: [app, ontology]
capabilities: [P08, X11]
philosophy: [say-it, same-kumi-everywhere, one-gate]
roles: [owner, editor]
verified: 2026-10-25@fff2ba85
---

By the end of this article, your team will have an app called "ROAS Watch": open it and you see the campaigns with the lowest ROAS (platform-reported) over the last 7 days, each number with a source like "ROAS (platform-reported) · live · Meta, Google Ads" next to it. Each row has a "Pause" button that brings up the same confirmation card as in a Kumi conversation, and only pauses in Meta once allowed. The app also gives agents a write tool, `add_to_watchlist`, so Kumi can add suspicious campaigns to the team's shared "Watchlist" when analyzing. Kumi writes the code, builds and publishes the app in a conversation; you explain the requirements and `kumi-app.json` clearly and confirm publishing.

Why make it an app: watching the numbers happens every day, and asking again in a conversation each day is slow, with everyone phrasing it differently. An app is a fixed interface the team opens every day. When it reads the ontology it uses the same set of functions as Kumi, so numbers and sources match Kumi's cards word for word, and writes go through the same confirmation gate. It's the "tool layer" piece of the asset loop: built with one sentence ("[You say it, Kumi builds it](/en/philosophy/say-it/)"), reading the team's ontology, and the "Watchlist" it produces becomes context for Kumi's next analysis.

:::note[Before you start]
- **Who can do this**: Editors and above.
- **The workspace must have app publishing on**: the owner turns it on under **Workspace settings → App publishing**; the platform also needs the execution service enabled (Kumi writes code and builds in the execution environment). If not, clicking **New app** lists "Before you can build apps:", and editors can click **Notify owner**.
- **Ontology**: the shared ontology is published and contains the metric `platform_roas`, the object type `campaign` and the action `pause_campaign`. Use the names in your own ontology; you can ask Kumi first, "Which metrics and actions are in the shared ontology?"
- **Plans**: the number of apps depends on the plan (Free 2, Starter 5, Pro 20, Enterprise unlimited); at the limit, creating returns 402 `plan_required`. Running ontology actions that change ad platforms requires a plan that includes writing back to ad platforms (Starter and up).
:::

## The fastest way: tell Kumi in one sentence

Open "Workspace" in the sidebar → **All apps** and click **New app**; or just say on Home:

> Create an app called "ROAS Watch": list the 10 campaigns with the lowest ROAS (platform-reported) over the last 7 days, with a pause button on each row and the source shown next to the numbers.

> Add a team-shared table "Watchlist" to ROAS Watch, and give agents a write tool add_to_watchlist that takes a campaign and a reason.

> Change ROAS Watch's list to show only the campaigns I own, grouped by marketing initiative.

Kumi enters the "Building app" build: it first uses read-only tools to see which metrics and actions are in the ontology, settles the names and writes them into the code; it sets up the project and builds it in the execution environment, giving you an **Open preview** panel (calls to the ontology in the preview use your own identity and permissions); finally it shows a publish confirmation card titled "Create new app "ROAS Watch"", with the version, URL ID, requested permissions and "Only you can see it after publishing" below. It's only published after you click allow.

## What Kumi does and what you do

| Step | Kumi does | You do |
|---|---|---|
| Settling names | Looks up the ontology and settles the names of metrics, types and actions | If a metric is missing from the ontology, add it to the ontology first; don't let the app calculate it itself |
| Writing code | Writes the pages and `tools.js` from the template (with `kumi-sdk.js`, `kumi-theme.css` and a standard page header) | Explain what each section shows and what each button does |
| Pre-publish checks | Checks that the page entry is in the build output and that every permission used in the code is requested | Read the confirmation card and allow publishing |
| Using it | Runs every call as the user themselves, and shows a confirmation card for writes | Users confirm permissions the first time they open it |
| For agents | Compiles the app's tools into agent tools; write tools are confirmed every time | Tick which agents can use them in the app settings |

## Do it step by step

### 1. Explain what you need, including the key points of kumi-app.json

Kumi writes the whole `kumi-app.json`, but if you make the following clear, the final app won't drift:

```json title="kumi-app.json"
{
  "manifestVersion": 2,
  "name": "ROAS Watch",
  "description": "Campaigns with the lowest ROAS over the last 7 days; pause them (confirmed every time) and add them to a watchlist",
  "entry": "/",
  "agents": {},
  "permissions": ["user.read", "data.shared"],
  "ontology": { "use": ["core"], "actions": ["pause_campaign"] },
  "tables": [
    {
      "name": "watchlist",
      "title": "Watchlist",
      "scope": "shared",
      "columns": [
        { "name": "campaign_oid", "title": "Campaign ID", "type": "text", "required": true },
        { "name": "campaign", "title": "Campaign", "type": "text" },
        { "name": "reason", "title": "Reason", "type": "long_text" }
      ]
    }
  ],
  "tools": [
    {
      "name": "add_to_watchlist",
      "description": "Adds a campaign to the team's \"Watchlist\". Use when analysis finds a campaign with abnormal ROAS that needs someone to follow up.",
      "parameters": {
        "type": "object",
        "properties": {
          "campaign_oid": { "type": "string", "description": "The campaign's ID (_oid)" },
          "campaign": { "type": "string", "description": "The campaign name" },
          "reason": { "type": "string", "description": "Why it should be watched" }
        },
        "required": ["campaign_oid", "reason"]
      },
      "effect": "write"
    }
  ],
  "network": [],
  "backend": null
}
```

- Each ontology identifier in `ontology.use` becomes the permission `ontology.read:<identifier>`, and each action in `ontology.actions` becomes `ontology.action:<action>`; Kumi adds them to `permissions` automatically, so you don't write them by hand.
- When `tools` is declared, the same folder must have `tools.js` (a single-file ESM), which Kumi writes along with it.

### 2. How the page fetches data (Kumi writes it like this)

```ts title="src/main.ts (key points)"
import { kumi, KumiError } from "./kumi-sdk.js";
await kumi!.ready();

const r = await kumi!.ontology.metric("platform_roas", {
  period: "last_7_days", groupBy: ["campaign"],
});
// Show the first 10 rows sorted by value ascending; don't add, subtract, multiply or divide in the front end
caption.textContent = kumi!.ontology.sourceLabel(r);   // The source must be shown

async function pause(oid: string) {
  try {
    const res = await kumi!.ontology.action("pause_campaign", { object: oid });   // Shows the confirmation card first
    if ("submitted" in res) showToast(res.message);     // Needs review first: submitted, not run this time
    else if (!res.ok) showWarning(res.message);         // Result unknown: check on the platform, don't click again
  } catch (e) {
    if (e instanceof KumiError && e.code === "rejected") return;   // The user clicked Deny
    showError((e as Error).message);
  }
}
```

### 3. The write tool (Kumi writes it like this)

```js title="tools.js"
export default {
  async add_to_watchlist({ campaign_oid, campaign, reason }, { kumi }) {
    if (!kumi) throw new Error("Not connected to Kumi");
    const row = await kumi.tables.watchlist.insert({ campaign_oid, campaign, reason });
    return { content: [{ type: "text", text: `Added to the watchlist: ${campaign ?? campaign_oid}` }], structuredContent: { id: row._id } };
  },
};
```

Each function receives `(args, { kumi })`; `kumi` has the same capabilities and permissions as the SDK in the page, and runs as the user calling the tool. Each call times out after 30 seconds.

### 4. Preview and publish

1. Click **Open preview** in the conversation, and the app appears in the right-hand panel. Fetching data and writing tables in the preview use your own identity, and the data is kept separate from the published app.
2. When Kumi publishes, it shows a confirmation card; check the name, permissions and "Only you can see it after publishing", then click **Allow**.
3. Once published, the app is installed and pinned for you automatically; open it from "Pinned apps" in the "Workspace" menu in the sidebar.

### 5. First open: confirm permissions

The first time a user opens it, they see "This app will, as you:", listing line by line: Read your name and workspace; Save app data shared by everyone using it in this workspace (Watchlist); Read the shared ontology (metrics, objects); Run the ontology action "Pause campaign" (asks you to confirm every time); and "It also provides 1 tools for agents (add_to_watchlist). After installing, choose which agents can use them under Permissions." Click **Confirm and open**.

### 6. Let Kumi use the tool, and share it with the team

1. Open the app's ⋯ menu → **App settings and permissions**.
2. Under **Which agents can use these tools** in **What it can do**, tick Kumi. This only applies to you; others have to tick it in their own permissions too. Ticks are saved immediately.
3. Under **Who can use it**, choose **Everyone in the workspace**; you can notify members when saving.

## What each item in kumi-app.json means

| Field | Meaning | Rules | What changes if you change it |
|---|---|---|---|
| `manifestVersion` | Manifest version | Must be 2 | — |
| `name` / `description` | Name and description at publishing | `name` 1–60 characters, `description` ≤ 300 characters | A description changed in the app settings takes precedence |
| `entry` | Home page path | Starts with `/`, no `..` | — |
| `agents` | Agent slots the app talks to, used with the permission `agents.chat:<slot>` | Slot names start with a lowercase letter | Users choose an agent for each slot when installing |
| `permissions` | Requested permissions | `user.read`, `data.user`, `data.shared`, `assets.read`, `assets.write`, `agents.chat:<slot>`, `integrations.call:<integration ID>`, at most 50 | Extra permissions requested by a new version don't take effect until the user confirms |
| `ontology` | Ontologies to read (`use`), actions to run (`actions`), segments used (`segments`) | `use` needs at least one: `core` or a scenario identifier; scenario actions are written "scenario identifier.action name" | When someone changes or deletes a segment you use, the confirmation card warns that an app is using it |
| `tables` | Structured data tables | ≤ 20 per app; `scope` is `user` (one per person) or `shared` (one for the team) | On republishing, structural changes that would make existing data invalid are rejected |
| `tools` | Tools for agents and the app interface | At most 20; `effect` is `read` or `write`; write tools need the user's confirmation on every call | When tools change, they're paused until installers confirm again |
| `network` | External hosts the tool code can access | Exact host names, at most 20 | Requests outside the list are blocked |
| `backend` | App backend | Not supported yet; use `null` | — |

For all fields and validation rules, see the [app manifest reference](/en/dev/ref/app-manifest/); for each SDK module, see "[App SDK](/en/dev/app-sdk/)".

## What you'll see when it's done

- "ROAS Watch" is in "Pinned apps" in the "Workspace" menu; once opened, every table has a source below it.
- Clicking "Pause" brings up a confirmation card; denying does nothing; allowing shows "Paused "…"".
- Saying "Add the one with the lowest ROAS to the watchlist" in a Kumi conversation shows a confirmation card; once allowed, a new row appears in the "Watchlist" table, which also appears in the Library.

## Common situations and limits

- **Publishing is rejected, saying a permission wasn't requested**: the code uses `data.user`, `data.shared`, `assets.read` or `assets.write` without listing it in `permissions`, and the pre-publish check rejects publishing outright. Have Kumi add it and publish again.
- **Numbers differ from Kumi's cards**: as long as you use `kumi.ontology.metric` with the same parameters, numbers and sources match word for word. A difference usually means the front end did its own addition or averaging; change it back to let Kumi calculate.
- **Fetching reports `ontology_unavailable`**: the declared ontology isn't published, was deleted or changed its identifier; call `kumi.ontology.describe()` to get `reason` and show an empty state.
- **Users get a permission error when clicking pause**: running ontology actions requires Editor or above, plus edit access to the ontology containing the action. An app's permissions never exceed the user's own.
- **The app can't call its own tools**: `kumi.callTool` doesn't work in the preview before publishing; tools only run once published.
- **You want to embed it in another website**: you can copy the embed code in the app settings, but when embedded elsewhere the SDK can't complete its handshake, so reading and writing data and calling agents don't work, and the page shows "Not connected to Kumi".

## If something goes wrong

- Publishing fails, won't open, permission messages: see "[Problems with apps and skills](/en/troubleshoot/apps-skills/)".
- Number of apps or data capacity at the limit: see "[Plans and limits](/en/troubleshoot/plans-limits/)".

## Related articles

- [App SDK: users, data tables, assets, ontology, integrations, agents](/en/dev/app-sdk/)
- [Create an app](/en/apps/create-app/)
- [App settings](/en/apps/app-settings/)
- [Recipes: REST API and extending Kumi](/en/dev/recipes/build/)

Related ideas: [You say it, Kumi builds it](/en/philosophy/say-it/) · [Everything with consequences goes through the same gate](/en/philosophy/one-gate/)
