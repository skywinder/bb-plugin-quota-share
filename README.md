# Quota Share for BB

See how much of your subscription you and other members have used. Check percentages by session and model, set a personal limit and let BB pause new messages when you reach it.

Quota Share starts locally. On a Mac you can include Codex used outside BB. A self-hosted HTTPS Hub lets trusted participants compare usage across separate networks without sharing credentials.

[User guide](docs/GUIDE.md) · [Budgets and estimates](docs/MEASUREMENT.md) · [Hub setup](hub/README.md) · [Plugin overview](PLUGIN_OVERVIEW.md) · [Release files](https://github.com/skywinder/bb-plugin-quota-share/releases/tag/v0.11.15) · [Interactive demo with sample data](https://github.com/skywinder/bb-plugin-quota-share/releases/download/v0.11.15/Quota-Share-demo.html)

![Quota Share in BB with sample usage data](docs/preview.png)

## Install

**Moving from Astra?** Follow the [migration steps](docs/GUIDE.md#move-from-astra) before installing Quota Share.

Start BB 0.52 or later. Run these commands on the computer hosting the BB server with Git and the BB CLI installed. Confirm the repository when prompted.

```sh
bb plugin install 'git:github.com/skywinder/bb-plugin-quota-share@^0.11.15'
bb quota-share-peers status --json
```

**Already installed?** To update an existing Git install, run `bb plugin update quota-share-peers --range '^0.11.15'`. Your settings and history are kept. Check `bb plugin list` if you have another build. Update local builds in place to preserve their ledgers. Two active copies may both intercept sends. Uninstalling deletes the plugin's settings and history.

**Without Git**, extract [Quota-Share-0.11.15.zip](https://github.com/skywinder/bb-plugin-quota-share/releases/download/v0.11.15/Quota-Share-0.11.15.zip) to a permanent location. On a Mac, open a terminal in the extracted `bb-plugin-quota-share-peers` folder containing `package.json` and run `bb plugin install "$PWD"`. Use `"$HOME/.bb/bin/bb"` if `bb` is missing from your path.

## Track Hermes Agent usage

Create a link under **Quota Share → Settings → Hermes** for each instance you want to track. Send the private link to the owner. A Hub with the plugin package lets the owner download the ZIP and copy setup instructions directly from the link. Otherwise send the ZIP separately.

Only the Hub administrator can see individual profiles. **Usage** shows a separate profile’s connection status and whether it recorded activity in the last seven days. Expand it for the 30-day request count and up to 12 provider and model pairs with the most activity. Each percentage is a share of all token activity recorded for that profile over 30 days, including pairs outside the list.

After pairing, the Hub admin can select a shared Codex account under **Settings → Hermes**. Link only a remote agent using that same account, with calibrated reporting enabled. **Usage** shows BB, other Codex apps and Hermes inside your share. Open **Details** for the model breakdown. Unlinked agents stay outside your percentage. Requires Quota Share and Hub 0.11 or later. See the [Hermes installation guide](hermes/astra-quota-share/README.md).

## Read your usage

**Usage** shows one bar per subscription. The full bar is the whole plan.

- Green is **Me**, each person has a name and a color of their own, grey is **Others**. The tick is your quota. The number on the right is how much of the plan is gone.
- The footer shows percentages of the full subscription. When a consistent plan breakdown is missing, **Plan by activity** divides the provider's total in proportion to recorded activity. With 12% used and a 5-to-1 ratio, the footer shows ≈10% and ≈2%. This display estimate never controls pauses or allowances.
- **Recorded activity** on the dashboard shows each participant’s share of all recorded activity for the period. The bar still ends at the provider’s total usage.
- **Others** is the estimated remainder of an attributable plan reading. It can include your own untracked work, missing events and rounding. Lime green shows usage awaiting attribution. An ≈ marks an estimate.
- If the provider reports several periods, choose one next to the name. The bar and all figures follow it. Overlapping periods are never added together.
- **Local model estimates** uses this Mac’s observed cost per token for each matching model when another member reports counts without a compatible percentage. Different cache and output patterns can affect accuracy. These estimates only affect the display.
- **Details** shows sync times, sessions, models and the split between BB and Codex outside BB. Rows can show a percentage of the full plan and a percentage of your own usage in parentheses. Linked Hermes usage appears separately in the main view and counts toward your combined quota once. Expand a row for its composition by percentage. **History** covers 7 or 30 days from the BB ledger and shows shares of recorded activity.

By default, open **Quota Share** at the bottom left of BB. To move the summary above the provider limits, choose **Provider Usage** under **BB Settings → Quota Share → Display** and apply the change. The summary also appears on the Provider Usage settings page in this mode. Select a period to open its models and sessions.

## Check your connection

The header shows the Hub address and last sync. If sync fails, **Check Hub** tests server health and your device key. **Settings → Friends** shows who is online and who has reported usage. Each person enables **Share** separately. When your local periods do not match, **Usage from Hub** shows the other reports separately. See [sync troubleshooting](docs/GUIDE.md#check-shared-usage).

## Set quotas

Open **Settings**. Each subscription has one line.

- **My quota** is your share of the whole plan. With a Hub the operator sets it. The device the operator put in charge can edit every member's quota right here.
- **Share** sends token totals by model to your Hub. Turn it off to stop. The Hub keeps past totals.
- **Pause at quota** holds new BB messages at your quota. You can always approve one turn.
- **Show** hides or shows the subscription. It never changes tracking, pausing or sync. **Show shared only** keeps shared subscriptions only.
- If the estimate is still rough, BB does not pause by default. Settings says so and offers **Pause anyway**.

Weights, token budgets, device splits and calibration are no longer in the interface. If you saved such rules earlier, they still apply. Settings names them and offers **Use simple quota**.

Read local totals without syncing or printing thread titles.

```sh
bb quota-share-peers status --json
bb quota-share-peers history --days 30 --json
```

## Invite someone

1. [Set up a Hub](hub/README.md) and connect your BB.
2. In **Settings → Friends** select **Invite**, then **Send…** or **Copy invite**. The message contains one link that works once for 15 minutes.
3. The recipient pastes the link or the code and HTTPS address in **Settings → Join a Hub** and selects **Connect and share**. Since 0.11.6, the plugin matches invited accounts automatically on sync, including accounts that BB loads later. Clear **Share matching BB subscriptions** for view only.

Several people can share a subscription. In **Settings → Friends** everyone can **Rename** the others. That name is a private label on this BB. On Hub 0.8, the device granted `HUB_ADMIN` also gets **Add person** and **Remove**. A new person's quota comes from the free share first and then from that device owner's own quota. The Hub shares the name entered when the person is added with the members of their pools.

Usage appears after the next sync, usually within 30 seconds. For an older invite without a saved sharing choice, select **Share matching BB usage** once. **Reinvite** reconnects an existing installation. Its current connection stays active until the link is used.

**Privacy.** Use accounts and seats allowed by your provider. Hub syncs shared usage and selected account labels. It receives pool-specific fingerprints for published accounts, aliases, windows, model names, cumulative token counts, optional weighted estimates, scale identifiers, meter readings, times, partial coverage flags, upload status and available percentages, including earlier usage in the current window. Messages, thread titles, project paths and provider credentials stay local. Keep device keys and invitations private.

## Count Codex outside BB

You can work directly in the Codex app, the terminal, VS Code and the SDK. In **Settings**, enable **Count Codex outside BB on this Mac** before sharing Codex. The BB server must run on that Mac. Initial pairing requires one verified Codex step made in BB in the current window. Until then, BB tracking continues. **Save and share** then covers the combined totals. The per-app breakdown stays local.

- [Desktop scanning](desktop.ts) reads `~/.codex/state_5.sqlite` in read-only mode on refresh and once a minute. BB must support `node:sqlite`. A matching session fingerprint, timestamp and token categories identify the profile. Each step must match the plan and a five-hour, daily or weekly reset. The latest provider poll bounds the snapshot.
- [Rollout parsing](rollout.ts) uses token records and turn metadata from live and archived JSONL files. It caches numbers, models and fingerprints. It skips repeated counters, counts only the verified last step after a gap and compares forked turns to avoid duplicates.
- Attribution follows each turn. Resuming a BB session in the Codex app counts as outside BB. Recorded BB steps take priority even if delayed. Verified native steps from before installation can count in the current window. Never add BB history or thread totals to the combined figure.
- A failed read preserves confirmed usage for that window and shows a warning. Leaving a pool preserves this local tracking. Turning it off removes the local snapshot. See the [Mac guide](docs/GUIDE.md#count-codex-outside-bb) for changing sources.

Auto-stop uses the combined total for new **BB** messages. It cannot stop Codex outside BB. Automatic reviews count toward those tokens but do not affect estimates. The status command includes `tokens`, `mac.bbTokens`, `mac.desktopTokens`, `mac.checkedAt`, available estimates and gaps. The history command covers BB only. For an independent comparison, run the [local Codex audit](docs/MEASUREMENT.md#check-codex-counts-independently).

## What counts

| Metric | Scope |
| --- | --- |
| Subscription | Provider, BB host and a local account fingerprint when available. Ambiguous activity appears separately. |
| Window | Each event counts once in each applicable window. A five-hour limit and weekly limit can overlap. Do not add them together. |
| Thread | Recorded BB events since installation across all periods. |
| Sessions and models | Unique events grouped by thread, provider session and model. The thread serves as a fallback when the session ID is missing. |
| Personal use | A fixed token or weighted budget, manual BB calibration or an automatic estimate. |
| Group token share | Member tokens divided by all tokens reported to Hub for the window. |
| Device remaining | The device ceiling minus its recorded use. A rebalance adds a share of the remaining quota to the amount already spent. |

A falling percentage alone does not reset a window. A missing reset time keeps it local with an approximate start. For known durations, the lower bound moves with time. Unrecognized periods start when observed. If a window expires offline, new events stay separate until BB reports the next boundaries.

The [measurement guide](docs/MEASUREMENT.md) explains [model weights](weights.ts), [automatic estimates](estimate.ts), confidence thresholds, calibration and forecasts. A configured budget is your own target. No forecast or unknown percentage can trigger a new hold. A confirmed overrun on measured models still applies if another model has no rate.

### Provider coverage

| BB source | Covered by tests | Check on your plan |
| --- | --- | --- |
| Codex | Cumulative counters, cache, account and model changes, multiple windows, queue and overlap with Codex outside BB | Provider polling delay and when a stop takes effect |
| Claude Code | Separate cache reads and writes, model-family limits, independent budgets | Available fields and reset boundaries |
| Gemini and Google through BB adapters | Family filters and ACP windows with or without reset times | Whether your adapter sends token events, limits and account identity |

BB is the primary data source. A request count cannot determine Gemini token usage. Without token events the plugin cannot count tokens. A quick account change between polls may go unnoticed. Logging out releases restrictions on that subscription. An API connection without a plan can still use a local budget.

### How it works

- [Collector](collector.ts) listens for events and polls `system.usageLimits` per host every minute. It saves cursors after recording events. A retry does not add tokens. After a counter reset, an unknown starting point or a model switch with missing updates, only confirmed steps count toward the affected quota.
- [Ledger](ledger.ts) stores deltas, local thread titles, short fingerprints and counters in BB's SQLite storage. It excludes prompt and reply text. Cache and reasoning subcounts do not inflate the total. Model-family filters use the model or window label and keep Gemini separate from Claude/GPT.
- [Recovery](recovery.ts) checks recent local Codex turns for missing model assignments. It compares BB requests, acknowledgments, session, sequence, time and token categories. A successful match updates attribution without adding tokens. Ambiguous records remain separate.
- [Guard](guard.ts) checks `message.dispatch` locally without a network call. Rejection takes priority over pause and warning. A one-time approval applies to one queue group. **Send now**, work outside BB and in-flight requests can exceed the limit. BB stops a whole thread, so checking the active turn and stopping it cannot be atomic.
- [Sync](sync.ts) sends cumulative per-model records over HTTPS. Pending records survive restarts. Changing a shared budget or scale creates a separate window, so coordinate changes at the next reset.
- [Server](server.ts) connects the collector, guard, settings and device key. [BB integration](app.tsx) provides the dashboard and footer. [Hub](hub/) stores plans and device acknowledgments. See [Hub operations](hub/README.md) for pairing, revocation, migration and backup.

## Build and verify

Use Node.js 24+, npm, Python 3, OpenSSL with `-addext` and the BB CLI. The build looks for `$HOME/.bb/bin/bb` and then `bb` on the path. Override the location with `BB_CLI`. These steps do not install or publish the plugin.

The build supports BB 0.52.0 and later. Run `bb plugin types --check .` separately with BB 0.52.1 to check the development SDK pin against that version.

```sh
npm ci
npm run typecheck
npm test
python3 -B -m unittest discover -s scripts -p 'test_*.py'
npm run build
npm run release:local
npm run verify:local
npm run verify
npm run release
(cd release && shasum -a 256 -c SHA256SUMS)
```

- `npm test` covers accounting, window changes, sessions, dispatch, UI, sync and Hub.
- `npm run verify:local` checks the built plugin in an isolated BB host with two sessions, a Gemini-to-Claude switch, a 50% threshold and repeated reads.
- `npm run verify` runs three isolated BB SDK hosts with two participants and two subscriptions. It checks quota isolation and revocation over HTTPS on loopback with a temporary certificate. No user credentials or paid model calls are needed.
- `npm run release` builds BB, Hub and Hermes archives plus the standalone demo, checks the extracted BB and Hub packages and writes checksums.

After installing, compare the provider, period, reset and total with BB's Provider Usage. To test a pause in a separate thread, temporarily set a local test budget below already recorded usage. Remove any unwanted queued message before restoring the original settings. Approving a turn can send a real provider request.

## Updates in 0.10.2

Upgrade your Hub first, then update both installations. Your connection and quota settings carry over. When the shared breakdown is delayed, **Last reading** shows the time of the last complete split for the same period. Select **Refresh** to retry. Saved shares never trigger a pause.

Open **Quota Share → Settings**. Use **Rename** beside yourself or a friend to set a private name on this computer. **Share** controls publishing. **Show** only changes your own display. The owner can enable **Show my email** on a shared subscription. This sends the account email to the Hub and members of that subscription, including future members. Otherwise the provider and shared pool identify the account. Turning sharing off removes the listing on successful sync. Already received data may remain in local history or backups.

For a subscription without a unique automatic match, use **Shared with me** to select the local account with the same allowance, then **Share usage**. For automatic percentages, both people enable **Share weighted estimates and upload status**. When a percentage is unavailable, check the last report time and whether both devices use the same plan and weights. The provider total and any local estimate are separate from the matched split.

To share a different account with an existing friend, tick **Share** under **Quotas**, open **Share my own account by link**, choose the recipient and create a link. Send it privately. The friend pastes it into **Add subscription** within 15 minutes. This makes a separate 50/50 pool and keeps both device keys. Choose **Add and share** for a unique match or **View only** to skip uploads. A subscription link grants no provider access.


### Independent estimates

For a shared Codex account with Mac tracking and weighted reports enabled, select **Share calibrated percentage** under **Quotas** and save. This replaces your weighted estimate in the shared report with a percentage calculated from verified local steps. It is optional per subscription. During gaps, a publisher also shares verified token and percentage subtotals by model. Step logs stay on this Mac. Turn it off to resume weighted reports. The Hub keeps each estimate independent and leaves unaccounted usage in **Others**. Incompatible totals show a warning and no combined estimate. Calibrated reports are approximate and cannot start an automatic pause on this device.
