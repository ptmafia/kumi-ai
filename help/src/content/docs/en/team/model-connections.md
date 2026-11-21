---
title: "Model connections: Kumi models and bringing your own key"
description: Every workspace comes with "Kumi models", billed in credits with no API key to fill in. You can also connect your company's own model account (bring your own API key, no credits used) and set it as the default model.
type: how-to
audience: human
assets: [model]
capabilities: [T05, L11]
philosophy: [everything-is-an-asset, your-permissions]
roles: [owner]
plans: [free, starter, pro, enterprise]
verified: 2026-11-22@c198fe24
---

Model connections decide which model Kumi and each agent use to think and answer. Every workspace comes with a "Kumi models" connection: provided by Kumi, billed in credits, with no API key to fill in, in four tiers: Economy, Standard, Premium and Flagship. You can also fill in the address and key of your company's own model account (bring your own API key), and those calls don't use Kumi credits. For example, Economy is plenty for everyday questions like "How much did each channel spend yesterday?"; for a quarterly review where Kumi compares several platforms, looks for causes and proposes plans, switching to Premium makes it think things through more thoroughly.

Why manage models as a kind of connection too? A model connection is a capability asset: like integrations and skills, connect it once and the whole team can use it, with Kumi, dedicated agents and apps all calling the same configuration (see [Everything is an asset](/en/philosophy/everything-is-an-asset/)). Keys are entered only by the owner and stored encrypted; members can use them but can't see the original. By the end of this page you'll know which model Kumi uses now, how to switch tiers, and how to connect your own model account and set it as the default.

:::note[Before you start]
- **Who can do this**: owners can add, edit, delete and set the default. Other roles can open this section but only view it (the drawer says "Only the workspace owner can change model connections.").
- **Where**: account menu → **Workspace settings** → **Model connections**.
- **Plans**: Free can only use the Economy tier of Kumi models; Starter and above can use every tier. Bringing your own API key isn't limited by tier and doesn't use credits. See [Plans, credits, seats and billing](/en/account/plans-billing/).
:::

## The fastest way

Adding and switching model connections can only be done by the owner on the settings page. You can ask Kumi how to choose first:

> Which tier of Kumi models is the best value for everyday questions? Should we switch for reviews?

> Our company has its own model account. Once it's connected, are credits still used?

> Can Free use the Flagship tier?

If you only want one question to be thought through more deeply, you don't need to switch models: just raise the thinking level for that one message in the conversation's message box.

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Provides "Kumi models" in four tiers, billed in credits | Decide which tier to use day to day |
| Tests the connection you filled in and only saves it if it passes; on failure, explains why and keeps what you entered | Fill in the address, model and key your model service gave you |
| Stores keys encrypted and never returns the original through any interface; the list only shows "API key saved" | Look after the key and rotate it when needed |
| Kumi and agents created later use the default model; existing agents can switch too | Choose the default model and decide which agents switch with it |

## The four tiers of Kumi models

| Tier | Suited to | Roughly how many credits per analysis |
|---|---|---|
| Economy | Everyday questions, looking up numbers | About 6 credits |
| Standard | Somewhat more complex analysis | About 21 credits |
| Premium | Comparisons, diagnosis, planning | About 60 credits |
| Flagship | The hardest analysis, uses the most credits | About 110 credits |

These are reference values. Credits are charged by actual usage, not per question; a complex task that queries a lot of data and runs many steps can take several hundred credits at once. When choosing a model, each option shows its tier and "about X credits per analysis" on the right; tiers your plan doesn't include are grayed out, stating which plan has them.

## Connect your own model account step by step

1. Go to **Workspace settings → Model connections** and click **Add model connection**.
2. Fill in the **Connection name**, for example "Team default model".
3. Choose the **API protocol**. For common providers, choose "Common providers (pick from a list)", then choose in **Model service** and **Model**, and the endpoint and prices are filled in automatically. For self-hosted or other compatible services, switch to the matching protocol and fill in **Base URL** and **Model ID**.
4. Paste the key into **API Key**. For local compatible services without a key, you can enter `local`.
5. If needed, expand **Advanced settings** to change prices, context window, prompt caching, retries on failure and model capabilities (usually not needed).
6. Click **Test and save**. When you see "Connected. The model is responding.", it's saved; on failure it shows "Connection test failed: reason", and everything you entered is still there.
7. Click **Let Kumi use it**. In the "Let Kumi use "…"" dialog, tick **Make it the default model: Kumi and new agents use it**, tick any existing agents under **Also switch these agents to it** if needed, and click **Save**.

<!-- shot: model-connections | "Workspace settings → Model connections": the Kumi models row with "Default model" and "N models" tags, and a bring-your-own-key connection below -->

To switch Kumi back to Kumi models: on the "Kumi models" row, click **⋯ → Set as default model**. If you only want Kumi to use a particular model without changing the workspace default, choose it under **Default model** in ["Kumi assistant" settings](/en/team/kumi-settings/).

## What each option means

| Option | Meaning | Default | What changes if you change it |
|---|---|---|---|
| **Connection name** | The name shown in the list, up to 80 characters | Empty | Display only |
| **API protocol** | "Common providers (pick from a list)", "OpenAI", "OpenAI-compatible", "Anthropic Messages", "OpenRouter" | Common providers | Switching protocols fills in that protocol's default Base URL |
| **Base URL** | The model service's address, starting with `http://` or `https://` | By protocol | If the address changes, the old API key is cleared on save and has to be entered again |
| **Model / Model ID** | Which model to use, with the exact name the model service provides | Empty | Picking a model from the list fills in prices, context window and capabilities automatically |
| **API Key** | The model service's key, stored encrypted | Empty | When already saved, leaving it empty keeps it unchanged |
| **Input / Output price (USD / 1M tokens)** | Used for cost statistics; leave 0 if unsure | From the provider's public information | Only affects cost statistics, not credits |
| **Context window (tokens)** | The most content the model can read at once, 4096–2000000 | By model | Too large may cause errors; too small makes it forget earlier parts of the conversation sooner |
| **Prompt caching** | Short-term cache (recommended) / Long-term cache / No caching. Instructions, skills and memories are sent to the model again at every step, and caching noticeably lowers costs | Short-term cache | Long-term cache keeps things longer, and some providers charge extra; ignored when the service doesn't support it |
| **Retries on failure** | Retries automatically on rate limits or server errors, 0–5; 0 fails immediately | 2 | — |
| **Reasoning model** | When ticked, a thinking level can be set | By model | When unticked, the thinking level has no effect |
| **Supports image input** | It can understand images sent in conversations | By model | When unticked, images are treated as ordinary files |

## Let a connection generate images too

**AI image** in the landing page editor, **Generate** in the image picker, **Generate share image with AI** and **Generate illustration** in plan wireframes all use a model connection that "Generates images":

1. Create or edit a bring-your-own-key connection (its API protocol must support image generation; with one that doesn't, saving warns "This API protocol can't generate images" and turns it off).
2. In the **Image generation** group under the API key, tick "Also use this connection to generate images (AI image in the editor, "Generate" in the image picker, AI share images)".
3. Fill in **Image generation model** (the image model's ID) and save. The connection gets a **Generates images** tag in the list.

When the workspace has no image connection of its own and the Kumi platform has hosted image generation enabled, the hosted service is used and billed per image in credits; your own image connection always comes first. With several image-capable connections, Kumi uses the workspace default model's connection first, then the one the Kumi assistant uses, then the earliest created; a private image connection can only be used by its owner. Image generation counts toward the requester's usage (source "AI image generation"). See [Generate images with AI](/en/assets/generate-images/).

## Other actions

- **Copy from another workspace**: click the more button next to **Add model connection** and choose **Copy from another workspace** to bring over a connection already in use in another workspace you own, without digging up the API key again. Once you tick to confirm, the API key comes along (re-encrypted on the server, never passing through the browser), and other owners of the source workspace are notified; after copying, a test connection runs here. From then on, each side is changed independently. The other way round, choose **Copy to another workspace** from a connection's **⋯**.
- **Delete**: choose **Delete** from **⋯**; deletion can't be undone. A connection still used by agents can't be deleted; switch them to another connection on their "Basics" tab first. When deleting the default model or the connection Kumi is using, the confirmation dialog states which one will be used afterwards.

## What you'll see when it's done

- The connection in the list has a **Default model** tag (if you set it as default), plus tags such as "API key saved", "Reasoning model", "Reads images" and "128k context".
- A message says "Set as the default model. Kumi uses it from the next conversation", with **Start a conversation** next to it.
- For runs using Kumi models, the run details say "About X credits"; calls with your own API key show "No credits used" in "Usage".

## Common situations and limits

- **Kumi models can't be edited**: they're provided by Kumi, so you can't change the address or fill in a key, and there's no need to copy them to other workspaces (every workspace has them built in).
- **Only one connection can be tested at a time**: while another is being tested, the button is temporarily unavailable.
- **Connecting local or intranet services**: a platform administrator needs to enable private network access.
- **When Kumi has no usable model yet**: Home and conversations say "Kumi doesn't have a model to use yet. Connect one and it can answer your questions." with **Connect a model**. If you're an owner of another workspace that's already connected, it offers **Use the model "…" uses**; clicking it reuses that workspace's model, and the key stays there. Members see "Ask a workspace owner to connect one." Before there's a model, you can try things out in demo mode.
- **Which model a new workspace uses**: with Kumi models, Kumi defaults to the one marked **Recommended** when your plan includes the premium tier (the workspace default model doesn't change). Without Kumi models, it reuses a connection from another workspace you own: first one at the recommended level (for example, if Claude Sonnet 5.5 is connected there), otherwise the one Kumi is actually using there, not that workspace's "workspace default". You can change it any time in **Kumi assistant → Default model**.
- **When credits run out**: new questions using Kumi models can't be sent; models with your own API key keep working as usual.

## If something goes wrong

For failed tests, messages saying your plan doesn't include a tier, or running out of credits, see [Out of credits, hit a plan limit, not enough seats](/en/troubleshoot/plans-limits/) and [Can't connect, authorization expired, or no data](/en/troubleshoot/connections/).

## Related articles

- ["Kumi assistant" settings](/en/team/kumi-settings/)
- [Plans, credits, seats and billing](/en/account/plans-billing/)
- [Usage: broken down by source, member, assistant and model](/en/account/usage/)
- [Data security and privacy](/en/account/privacy-security/)
- Related ideas: [Everything is an asset](/en/philosophy/everything-is-an-asset/), [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)
