---
title: Account, language, appearance, email alerts and multiple workspaces
description: In the account menu, change your display name, email and password, switch the interface language and light / dark appearance, turn on the daily email for automated rule alerts, and switch or create workspaces; plus what to do about signing in, accepting invites and expired sessions.
type: how-to
audience: human
assets: [conversation, memory]
capabilities: [C21, T13, T14]
philosophy: [same-kumi-everywhere, your-permissions]
roles: [owner, editor, member, viewer]
verified: 2026-10-25@fff2ba85
---

Your account is you as a person; a workspace is the team you're in. One account can be in several workspaces at once, with a different role in each: for example, you're the Owner of "Kumi Demo" and a Member of an agency's "Brand A Ads". The account menu (your name at the bottom of the sidebar) handles the things that go with you: display name, email, password and interface language, plus switching between and creating workspaces.

Why keep accounts and workspaces apart? Each workspace keeps its own ontologies, connections, memory and conversations, and permissions are calculated per workspace (see [One Kumi, acting with your permissions](/en/philosophy/your-permissions/)). When you switch to another workspace, Kumi uses that team's definitions and data, with no mixing. Personal settings such as language and display name stay with your account, the same across devices and workspaces. By the end of this page you'll know where to change these personal settings and what changing them affects.

:::note[Before you start]
- **Who can do this**: everyone, each changing only their own.
- **Where**: click your avatar and name at the bottom of the sidebar to open the account menu (on narrow screens the sidebar collapses; click the avatar in the bottom-left).
- **Plans**: no limits. A newly created workspace may start a Pro trial automatically; see [Plans, credits, seats and billing](/en/account/plans-billing/).
:::

## What's in the account menu

From top to bottom:

| Menu item | What it does |
|---|---|
| Your name and email | Display only |
| Current workspace (name + your role) | Expands to list all your workspaces; click one to switch; **New workspace** at the bottom |
| The plan row | For example "Pro trial · 9 days left"; owners go to "Plans & billing", others to "Usage"; not shown for workspaces that aren't billed |
| **Workspace settings** | Every role can open it, showing only the sections you can see |
| **Account settings** | Change display name, email and password; view your user ID |
| **Personalization** | Your memories, actions that run automatically, preferences for "Today" on Home; see [Memory and team instructions](/en/memory/memory/) |
| **Appearance** | System / Light / Dark; the small text on the right of this row shows your current choice |
| **Language** | 简体中文 / English / 日本語 |
| **Also email me automated rule alerts (once a day)** | Only appears when this deployment has email set up and this workspace has automated rules that notify other people |
| **Sign out** | Signs out of the current account |

## The fastest way

These are all personal settings, and Kumi doesn't change them for you. You don't need to set the reply language, though: Kumi always answers in the language of your most recent message. Ask in English and it answers in English; ask in Japanese and it answers in Japanese; when you explicitly say "Please answer in English", it does.

> Summarize this weekly report for me in Japanese.

> Write all answers in English from now on, and keep brand names in tables as they are.

> I have ontologies in two workspaces. Why can't I get the other one's numbers in this workspace?

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Saves the language to your account, so it's the same on every device; reloads the whole page after switching | Choose a language |
| Saves the appearance to your account, so it's the same on every device; switches right away without reloading or losing what you're writing | Choose an appearance |
| After a password change, signs you out on all other devices, keeping the current one | Remember the new password |
| After an email change, sends a verification email to the new address; you can keep using Kumi until it's verified | Click the verification link in the new mailbox |
| Before switching workspaces, asks you first if there are unsaved edits | Choose the workspace to go to |

## Change your display name, email and password

1. Account menu → **Account settings**.
2. **Display name**: the name workspace members see, 1–60 characters. Click **Save** when done, and you'll see "Display name updated".
3. **Email**: marked **Verified** or "Not verified · Resend". To change your email, click **Update**, fill in **New email** and **Current password**, and click **Change email**. After the change it goes back to not verified, and the verification email goes to the new address; you can keep using Kumi until it's verified.
4. **Change password**: fill in **Current password**, **New password** (at least 10 characters, at most 128) and **Confirm new password**, then click **Change password**. You'll see "Password changed. You've been signed out on other devices."
5. **User ID**: give this when contacting the platform administrator about a problem; there's a copy button next to it.

<!-- shot: account-dialog | The account settings dialog: email and verification status, user ID, display name, change password -->

## Switch language

1. Account menu → **Language**.
2. Choose **简体中文**, **English** or **日本語**. If there are unsaved edits, you're asked first.
3. The page reloads, and buttons, menus, and the question cards and buttons Kumi generates switch to the new language.

You can also switch the language in the top-right of the sign-in page. With the Japanese interface, plans are shown in yen by default.

## Switch between light and dark

1. Account menu → **Appearance**.
2. Choose **System**, **Light** or **Dark**. The default is **System**: when your computer or phone switches to dark mode, Kumi turns dark too.
3. The whole interface changes right away, without reloading the page; the message you're writing and any unsaved edits stay.

The choice is saved to your account, so it's the same when you sign in on another device. Charts, confirmation cards, Today on the home page, Waiting for you, and the authorization page that opens when you connect a platform all follow it. Apps built from the template follow it by default; report pages and email previews generated by Kumi keep their own colors and don't turn dark. If the choice can't be saved (for example, you're offline), Kumi switches back and shows "Couldn't change the appearance".

## Switch and create workspaces

1. Account menu → click the current workspace row to expand the list. Each entry shows your role there.
2. Click the workspace you want to go to, and you land on its Home.
3. To create one, click **New workspace**, fill in the **Workspace name** (up to 60 characters), click **Create**, and you'll see "Workspace created".

A new workspace is empty: ontologies, connections, memory and conversations all start from scratch, and you're its owner. It doesn't share data with your other workspaces; model connections can be brought over with "Copy from another workspace".

## Turn on the daily email for automated rule alerts

In the account menu, click **Also email me automated rule alerts (once a day)**; ticking it turns it on, and clicking again turns it off. This setting only applies to the current workspace; set it separately in other workspaces. If you don't see this item, this deployment doesn't have email set up, or this workspace has no automated rules that notify other people yet.

## Signing in, accepting invites and expired sessions

- **Signing in**: sign in with email and password, and you'll see the "Welcome back" page.
- **Signing up**: Kumi doesn't allow self sign-up by default; new members join through an invite link from the owner (open the link and set a name and password). Signing up directly shows "Open sign-up is disabled. Ask a workspace owner to add you as a member". See [Invited to a team? Do these three things first](/en/start/invited/).
- **On first deployment**: the first account becomes the owner of the first workspace (the "Create your account" page); when a **Setup token** is required, ask the platform administrator for it.
- **Session length**: one sign-in is valid for 7 days. When it expires, "Your session has expired" pops up on the current page; after signing in again you continue, with the current page and any unsent content kept.

## Common situations and limits

- **Too many wrong passwords**: 10 wrong attempts within 15 minutes on one account locks it temporarily, with "Too many incorrect passwords for this account. Try again in 15 minutes".
- **Verification emails**: can only be resent once per minute and at most 5 times a day; verification links are valid for 24 hours, and if one expires, resend it from account settings.
- **The new email is already used by another account**: "This email is already registered".
- **Switching workspaces fails**: "Couldn't switch workspace: …. Try again later or refresh the page.", and you stay in the original workspace.

## If something goes wrong

If you can't sign in, an invite link won't open, or you can't see things after switching, see [Can't see, can't edit, invite link expired, sign-in problems](/en/troubleshoot/access/).

## Related articles

- [Getting to know Kumi: the sidebar, the Workspace menu, ⌘K search, the account menu](/en/start/interface/)
- [Memory and team instructions](/en/memory/memory/)
- [Invited to a team? Do these three things first](/en/start/invited/)
- [Data security and privacy](/en/account/privacy-security/)
- Related ideas: [One Kumi, acting with your permissions](/en/philosophy/your-permissions/), [The same Kumi wherever you use it](/en/philosophy/same-kumi-everywhere/)
