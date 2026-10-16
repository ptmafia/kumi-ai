---
name: kumi-actions
description: Change things on ad and commerce platforms through Kumi (change a budget, pause or resume ads, update product status) safely. Every action needs the user's confirmation; high-risk ones can only be confirmed inside Kumi.
---

# Platform actions

Kumi can change settings on connected platforms through **ontology actions** (for example "change daily budget", "pause campaign"). These spend real money, so:

1. **Find the object first** with `kumi_resolve_entity` (get its `oid`); act on one object at a time.
2. **Check what is possible** with `kumi_list_actions` (`type` or `object`): action names, parameters and allowed ranges, and the risk level.
3. **Submit** with `kumi_run_action` (`action`, `object`, `args`). Kumi validates it with the user's permissions and shows a preview of exactly what will change (before → after, stock warnings).
4. **Wait for the user.** Nothing is executed until the user confirms:
   - platform writes, bulk changes and anything that changes spend are **high risk**: they can only be confirmed on the Kumi confirmation page (the user gets a link; some clients open it for them);
   - lower-risk requests may be confirmed in a card or a form your client shows.
5. **Check the outcome** with `kumi_action_status`. Report "executed", "rejected", "expired" or "failed" as returned. Kumi never retries a platform write automatically—if the result is unknown, tell the user to check the platform before trying again.

Never claim an action was done before `kumi_action_status` says `executed`, and never try to approve it yourself. If the user wants to change the parameters, submit a new request (or the user can edit allowed fields on the confirmation page).
