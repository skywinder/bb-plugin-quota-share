# Quota Share for BB

Track token usage by subscription, session and model in BB. See your share, the provider total and the next reset in the sidebar. Choose whether BB should warn, pause or reject a message when you reach a limit.

Quota Share starts locally. On a Mac you can include Codex Desktop. A self-hosted HTTPS Hub lets trusted participants compare usage across separate networks without sharing credentials.

[User guide](docs/GUIDE.md) · [Budgets and estimates](docs/MEASUREMENT.md) · [Hub setup](hub/README.md) · [Plugin overview](PLUGIN_OVERVIEW.md) · [Release files](https://github.com/skywinder/bb-plugin-quota-share/releases/tag/v0.6.6) · [Interactive demo with sample data](https://github.com/skywinder/bb-plugin-quota-share/releases/download/v0.6.6/Quota-Share-demo.html)

![Quota Share in BB with sample usage data](docs/preview.png)

## Install

Start BB 0.52 or later. Run these commands on the computer hosting the BB server with Git and the BB CLI installed. Confirm the repository when prompted.

```sh
bb plugin install 'git:github.com/skywinder/bb-plugin-quota-share@^0.6.0'
bb quota-share-peers status --json
```

**Already installed?** Run `bb plugin update quota-share-peers` to update a 0.6.x Git install. Check `bb plugin list` if you have another build. Update local builds in place to preserve their ledgers. Two active copies may both intercept sends. Uninstalling deletes the plugin's settings and history.

**Without Git**, extract [Quota-Share-0.6.6.zip](https://github.com/skywinder/bb-plugin-quota-share/releases/download/v0.6.6/Quota-Share-0.6.6.zip) to a permanent location. On a Mac, open a terminal in the extracted `bb-plugin-quota-share-peers` folder containing `package.json` and run `bb plugin install "$PWD"`. Use `"$HOME/.bb/bin/bb"` if `bb` is missing from your path.

## Choose subscriptions

Open **Quotas & Hub**. Select a subscription and turn on **Share**, enter its pool ID, then **Save**. Turn off **Share** and save to leave a pool. Hub keeps past totals.

**Show** controls the usage bars and sidebar immediately, including all periods of that subscription. **Shared only** keeps subscriptions with a saved pool, even while the first reading is pending. Hidden subscriptions remain available in settings and History. Visibility never changes tracking, auto-stop or Hub sync.

In **Plan**, the tick marks your limit against the whole plan. In **Mine**, the right edge represents your full allocation and the tick marks how much you have used. For example, 42.5% of the plan with an 85% cap fills 50% of your personal bar. The bar stops at the edge on overrun, while the number shows the full amount.

## Read your usage

- **Total** in the sidebar shows the provider's reported consumption. **Mine** shows how much of your allocation you have used. Expand the list or open one limit for details. Select ⓘ for additional context.
- **Usage** shows one bar per subscription. Choose the period next to its name. **Me**, **Friend** and **Others** use that same period and the full plan as the denominator. A reserved friend shows a dash until the first sync. Others is the estimated remainder. It can include your own untracked work, missing events and rounding. A dash means the value is unknown. An ≈ marks an estimate.
- **Usage → Details** shows sources, sessions and model counts. Expand **Advanced · Charts & devices** for meters, member details and device limits. The **Quota Share** thread tab lists up to 200 recent turns, with older unlinked usage separate.
- **History** covers 7 or 30 calendar days from the BB ledger. Filter by model or thread title. Expand **Advanced · Daily chart** for the daily view. A separate history preview can show up to eight days of earlier BB activity.
- **Quotas & Hub** controls shares, budgets, warning thresholds, auto-stop and sync. Use **Advanced · Devices** to split your share across computers. Automatic estimates require consistent readings before they can pause work by default.

Read local totals without syncing or printing thread titles.

```sh
bb quota-share-peers status --json
bb quota-share-peers history --days 30 --json
```

## Try it with two people

1. In **Quotas & Hub**, choose a subscription on each computer. With one computer per person, try 50% per member and 100% of each share per device. Choose **Warn only** and save.
2. For a reproducible test, use the same window and a shared budget of 1,000,000 tokens. Each member gets 500,000. The provider may bill usage differently.
3. After an ordinary BB reply, open **Usage → Details**. Check the model, session and tokens. Refresh twice. Without new events, the total should stay the same.
4. For a shared view, [set up a Hub](hub/README.md). On each computer, go to **Quotas & Hub → Hub sync → Connect a device**. Enter the HTTPS origin and that device's one-time invitation. Select **Connect Hub**.
5. Select the same subscription, turn on **Share** and enter the same **Hub pool ID**. Use a different ID per subscription. Agree on window, units, weights and budget. Save and check **Usage → Details → Advanced · Charts & devices → Members** after the next sync, usually within 30 seconds.

Set the same shares locally so they apply offline before the first sync in a new window. Hub fixes the plan for each window when it receives its first report. An operator can explicitly [rebalance the remaining allowance](hub/README.md#rebalance-the-remaining-quota) between a member's devices.

**Invitations in BB.** With [device permissions enabled](hub/README.md), go to **Quotas & Hub → Hub sync → Invite friend → Copy code**. A code works once for 15 minutes. **Reinvite friend** reconnects an existing installation. Its current connection stays active until redemption.

**Privacy.** Use accounts and seats allowed by your provider. Hub syncs usage statistics only. It receives aliases, windows, model names, cumulative token counts and available percentages, including earlier usage in the current window. Messages, thread titles, project paths and provider credentials stay local. Keep device keys and invitations private.

## Include Codex Desktop

In **Quotas & Hub**, select Codex and enable **Include Codex Desktop on this Mac** before joining a pool. The BB server must run on that Mac. Initial pairing requires a verified BB step in the current window. Until then, BB tracking continues. To sync the combined totals, explicitly allow sharing for that subscription. The per-app breakdown stays local.

- [Desktop scanning](desktop.ts) reads `~/.codex/state_5.sqlite` in read-only mode on refresh and once a minute. BB must support `node:sqlite`. A matching session fingerprint, timestamp and token categories identify the profile. Each step must match the plan and a five-hour, daily or weekly reset. The latest provider poll bounds the snapshot.
- [Rollout parsing](rollout.ts) uses token records and turn metadata from live and archived JSONL files. It caches numbers, models and fingerprints. It skips repeated counters, counts only the verified last step after a gap and compares forked turns to avoid duplicates.
- Attribution follows each turn. Resuming a BB session in Codex Desktop counts toward Desktop. Recorded BB steps take priority even if delayed. Verified native steps from before installation can count in the current window. Never add BB history or thread totals to the combined figure.
- A failed read preserves confirmed usage for that window and shows a warning. Leaving a pool preserves local Desktop tracking. Turning off Desktop tracking removes the local snapshot. See the [Mac guide](docs/GUIDE.md#include-codex-desktop-on-a-mac) for changing sources.

Auto-stop uses the combined total for new **BB** messages. It cannot stop Codex Desktop. Automatic reviews count toward Desktop tokens but need an explicit `codex-auto-review` weight to affect estimates. The status command includes `tokens`, `mac.bbTokens`, `mac.desktopTokens`, `mac.checkedAt`, available estimates and gaps. The history command covers BB only. For an independent comparison, run the [local Codex audit](docs/MEASUREMENT.md#check-codex-counts-independently).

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
| Codex | Cumulative counters, cache, account and model changes, multiple windows, queue and Desktop overlap | Provider polling delay and when a stop takes effect |
| Claude Code | Separate cache reads and writes, model-family limits, independent budgets | Available fields and reset boundaries |
| Gemini and Google through BB adapters | Family filters and ACP windows with or without reset times | Whether your adapter sends token events, limits and account identity |

BB is the primary data source. A request count cannot determine Gemini token usage. Without token events the plugin cannot count tokens. A quick account change between polls may go unnoticed. Logging out releases restrictions on that subscription. An API connection without a plan can still use a local budget.

### How it works

- [Collector](collector.ts) listens for events and polls `system.usageLimits` per host every minute. It saves cursors after recording events. A retry does not add tokens. After a counter reset, an unknown starting point or a model switch with missing updates, only confirmed steps count toward the affected quota.
- [Ledger](ledger.ts) stores deltas, local thread titles, short fingerprints and counters in BB's SQLite storage. It excludes prompt and reply text. Cache and reasoning subcounts do not inflate the total. Model-family filters use the model or window label and keep Gemini separate from Claude/GPT.
- [Recovery](recovery.ts) checks recent local Codex turns for missing model assignments. It compares BB requests, acknowledgments, session, sequence, time and token categories. A successful match updates attribution without adding tokens. Ambiguous records remain separate.
- [Guard](guard.ts) checks `message.dispatch` locally without a network call. Rejection takes priority over pause and warning. A one-time approval applies to one queue group. **Send now**, work outside BB and in-flight requests can exceed the limit. BB stops a whole thread, so checking the active turn and stopping it cannot be atomic.
- [Sync](sync.ts) sends cumulative per-model records over HTTPS. Pending records survive restarts. Changing a shared budget or scale creates a separate window, so coordinate changes at the next reset.
- [Server](server.ts) connects the collector, guard, settings and device key. [BB integration](app.tsx) provides the dashboard, sidebar and thread views. [Hub](hub/) stores plans and device acknowledgments. See [Hub operations](hub/README.md) for pairing, revocation, migration and backup.

## Build and verify

Use Node.js 24+, npm, Python 3, OpenSSL with `-addext` and the BB CLI. The build looks for `$HOME/.bb/bin/bb` and then `bb` on the path. Override the location with `BB_CLI`. These steps do not install or publish the plugin.

```sh
npm ci
npm run typecheck
npm test
python3 scripts/test_codex_audit.py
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
- `npm run release` builds the plugin and Hub archives plus the standalone demo, verifies both extracted packages and writes checksums.

After installing, compare the provider, period, reset and total with BB's Provider Usage. To test a pause in a separate thread, temporarily set a local test budget below already recorded usage. Remove any unwanted queued message before restoring the original settings. Approving a turn can send a real provider request.
