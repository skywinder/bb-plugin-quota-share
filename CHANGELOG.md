# Changelog

## 0.11.19 — 2027-01-02

- The Quota Share footer shows every selected period. Each name stays next to its percentage as the legend wraps. Hover over the timer for the reset date or open the dashboard for estimate markers and details.
- The footer replaces the Provider Usage integration. If you used the old placement, open Quota Share at the bottom left. The navigation shortcut remains optional.
- Shared Codex usage can now be estimated from reported model activity and changes in the provider meter. Linked Hermes counts once. Unmatched work can leave a gap or skew the split. These estimates never trigger a pause.
- Missing prices keep the last usable percentage dated. Forked sessions and delegated work use additional checks to reduce duplicate counting. Opening details reuses the dashboard calculation.
- Checkmarks, switches and primary buttons stay legible on translucent settings cards. Text status skips unused data and forecasts remain available with `status --json`.

Update in place to keep settings and history. For shared activity estimates, update the Hub first, retaining its data volume, then update each BB client. Older clients can continue reporting but may rely on average model costs. Local use still works without a Hub.

[Compare with 0.11.18](https://github.com/skywinder/bb-plugin-quota-share/compare/v0.11.18...v0.11.19)

## 0.11.19-rc.8 — 2027-01-02

- The compact view ends at the usage breakdown. Hover over the countdown for the exact reset time.
- Estimates keep the ≈ sign without adding “partial” to names. The calculation and quota checks are unchanged.
- Checkmarks, switches and primary button text stay visible on translucent settings cards.

## 0.11.19-rc.7 — 2027-01-02

- Quota Share now uses its own footer button and optional navigation entry. Users who had selected Provider Usage start with the button collapsed.
- The dashboard and compact panel share one calculation for percentages, saved readings and partial estimates. Opening details reuses the result. Estimated shares still cannot trigger a pause.
- Text status skips unused dashboard totals and model data. Forecasts remain available in `status --json`.

## 0.11.19-rc.6 — 2027-01-02

- Quota Share keeps each member’s last usable estimate and report time through a missing price. Hover over the dash or dated value to see why the current report has no percentage.
- The Hub prefers a BB guest’s weighted subtotal for priced models. When using publisher rates it skips models without a match. Unknown work stays unassigned.
- The Mac scan checks inherited fork counters against the parent. A tierless Codex step can contribute to a partial estimate when the exact reset and BB event agree. Pending child models no longer suppress verified Astra costs.

## 0.11.19-rc.5 — 2027-01-02

- A shared Codex week can show provisional personal percentages from matching provider readings even when individual reports have no price. Linked Hermes usage counts once inside its owner's share.
- Both panels distinguish the starting activity estimate from later meter changes and flag a matching-model average for legacy devices. The last reading stays dated during a polling mismatch.
- Activity estimates cannot change grants, pauses or the usage ledger.

## 0.11.19-rc.3 — 2027-01-01

- The panels flag separate estimates that exceed plan usage and show when the Hermes preview uses the assumed plan rate.
- The Hub explains when an estimate exceeds the meter. The rail and dashboard retain partial labels across rounding differences.

## 0.11.19-rc.2 — 2027-01-01

- Verified Mac intervals can still show a partial personal estimate and a separate Hermes estimate after a gap in a cumulative counter. Missing intervals remain unassigned.
- The Hub can show a partial subtotal for matching models when a child model is unknown. Neither this preview nor the local partial estimate affects allowances or pauses.
- Both panels keep member caps visible without a current estimate. Codex child events use verified model evidence when available. BB-only estimates above the provider reading are withheld.

## 0.11.19-rc.1 — 2027-01-01

- The version beside **Usage** includes the release candidate number.
- The dashboard shows **—** when a report has no usable estimate. A hollow dot marks the missing share. Confirmed zero usage still shows **0%**.
- **Unassigned** labels the yellow-green part of the plan in the dashboard and shared footer. Its percentage includes any increase since a saved breakdown. Hover over a segment to see the same percentage as in the legend.

This is a local plugin candidate. Quota calculations, automatic pauses, the Hub and Hermes are unchanged.

## 0.11.18 — 2026-12-31

- Quota Share groups local automatic usage updates from the same page. In a test with three quota windows, 30 updates took 3 full recalculations instead of 34. Fixed budgets and saved rates still trigger a check for each event.
- The dashboard skips duplicate refreshes and reuses open history while the data is unchanged. The next 30-second check picks up events from a host whose clock is slightly ahead.
- When a full Codex breakdown is unavailable, the Hub administrator can see **Hermes (partial)** as a separate percentage based on verified Mac intervals. This estimate stays outside the shared bar, uploads and pause decisions.
- The plugin no longer writes a second record per turn or offers a preview of activity before installation. The 7-day and 30-day history views and BB Provider Usage remain available.
- Saved manual rates still apply. You can cancel an unfinished measurement in Settings. Starting and finishing new manual measurements are no longer supported.

### Upgrade

For a Git install, run `bb plugin update quota-share-peers --range '^0.11.18'`. For a local install, extract `Quota-Share-0.11.18.zip` to a permanent folder and run `bb plugin install "$PWD"` inside `bb-plugin-quota-share-peers`. Keep the existing installation to preserve history, settings and pairing.

Check `bb plugin list` for `quota-share-peers@0.11.18` and reopen the panel. An existing 0.11.16 Hub and Hermes installation need no changes. If you still use Astra, follow the [one-time migration guide](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.18/docs/GUIDE.md#move-from-astra) first.

[Compare 0.11.17 with 0.11.18](https://github.com/skywinder/bb-plugin-quota-share/compare/v0.11.17...v0.11.18)

## 0.11.17 — 2026-12-31

- The compact widget and dashboard show one colored breakdown of plan usage. A small clock marks a saved value. Hover for its timestamp.
- Both participants use the same Hub estimates for shared usage. A new poll no longer replaces a peer’s plan percentage with their share of raw tokens or a second estimate from this Mac.
- When estimates total more than the provider reports, the display reduces each estimate proportionally. With estimates of 40% and 10% and a total of 40%, both participants see ≈32% and ≈8%. This calculation leaves uploads, quotas, transfers and automatic pauses unchanged.

### Upgrade

Update Quota Share on each BB server. For a Git install, run `bb plugin update quota-share-peers --range '^0.11.17'`. For a local install, extract the plugin ZIP to a permanent folder and run `bb plugin install "$PWD"` inside `bb-plugin-quota-share-peers`. Keep the existing plugin installed to preserve its data.

Check `bb plugin list` for `quota-share-peers@0.11.17` on both computers and refresh the panel. An existing 0.11.16 Hub and Hermes installation need no changes. If you still use the older Astra plugin, follow the [one-time migration guide](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.17/docs/GUIDE.md#move-from-astra) first.

[Compare 0.11.16 with 0.11.17](https://github.com/skywinder/bb-plugin-quota-share/compare/v0.11.16...v0.11.17)

## 0.11.16 — 2026-12-30

- A fresh personal estimate stays visible when another device can report activity but cannot price it. Quota Share keeps the plan scale stable during gaps. The Hub checks the period, device, counters and timestamps before showing separate percentages. These estimates do not authorize quota transfers or pauses.
- The compact panel and dashboard warn when separate estimates exceed the plan reading. Both use the same colors for **Recorded activity** and show a neutral bar when activity cannot be compared. Plan percentages remain separate.
- The compact panel drops the **Pending** placeholder and labels previous estimates with their reading time. New activity prevents an old personal zero from replacing a missing estimate.
- The footer icon follows BB’s normal and hover colors in light and dark themes. The panel still identifies paused and blocked usage.

### Upgrade

Update the Hub to 0.11.16 for the full reporting fix, including mixed client versions. Keep the existing Compose project, volume and settings. No database migration, new pairing or Hermes update is required.

For an existing Git installation, run `bb plugin update quota-share-peers --range '^0.11.16'` on each device and let both sync. This works from 0.11.8 and later. Keep the installed plugin and its data. BB 0.52.0 or later is supported.

[Compare 0.11.15 with 0.11.16](https://github.com/skywinder/bb-plugin-quota-share/compare/v0.11.15...v0.11.16)

## 0.11.15 — 2026-12-30

- Shared Codex windows show current independent percentages even when one participant's report is missing a calibrated estimate. Verified Mac subtotals stay visible and are marked as partial. The footer keeps these percentages visible while the confirmed split is pending.
- Separate estimates use the full plan as their denominator. When they exceed the provider reading, the dashboard flags the conflict and leaves the remainder unknown. These estimates do not control pauses or quota transfers.
- The human-readable `status` command shows usage in percentages and labels partial estimates. JSON status keeps its existing fields.

### Upgrade

Update an existing Git installation with `bb plugin update quota-share-peers --range '^0.11.15'`. Keep the existing plugin ID and data. The update preserves history, settings and pairing. BB 0.52.0 or later is supported. Hermes stays at 1.0.1.

Update the Hub to 0.11.15 to share separate estimates across devices. Rebuild it with the existing Compose project, settings and data volume. No new invitation or data migration is required. Older clients can continue to sync during the rollout. For the updated display, upgrade both clients and let them sync again.

[Compare 0.11.14 with 0.11.15](https://github.com/skywinder/bb-plugin-quota-share/compare/v0.11.14...v0.11.15)

## 0.11.14 — 2026-12-30

### Hermes and shared usage

- A separate Hermes profile now distinguishes an agent waiting for its first check-in, an online agent with no recorded requests in seven days, and an offline agent. If BB loses contact with the Hub, you can still see the last known check-in.
- A linked Hermes agent can be online while its reports are still queued. An empty period now leaves usage unknown, including in cached readings from 0.11.13. After a reset, a check-in alone cannot confirm 0%. A dated reading keeps its measured zero after disconnection.
- **Add person** checks the latest Hub receipt for each affected period on a linked plan. If the provider shows usage and Hermes has no counters yet, the local subtotal alone cannot release a solo owner's current quota. After a budget or reset time changes, an older receipt may delay adding a person for two minutes. On a plan linked to Hermes, allow just over two minutes after the first successful sync following an upgrade, reconnection or lost upload reply.
- **Last reports** shows **Pending** for an unconfirmed owner total, including after an offline upgrade or choosing **Separate** while offline.
- The folded summary keeps members without reports visible and labels their assigned caps separately, even when the provider reading is out of date.
- **Awaiting pairing** means someone has yet to connect. Expired subscription links disappear and the copy button checks the deadline again.
- **Friends** and **Last reports** distinguish a device’s connection from its usage. Someone can be online with no report for the current period. A confirmed **0%** stays visible. The **Others** explanation clarifies why the remaining usage cannot identify a person.
- The plugin ZIP includes the Codex audit self-test. Both package builds run it after extraction. The Hermes guide describes the seven-day activity indicator and the 30-day request count and model breakdown.

### Upgrade

Update an existing Store or Git installation in place with `bb plugin update quota-share-peers`. If your version range excludes 0.11.14, use `bb plugin update quota-share-peers --range '^0.11.14'`. BB 0.52.0 and later are supported. This patch preserves the plugin ID, history, settings and Hub pairing. The plugin works with Hub 0.11.13 and Hermes 1.0.1.

If you [return to 0.11.13](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.14/docs/GUIDE.md#rollback-after-an-update), keep the current database. On the next upgrade, BB checks for uploads made by the older version before allowing **Add person** on a linked plan.

The optional Hub 0.11.14 update also checks which periods it accepted in the administrator's latest counter upload before reducing current quotas for a new member. Sync usage after restarting the Hub.

Moving from Astra for the first time? Follow the [migration guide](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.14/docs/GUIDE.md#move-from-astra) before installing. If you already moved to Quota Share, leave Astra disabled and update Quota Share directly.

[Compare 0.11.13 with 0.11.14](https://github.com/skywinder/bb-plugin-quota-share/compare/v0.11.13...v0.11.14)

## 0.11.13 — 2026-12-30

### Usage in percentages

- The sidebar, Provider Usage summary, dashboard, tooltips, history, model and session details now use percentages. When individual estimates are missing or inconsistent, **Plan by activity** may divide the provider total in proportion to recorded activity. The ≈ label marks this approximation. The dashboard presents **Recorded activity** separately. Cost varies by model and cache use. These display estimates never control pauses.
- The interface distinguishes new activity from a saved zero, flags delayed reports and skips expired Hub periods. The sidebar icon has higher contrast in light and dark themes.
- Hub operators can run `node cli.mjs diagnostics 2` for two hours of upload and estimation diagnostics. The upgraded Hub stores up to seven days of five-minute aggregates and prunes them on sync.

### Upgrade

Update an existing Store or Git installation in place with `bb plugin update quota-share-peers --range '^0.11.13'`. BB 0.52.0 and later are supported. Existing Hub connections continue to work. Upgrade the Hub separately to use diagnostics.

Moving from the local Astra plugin? **Disable Astra before installing the Store version.** Follow the [one-time migration guide](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.13/docs/GUIDE.md#move-from-astra) to copy history, settings and Hub pairing. The helper requires an unused destination. Each browser imports Astra display choices if it has no existing Store preferences. To [roll back before resuming work](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.13/docs/GUIDE.md#roll-back-before-resuming-work), disable Store and run the helper with `--prepare-rollback` before enabling Astra. This keeps the Hub upload sequence current.

[Compare 0.11.8 with 0.11.13](https://github.com/skywinder/bb-plugin-quota-share/compare/v0.11.8...v0.11.13)

## 0.11.8 — 2026-12-29

### Provider Usage

- Choose **Separate Quota Share button** or **Provider Usage** under **Quota Share → Display**. The separate button is the default. Provider Usage shows the summary above the built-in limits in the sidebar and on its settings page. Select a period to open its models and sessions.
- A button hidden in an earlier version returns closed. If you had explicitly chosen Provider Usage, that choice is preserved. Display settings explain how to restore the separate button if Provider Usage is unavailable.
- Local and public builds can share one Provider Usage panel without fighting for the first position. When the active summary is removed, the other build can take its place. The summary also mounts when BB adds the panel in stages.

### Upgrade

For an existing Git install, run `bb plugin update quota-share-peers --range '^0.11.8'`. Keep the existing plugin ID to retain settings and history. BB 0.52.0 or later is supported. This update works with the existing Hub and Hermes integration.

[Compare 0.11.7 with 0.11.8](https://github.com/skywinder/bb-plugin-quota-share/compare/v0.11.7...v0.11.8)

## 0.11.7 — 2026-12-28

### Shared usage bars

- When member estimates exceed the provider reading or the split is still pending, the dashboard and sidebar can now show **Colors by reported tokens**. The bar still ends at the provider’s percentage. The colors compare token counts for the current period, which can differ from each person’s share of the cost.
- In the token view, the legend shows counts for each member and linked Hermes usage, even when the sidebar widget is folded. Hover over a segment for the exact count. The token view requires at least two positive counts. A delayed report is flagged after two minutes. Saved readings keep their original shares and date.
- Large groups now get additional colors so members beyond the first six no longer share a grey segment.

### Upgrade

For an existing Git install, run `bb plugin update quota-share-peers --range '^0.11.7'`. For a [new installation](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.7/docs/GUIDE.md), use the Git tag or BB ZIP. Keep the same plugin ID and ledger. The display change leaves quotas, pauses, reporting and historical data unchanged. Hub 0.11.6 remains compatible. The bundled Hub changes only its version number. No migration or new invite is needed. Hermes remains at 1.0.1.

[Compare 0.11.6 with 0.11.7](https://github.com/skywinder/bb-plugin-quota-share/compare/v0.11.6...v0.11.7)

## 0.11.6 — 2026-12-27

### Shared usage

- Choose **Connect and share** once. The Hub supplies the invited subscriptions and BB matches each account as it becomes available. Clear the sharing checkbox for view only. Explicitly disabled shares stay off. Ambiguous matches and combined Mac tracking need manual confirmation.
- The dashboard and widget show your tokens during gaps and keep **Refresh** available. Check **Shared** or **Local only** beside the period. Open the information icon or **Unassigned tokens** for details.
- When a Codex percentage is missing, the Hub can show an approximate share using the publisher’s cost per token for the same models and period. Codex entries without a model use the GPT-6.3 Astra rate for display. Named models retain their own rate. Cache and output mixes can differ. This estimate never triggers a pause or changes a quota.

### Upgrade

Back up and update the [Hub](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.6/hub/README.md) first, then update both plugins. For an existing Git install run `bb plugin update quota-share-peers --range '^0.11.6'`. For a [new installation](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.6/docs/GUIDE.md), use the Git tag or the BB ZIP. Keep your existing plugin ID and ledger. No new invite is required.

The Hub adds tables for invitation scope and pool-specific account fingerprints. Only published subscriptions send a fingerprint. Email remains optional. Already shared accounts keep syncing. For a previously skipped account, select **Share matching BB usage** once. With calibrated reporting enabled, the publisher can send verified per-model token and percentage subtotals during gaps. Automatic matches share current BB totals by model and enable weighted reports unless already disabled. Messages and titles stay local. Hermes stays at 1.0.1.

[Compare 0.11.5 with 0.11.6](https://github.com/skywinder/bb-plugin-quota-share/compare/v0.11.5...v0.11.6)

## 0.11.5 — 2026-12-27

### Quota Share in BB

- Open **Settings** on the dashboard to manage subscriptions, sharing, friends, Hermes and display options directly in BB’s plugin settings. Existing settings links still work.
- Refresh all subscriptions next to the last check time. The refresh arrow spins in place in the dashboard and bottom-left widget. The reading status sits next to the period, with an info button on narrow panels.
- The dashboard and sidebar separate local usage, linked Hermes usage and other members. **Details** shows the combined personal share and the breakdown by app. Session and model rows lead with percentages. Calendar history measures shares of recorded BB tokens.

### Codex accounting

- Delegated turns have independent counters. With Mac tracking enabled, Quota Share can recover a missing model name from a verified child session. A request made while a worktree is starting retains its subscription only if the account was already observed and remains unchanged.
- Recognized fork replays and late events from the same verified session cause fewer false gaps. Late child events no longer reset the parent counter. A child model queued for sharing as unknown stays in that category even if you later enable Mac tracking. Historical Hub totals are unchanged.
- When another member reports token counts without a compatible percentage, **Local model estimates** can use this Mac’s observed costs for matching models. Different cache and output patterns can affect accuracy. These display estimates stay on this device and do not trigger pauses.

### Upgrade

For an existing Git installation run `bb plugin update quota-share-peers --range '^0.11.5'`. For a [new installation](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.5/docs/GUIDE.md), use the Git tag or the BB ZIP. Keep your existing plugin ID to retain settings and history. The [Hub](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.5/hub/README.md) API and schema are unchanged from 0.11.2. The plugin adds a local table to remember queued classifications automatically. No new pairing is required. The Hermes plugin remains at 1.0.1.

[Compare 0.11.2 with 0.11.5](https://github.com/skywinder/bb-plugin-quota-share/compare/v0.11.2...v0.11.5)

## 0.11.2 — 2026-12-27

### Usage details

- Sessions and models show total tokens, the estimated percentage of the full plan and the percentage of your own usage in parentheses. Local budgets, relative cost estimates and token shares have separate labels.
- Expand a row to see the token mix in a segmented bar. Disclosure arrows have more space, and narrow panels stack the figures under the name.
- When some local Codex steps cannot be priced, the panel can show a partial estimate from verified steps in completed intervals. This display estimate stays local and cannot trigger a pause or change a Hub report.

### Upgrade

Update an existing Git install with `bb plugin update quota-share-peers --range '^0.11.2'`. For a [new installation](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.2/docs/GUIDE.md), use the Git tag or the BB ZIP. Keep your existing plugin ID and ledger. No database migration or new pairing is required. The [Hub](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.2/hub/README.md) remains compatible with 0.11.1. The Hermes plugin is unchanged at 1.0.1.

[Compare 0.11.1 with 0.11.2](https://github.com/skywinder/bb-plugin-quota-share/compare/v0.11.1...v0.11.2)

## 0.11.1 — 2026-12-27

### Hermes usage in Quota Share

Hub administrators can now invite separate Hermes profiles and see each one's usage by model. One remote agent can count toward your own shared Codex quota if you enable calibrated reporting. Only link an agent on the same account whose activity is absent from your Mac log. Other profiles stay separate. Denser usage rows make room for more subscriptions. A compact bar groups BB, other Codex apps and the linked agent.

### Fixes

- Remote Hermes estimates cannot start a BB pause. A linked agent without a recent heartbeat no longer counts as a complete reading.
- A missing report keeps the last dated reading visible. A confirmed idle period remains zero. If local calibration is missing, remote tokens stay visible while the percentage waits.
- Disconnecting Hermes stops new uploads and preserves usage already recorded. Changing the linked agent clears the old breakdown. An offline agent and a newly paired agent have distinct statuses.
- Repeated uploads are counted once. A temporary storage error no longer breaks the request hook. Older queued labels containing email addresses or URLs are masked without blocking later events.
- A partial scan no longer prevents a solo owner from adjusting a quota. The Hub still protects the owner's allowance when adding someone else.

### Upgrade

1. Back up your Hub database. Update the [Hub](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.1/hub/README.md) in the existing Compose project with the same volume and settings. The Hub ZIP includes the Hermes download.
2. For an existing BB Git install, run `bb plugin update quota-share-peers --range '^0.11.1'`. For a [new installation](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.1/docs/GUIDE.md), use the Git tag or BB archive. Keep the same plugin ID.
3. For an existing Hermes profile, update the plugin files in place and restart the idle gateway. Keep its plugin data and pairing. The Hermes package has its own version, 1.0.1. New profiles need a [private one-time invitation](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.1/hermes/astra-quota-share/README.md).

Hermes sends model and provider labels, token counts, timestamps, request categories and hashed event IDs. Messages, session names and provider credentials stay on the device.
