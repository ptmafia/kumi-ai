---
title: Invite members
description: Generate a single-use invite link to bring a colleague into your workspace, choosing Editor, Member or Viewer based on what they'll do. Links are valid for 7 days, and Kumi doesn't send email.
type: how-to
audience: human
assets: [ontology, connection]
capabilities: [T02]
philosophy: [your-permissions, assets-as-context]
roles: [owner]
plans: [free, starter, pro, enterprise]
verified: 2026-10-25@fff2ba85
---

Inviting a member means generating a single-use invite link for a colleague; once they open the link and set a password, they're in your workspace. For example, you've already built the "Promotion review" ontology and connected Meta and Shopify. As soon as Ajie from operations joins, Ajie can ask "What's Silver-Gray Runner's ROAS this week?" without connecting the data again or having the definitions explained again.

Why bring people into the same workspace instead of exporting results and sending them to colleagues? Because the ontology, connections, team instructions and team memory are all assets the team shares. As soon as a colleague joins, they can use them directly, and Kumi calculates the colleague's answers with the same definitions as yours (see [Assets are context](/en/philosophy/assets-as-context/)). By the end of this page you'll have an invite link to send them, and once they join they'll appear in the member list with the role you chose.

:::note[Before you start]
- **Who can do this**: the workspace owner. Other roles can't see the "Members" section.
- **What you need**: the person's email.
- **Plans**: Free has only 1 Editor (including the owner), so Free can't invite more Editors; Members and Viewers together are capped at 5. Paid plans charge by Editor seat, with unlimited Members and Viewers who don't take seats. See [Plans, credits, seats and billing](/en/account/plans-billing/).
:::

## The fastest way

Invitations can only be done by the owner in settings. Kumi won't send invitations or emails for you. When you first start using Kumi, the last step of "Get started with Kumi", **Invite your team**, is this same entry point.

You can ask Kumi which role to give first, then go invite:

> Ajie looks at numbers every day and handles their own confirmation cards, but shouldn't be able to change definitions. Which role should I choose when inviting Ajie?

> I want someone from our agency to see our weekly review page. Which role is safest?

> Kobayashi is going to help me build the ontology and connect Google Ads. Should I invite Kobayashi as an Editor? Can I do that on Free?

## What Kumi does and what you do

| Kumi does | You do |
|---|---|
| Generates a link tied to an email and role, valid for 7 days, usable once | Fill in their email and choose a role |
| Checks seats and headcount against your plan before inviting; when there isn't enough, shows an upgrade or add-seat dialog | Send the link to them yourself (chat tool or email, either works) |
| Checks against the current plan again when they join; records the join in the audit log | Regenerate the link if it expires or gets lost |

## Invite step by step

1. Open the account menu at the bottom of the sidebar, choose **Workspace settings**, and go to **Members**.
2. Click **Invite member** in the top-right.
3. Fill in their email under **Email**.
4. Under **Role**, choose a card: **Editor**, **Member** or **Viewer** (Editor by default).
5. Click **Generate invite link**.
6. The drawer changes to "Send this invite link". Click **Copy link**, and you'll see "Invite link copied".
7. Send the link to them and click **Done**.

![Invite member: fill in the email, choose a role, and generate a single-use invite link](/screenshots/en/members-invite.webp)

When they open the link, the page title is "Join "workspace name"", stating who invited them and with which role. Then there are three cases:

- **This email doesn't have a Kumi account yet**: fill in **What should we call you?** and **Set a password** (at least 10 characters), then click **Create account and join**.
- **They have an account but aren't signed in**: enter the password and click **Sign in and join**.
- **The browser is signed in to a different account**: the page says "You're signed in as …, but this invitation was sent to …. Sign out, then continue with the invited email." Click **Sign out of this account** and continue.

## What each option means

| Option | Meaning | Default | What changes if you change it | Can it be undone |
|---|---|---|---|---|
| **Email** | The link only works for this email; it can't be accepted with another account | Empty | — | If you sent it to the wrong person, revoke it and invite the correct email |
| **Editor** | Create ontologies and apps, connect data, manage skills and memory, and create and share assets | Selected | Takes 1 Editor seat | The role can be changed in the member list after they join |
| **Member** | Ask Kumi, use the team's apps, and save and share their own work. Can't create or change ontologies, skills, connections, or other settings | — | Doesn't take a seat; counts toward Free's limit of 5 | Same as above |
| **Viewer** | Can only view what's shared with them; can't run or edit anything | — | Doesn't take a seat; counts toward Free's limit of 5 | Same as above |

If you're unsure: choose **Editor** for people who'll connect data, build ontologies or build apps themselves; **Member** for people who only ask for numbers, read reports and handle their own confirmation cards; **Viewer** for people who only look at results. For a full comparison of all four roles, see [Roles and permissions at a glance](/en/team/roles/).

## What you'll see when it's done

- While they haven't accepted, the Members page has a **Pending invites** section: email, role, "Valid until <date>", with **Regenerate link** and **Revoke** on the right.
- The count in the header changes to "N members · M pending invites".
- Once they join, the row moves from "Pending invites" to the member list, and the audit log has two records: "Invited member" and "Member joined".

## Common situations and limits

- **Links are valid for 7 days and can be used once**: when a link has been used, has expired or was revoked, the person opening it sees "This invitation link isn't available".
- **Only the latest invite is kept for each email**: inviting again or clicking **Regenerate link** immediately voids the link sent before.
- **The email already belongs to a member**: generating fails with "This user is already a member".
- **You can't invite someone directly as Owner**: to add another owner, invite them as Editor first, then change their role after they join; to hand over your own ownership, use transfer. See [Change roles, remove members and hand over, transfer ownership](/en/team/members-manage/).
- **Not enough seats or headcount**: when Editor seats are full while inviting an Editor, workspaces paying automatically by card get the dialog "Add 1 editor seat(s)?", and confirming completes the invitation automatically; on Free, an upgrade dialog appears.
- **The plan was downgraded after inviting**: when they accept, the current plan is checked again, and if there isn't enough room, the join fails until you upgrade or add seats.
- **Expired invites stay in the list**, marked "Link expired. Generate a new one and send it again", and are cleaned up automatically after 30 days.

## Common questions

<details>
<summary>Which is better, inviting as Editor or as Member?</summary>

It depends on whether they'll change the team's things. If they'll connect Meta or Google Ads, build the ontology and set definitions, or build ad dashboards themselves, choose Editor, which takes 1 Editor seat. If they just ask for numbers daily, read the weekly report and handle confirmation cards in their own conversations, choose Member, which doesn't take a seat. It's fine to invite them as a Member first; the owner can promote them to Editor in the member list at any time, and you'll be prompted to add a seat if there aren't enough.
</details>

<details>
<summary>They say they didn't get an invitation email?</summary>

Kumi doesn't send email for you; an invitation is just a link. Click **Regenerate link** under "Pending invites", copy it and send it to them through a chat tool or your own email. The previous link is voided immediately, so two links are never valid at the same time.
</details>

## If something goes wrong

If the link won't open or they say they can't sign in, see [Can't see, can't edit, invite link expired, sign-in problems](/en/troubleshoot/access/); if you're told there aren't enough seats or you need to upgrade, see [Out of credits, hit a plan limit, not enough seats](/en/troubleshoot/plans-limits/).

## Related articles

- [Roles and permissions at a glance](/en/team/roles/)
- [Change roles, remove members and hand over, transfer ownership](/en/team/members-manage/)
- [Invited to a team? Do these three things first](/en/start/invited/)
- [Plans, credits, seats and billing](/en/account/plans-billing/)
- Related ideas: [One Kumi, acting with your permissions](/en/philosophy/your-permissions/), [Assets are context](/en/philosophy/assets-as-context/)
