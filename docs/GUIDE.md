# Using Quota Share

Quota Share works locally in BB. You can track one computer, include Codex Desktop on a Mac or compare usage across computers through an optional [HTTPS Hub](../hub/README.md).

## Install or update

Start BB 0.52 or later. Run the following on the computer hosting the BB server, with the BB CLI and Git installed. Confirm the repository when BB asks.

```sh
bb plugin install 'git:github.com/skywinder/bb-plugin-quota-share@^0.6.0'
bb quota-share-peers status --json
```

For an existing Git install in the 0.6.x range, run `bb plugin update quota-share-peers`. For a local copy, update the files in place. Check `bb plugin list` before installing a second copy. Running two copies can apply two dispatch checks. **Uninstalling deletes the plugin's local settings and ledger.**

Without Git, [download the ZIP](https://github.com/skywinder/bb-plugin-quota-share/releases/download/v0.6.6/Quota-Share-0.6.6.zip) and extract it to a permanent folder. On macOS, open a terminal in the extracted `bb-plugin-quota-share-peers` directory containing `package.json` and run `bb plugin install "$PWD"`. If `bb` is missing from your path, use `"$HOME/.bb/bin/bb"` in its place.

## Choose subscriptions

Open **Quotas & Hub** and select a subscription by name. Its status is **Local**, **Pending** (assigned to a pool but awaiting a report), or **Shared**. Each subscription has two independent controls.

- **Show** changes visibility immediately for all its periods. The setting stays on this BB server. **Shared only** filters out local subscriptions, while remembering individual preferences. Uncheck the filter to restore local subscriptions. If the list is empty, use **Manage subscriptions**.
- **Share** enables Hub sync after you enter a pool ID and save. Turn it off and save to stop syncing. Earlier totals remain on the Hub.

Hiding a subscription preserves history, local tracking, alerts, auto-stop and current sharing. Open **History** to review hidden subscriptions.

On the **Plan** scale (sidebar **Total**), the fill is the provider total and the tick is your cap. A fixed token budget has a different unit and does not put a tick on the provider scale. On **Mine**, the tick follows your usage and 100% is your personal allocation. For example, spending 42.5% of the plan against an 85% cap uses 50% of your allowance. A missing or stale reading has no tick. Overruns keep their numeric value even when the bar is full.

## Read the sidebar

Open **Quota Share** at the bottom left of BB. Use the arrow to show one limit or the full list. Each row shows the time until reset. Hover or focus a row for the exact date, then select it to view the full breakdown. **Collapse** returns to the compact view. Select an ⓘ button for details about a figure or setting.

| View | What it measures |
| --- | --- |
| **Total** | The provider's reported consumption across the subscription. |
| **Mine** | The fraction of your personal share used. Spending 25 points of a 50% allocation fills half the bar. |
| **Usage** | Current windows, local sources, model counts, sessions and available estimates. |
| **History** | The selected subscription's BB ledger for 7 or 30 calendar days. |
| **Quotas & Hub** | Shares, budgets, auto-stop behavior and optional sync. |

**Usage** shows one bar per subscription, even if the provider supplies multiple limits. The most urgent active period is selected by default. Use the selector next to the subscription name to change the period. The bar, reset time and member figures follow the same period. Overlapping periods are never added together. Switching to **Mine** only changes the scale of the bar. **Me**, **Friend** and **Others** stay relative to the full plan. Select ⓘ for token totals and notes on missing readings.

Open **Details** for models and sessions. Expand **Advanced · Charts & devices** for meters, sources, members and device limits. The daily chart is under **History → Advanced · Daily chart**.

A budget makes your personal percentage relative to that budget. An ≈ marks an estimate. A dash means there is no reliable value. **Others** is the portion of the reported total left after subtracting attributed usage. It can include untracked work on your own devices, other clients, gaps and rounding. **Friend** shows a dash for a reserved seat until the first report in that window. If the readings cannot be compared, available token counts remain visible.

## Set your first quota

1. Open **Usage** and refresh. If no subscriptions appear, check the provider connection in BB. The plugin polls once a minute. After a normal reply, open **Details** to check the model, session and tokens. Refresh twice. With no new activity, the total should stay the same.
2. In **Quotas & Hub**, select the subscription. For two participants with one device each, try a personal share of 50% and a device share of 100%. If you use two computers, open **Advanced · Devices** and divide your own share between them, for example 80/20.
3. Start with **Warn only** and a shared budget of 1,000,000 tokens. A personal share of 50% gives you 500,000. Select **Save**. Use the same budget, units and window across participants.
4. When you're ready, choose how BB should respond at the limit. See [budgets and estimates](MEASUREMENT.md) for alternatives to a fixed token budget.

Without Hub each installation has its own ledger. It cannot verify other devices' shares or see their counters.

## Include Codex Desktop on a Mac

This requires a local BB server on the same Mac as Codex. The first connection needs at least one matching BB step in the current window. Quota Share compares BB records with the local index and logs under `~/.codex`.

1. Select Codex in **Quotas & Hub**. If it already has a pool, turn off **Share** and save first.
2. Enable **Include Codex Desktop on this Mac** and save. Open **Usage → Details → Advanced · Charts & devices** to see BB, Desktop and their combined total. Matched steps count once. Filter the breakdown by app to compare models and sessions.
3. To sync the combined usage, turn on **Share**, enter the pool ID, select **Share combined BB and Codex Desktop usage with the Hub** and save. This choice applies to the selected subscription. Other members see combined model totals and available percentages from the start of the window, including earlier recorded usage. The app split stays on your Mac.

To stop sharing, turn off **Share** or withdraw consent and save. Disconnecting from Hub also preserves the local Desktop snapshot. Totals already sent remain on the server. Turning off Desktop tracking itself removes the local snapshot and returns to BB-only tracking.

Auto-stop in BB uses the combined total. It cannot stop work in Codex Desktop. A combined Mac total supports a budget or automatic estimates. Manual calibration requires BB-only tracking.

## Choose what happens at the limit

In **Quotas & Hub → At the limit**, choose a policy for each subscription.

| Setting | What BB does |
| --- | --- |
| **Warn only** | Shows the warning and lets messages through. |
| **Pause and allow one retry** | Holds a normal send until the limit clears or you approve one turn. |
| **Reject new messages** | Refuses the send without queuing it. Resend manually when ready. |

Rejection takes precedence over a pause, and a pause takes precedence over a warning. A standalone `/compact` with no arguments or attachments can proceed during a pause if every applicable policy allows it. It does not consume a one-time approval.

If a model is unknown and a matching family has reached its limit, select the model explicitly. In pause mode you can also approve one turn. Check the queue first because BB may group messages. Approval applies only to that thread and queue group, lasts up to five minutes and expires on restart.

For a manually calibrated limit or a fixed budget, you can allow an active turn to finish or set a grace margin in percentage points before a stop. Automatic estimates only affect future sends. If the active turn cannot be confirmed, Quota Share leaves it running and checks the next send instead. If BB does not confirm a stop, inspect the thread. After a stop, send the next turn yourself. Completed actions do not replay automatically.

BB's **Send now** bypasses the queue check. In-flight work and delayed events can overshoot a limit. Usage after a manual override still counts. No external notifications are sent.

## Connect to a shared Hub

The operator [starts the Hub](../hub/README.md) and pairs the first device. Participants can use different networks.

**Invite a friend.** On an authorized device, open **Quotas & Hub → Hub sync → Invite friend**. Choose a seat if several are available. Select **Copy code** and send it privately with the Hub URL. The code works once for 15 minutes. Closing the panel hides it. Replacing a pending code invalidates that code.

**Already connected.** If you see **Reinvite friend**, the device is already paired. A blank usage number alone does not require pairing again. First confirm the same pool, period and reset time. To reconnect the original installation with its ledger intact, select **Reinvite friend → Create replacement**. The old device key works until redemption. For a different installation, ask the operator for a separate device ID.

**Connect a device.**

1. Open **Quotas & Hub → Hub sync → Connect a device**. Enter an HTTPS origin such as `https://quota.example.org` in **Hub URL**. Use no path. Paste your **One-time invite** and select **Connect Hub** within 15 minutes.
2. Select a subscription, enable **Share** and enter the **Hub pool ID** supplied by the operator. Use a different ID for each subscription. Agree on the accounting mode, window, budget and units. If Desktop is enabled, confirm sharing the combined counters.
3. Save and open **Usage → Details → Advanced · Charts & devices → Members**. Allow about 30 seconds for sync. If a member is missing, compare pool IDs, reset times, window labels and budgets.

During a connection loss, the device keeps its last confirmed allowance for that window. Check the last sync time before relying on a peer's totals. Set local shares in advance. They apply until the first successful sync of the next window. Turn off **Share** and save to leave one pool, or select **Disconnect device** to leave all of them.

Use authorized accounts and seats. Hub syncs aliases, pool IDs, windows, models, cumulative tokens and available percentages. It does not send thread names or IDs, text, project paths, email or provider credentials. A pool ID does not check whether two accounts share a provider allowance. Only group subscriptions that actually draw on the same limit.

## See past activity

In **History**, choose a subscription and time span. Search by thread title or model, then select a bar for the day's usage. The **Quota Share** tab on a thread lists models and up to 200 recent turns. Counter updates and model changes within a turn do not add turns. Older events without a reliable turn link appear separately.

The optional BB history preview looks back up to eight days, bounded by the selected window and model. BB may have already removed some records. Because past account identity is uncertain, preview events do not affect limits, sync or auto-stop. Separately verified Codex steps may already be in the Mac total. Never add a history preview to current usage.
