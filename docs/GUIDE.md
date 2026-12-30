# Using Quota Share

Quota Share works locally in BB. You can track one computer, include Codex used outside BB on a Mac or compare usage across computers through an optional [HTTPS Hub](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.14/hub/README.md).

## Install or update

Already using the local Astra build? [Copy its data first](#move-from-astra).

Start BB 0.52 or later. Run the following on the computer hosting the BB server, with the BB CLI and Git installed. Confirm the repository when BB asks.

```sh
bb plugin install 'git:github.com/skywinder/bb-plugin-quota-share@^0.11.14'
bb quota-share-peers status --json
```

For an existing Git install, run `bb plugin update quota-share-peers --range '^0.11.14'`. Your settings and history are kept. For a local copy, update the files in place. Check `bb plugin list` before installing a second copy. Running two copies can apply two dispatch checks. **Uninstalling deletes the plugin's local settings and ledger.**

Without Git, [download the ZIP](https://github.com/skywinder/bb-plugin-quota-share/releases/download/v0.11.14/Quota-Share-0.11.14.zip) and extract it to a permanent folder. On macOS, open a terminal in the extracted `bb-plugin-quota-share-peers` directory containing `package.json` and run `bb plugin install "$PWD"`. If `bb` is missing from your path, use `"$HOME/.bb/bin/bb"` in its place.

### Rollback after an update

Back up BB and the plugin data first. Keep the same `quota-share-peers` installation and its current database when reverting the plugin code to 0.11.13. Leave Astra disabled. Restoring an old database can roll back the upload sequence and cause the Hub to reject new reports. If you use a linked Hermes plan, wait to add people until you are back on 0.11.14. Allow just over two minutes after the first successful sync if the older plugin ran in the meantime.

## Move from Astra

For a first Store installation on the same BB 0.52 server, download and extract the release ZIP above. Open a terminal in the extracted plugin folder. Back up BB first. Pause new work and leave Astra installed. Run each command separately and continue only on success. Substitute your BB data directory if you use a custom one.

```sh
bb plugin disable astra-quota-share
python3 scripts/migrate_astra.py --data-dir "$HOME/.bb"
bb plugin install 'git:github.com/skywinder/bb-plugin-quota-share@^0.11.14'
```

The command selects 0.11.14 or a newer compatible patch from the Store repository. You can also install **Quota Share** from BB Community. Check the version before confirming. The one-time Astra migration requires at least 0.11.13.

The Python 3.9+ helper copies the SQLite ledger including pending uploads, quotas, names and sharing choices, and the existing Hub device key. It refuses a running Astra, an existing Store installation or destination data. It runs locally before installation. Keep the copied key private. A disconnected Astra without a key stays disconnected.

Reload each BB client on the same origin. The new plugin picks up Astra's placement, navigation and fold settings where the client has no Store preferences. Check **History** and **Quotas**. For a paired device, look for **Key accepted** in Quota Share settings. If the connection is stale or shows an error, use **Check Hub**. The button is hidden after a successful sync. Keep Astra disabled to avoid duplicate checks and reports. If installation fails after copying, retry only the installation step. If installation failed before Store was registered, you can re-enable Astra directly.

### Roll back before resuming work

If Store started, even an idle sync may have advanced the Hub sequence. Keep both installations and the original pairing. Before any new work, run these steps one at a time from the extracted plugin directory. Stop on any error.

```sh
bb plugin disable quota-share-peers
python3 scripts/migrate_astra.py --data-dir "$HOME/.bb" --prepare-rollback
bb plugin enable astra-quota-share
```

The rollback helper requires both copies to be disabled. For a matching Hub connection it advances only Astra’s outgoing sequence to at least the last Store value. Histories, settings and upload queues stay separate. Later work and changes do not merge. Leave Store disabled. Inspect the sync status in Astra. Use **Check Hub** if the connection is stale or shows an error. For an active shared period, confirm that the Hub accepted records and there is no warning about newer counters or rejected reports. An accepted key alone confirms only authentication.

## Read the bars

**Usage** shows one bar per subscription. The full bar is the whole plan.

| Mark | Meaning |
| --- | --- |
| Green, **Me** | Your estimated usage in points of the whole plan, next to your quota. |
| Another color, a person's name | What that person reported, next to their quota. The color stays with them. Larger groups get additional colors. |
| Grey, **Others** | The rest of the reported total. It can include your own untracked work, other clients, gaps and rounding. |
| Lime green | Plan usage that cannot be attributed yet, including any increase since the last shared reading. |
| Tick | Your quota. |
| Number on the right | How much of the plan the provider says is gone. |

An ≈ marks an estimate. If a participant has no report for the open period, the footer shows **Waiting** and their assigned cap when available, even when folded. **Waiting · cap 15%** means the participant can use 15% of the plan. Their usage is still unknown. If the provider reading goes stale, the footer keeps this status visible and hides outdated percentages unless there is a dated breakdown. Open the full view for all quotas and report details.

The footer uses the full subscription as its denominator. When the current breakdown is incomplete or conflicting, **Plan by activity** estimates each participant’s percentage from the size of their colored segment. At 12% total usage, someone with a quarter of the recorded activity sees ≈3% in the footer. The detailed dashboard lists their 25% under **Recorded activity** and keeps independent plan estimates separate. Model, output and cache costs can vary, so the proportional estimate never controls quota enforcement. Delayed reports or an older provider reading can leave the current breakdown unavailable.

The most urgent active period is selected by default. Use the selector next to the name to change it. The bar, reset time and member figures follow the same period. Overlapping periods are never added together.

**Details** shows sync times, the split between BB and Codex outside BB, sessions and models. **Plan (My usage)** shows the estimated percentage of the full subscription followed by the percentage of your own usage. For example, **≈6% (25%)** means this row used 6 points of the plan and a quarter of the 24 points you used. Expand a row for its composition by percentage. The bottom-left footer shows the same colors for all periods and names each person's share of the most urgent one. See [how the percentages work](MEASUREMENT.md#sessions-and-models).

## Choose where Quota Share appears

Open **BB Settings → Quota Share → Display** and choose **Separate Quota Share button** or **Provider Usage**. The separate button is the default. In that mode you can also enable a dashboard shortcut in the left navigation. **Provider Usage** moves the summary above the built-in limits in the footer and the Provider Usage settings page. Choose **Apply and reload** to save the placement in the current app or browser.

If the summary is missing, enable **Provider Usage** in **Installed plugins** or switch back to **Separate Quota Share button** under **Quota Share → Display**. A hidden button from an older version returns on upgrade unless you had explicitly chosen Provider Usage. The restored button stays closed until you open it.

## Set your quota

Open **Settings**. Each subscription has one line.

- **My quota** is your share of the whole plan. In a shared subscription the Hub decides. The device its operator put in charge can edit all quotas. Others see their number as **set on Hub**.
- **Share** sends totals to the Hub. Turn it off and save to stop. Earlier totals remain on the Hub.
- **Pause at quota** holds new BB messages at your quota until the period resets or you approve one turn. While the estimate is rough, BB does not pause by default. Settings says so and offers **Pause anyway**.
- **Show** changes visibility immediately and only on this BB server. Hidden subscriptions keep their history, tracking, pausing and sharing. **Show shared only** filters out local subscriptions.

An edited shared quota applies to the open period when each member uses one device, everyone whose quota changes synced within the last two minutes and the new quotas still cover what is already spent. Otherwise it starts after the reset, and Settings shows the numbers in effect until then.

**Rules from earlier versions.** Token budgets, model weights, device splits, warning thresholds and other limit actions are no longer in the interface. Saved ones still apply. Settings lists them under **Custom rules still apply**. Select **Use simple quota** and save to clear them. See [budgets and estimates](MEASUREMENT.md).

## Count Codex outside BB

Nobody has to work only through BB. With this setting on, Quota Share also counts the Codex app, the terminal, VS Code and the SDK on this Mac.

| Where someone works | Counted | Paused at quota |
| --- | --- | --- |
| BB, any provider | Yes | Yes |
| Codex app, terminal, VS Code or SDK on the Mac that runs their BB | Yes, with this setting on | No |
| Codex in the cloud or on a computer without BB | No, it appears in **Others** | No |
| Other providers outside BB | No, it appears in **Others** | No |

This requires a local BB server on the same Mac as Codex and signed in to the same account. The first connection needs at least one Codex message sent in BB in the current window. After that, BB only has to keep running. Quota Share compares BB records with the local index and logs under `~/.codex`.

1. In **Settings**, turn off **Share** for Codex and save if it is on.
2. Enable **Count Codex outside BB on this Mac** and save. **Usage → Details** shows the two separately. Matched steps count once.
3. To sync the combined usage, turn on **Share** and select **Save and share**. Other members see combined model totals and available percentages from the start of the period, including earlier recorded usage. The app split stays on your Mac.

Turning off **Share** or disconnecting from the Hub preserves the local snapshot. Totals already sent remain on the server. Turning off this setting removes the local snapshot and returns to BB-only tracking.

Auto-stop in BB uses the combined total. It cannot stop Codex outside BB.

Versions before 0.8 counted only the Codex app. If the setting was already on, terminal, VS Code and SDK sessions now count too.

## What happens at your quota

With **Pause at quota** on, BB holds a normal send until the limit clears or you select **Continue once**. A standalone `/compact` with no arguments or attachments can proceed and does not consume the approval.

If a model is unknown and a matching family has reached its limit, select the model explicitly. You can also approve one turn. Check the queue first because BB may group messages. Approval applies only to that thread and queue group, lasts up to five minutes and expires on restart.

Automatic estimates only affect future sends. A saved fixed budget or manual calibration can also stop an active turn. If the active turn cannot be confirmed, Quota Share leaves it running and checks the next send instead. If BB does not confirm a stop, inspect the thread. After a stop, send the next turn yourself. Completed actions do not replay automatically.

BB's **Send now** bypasses the queue check. In-flight work and delayed events can overshoot a limit. Usage after a manual override still counts. No external notifications are sent.

## Connect to a shared Hub

The operator [starts the Hub](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.14/hub/README.md) and pairs the first device. Participants can use different networks.

**Invite someone.** In **Settings → Friends** select **Invite** next to their name. **Send…** opens the system share sheet where the browser supports it. **Copy invite** copies a message with the link. The link works once for 15 minutes. Closing the panel hides it. A new link replaces a pending one.

**Several people.** Each person has their own seat, link, name and color. Everyone sees everyone else's usage in the subscriptions they share.

- **Rename** gives someone a name that only you see. Clear it to return to the original name.
- **Add person** appears on the device the Hub operator [put in charge](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.14/hub/README.md#manage-people-and-quotas-from-bb). Enter a name and a quota and choose the subscriptions, then invite them. The quota comes from the free share first and then from your own. Nobody else's quota changes. Reducing your share in an open period requires enough verified unused quota. If the selected plan has a linked Hermes agent, BB syncs before adding the person. If the Hub hasn't accepted the latest reading for an affected period, refresh usage and retry. After a budget or reset time changes, allow just over two minutes for the previous report to expire. On a linked plan, also allow just over two minutes from the first successful sync after upgrading from 0.11.13, reconnecting a device or missing an upload reply. Usage updates continue during this wait. If the Hub accepts an incomplete report, the new person may have to wait until the reset.
- **Remove** cuts that person's access at once and frees their quota. Their past usage stays in the open period.

**Accept an invite.** Open **Quota Share → Settings → Join a Hub**, paste the message or link and check the address. A code plus the HTTPS address also works. Select **Connect and share** once. The Hub supplies the available subscriptions. BB compares each published account fingerprint locally, including after a delayed provider login. Clear **Share matching BB subscriptions** before connecting for view only.

**After upgrading.** Existing invite connections check published accounts on sync. For older connections without a saved sharing choice, select **Share matching BB usage** once to send this period’s counters and enable reports unless previously disabled. Manual unsharing is remembered. If there are several matches or you count Codex outside BB, confirm the account manually. The Hub and authorized participants receive a digest scoped to this server and pool. An email is sent only with permission.

**Hub pool.** This field appears only when two of your subscriptions would use the same pool or the Hub can’t match one. Enter the name the operator gave that pool.

**Reinvite.** A connected person needs a new link only to reconnect the original installation with its ledger intact. The old device key works until the link is used. If someone is connected but their usage is blank, check that **Share** is on in their Settings and that the period and reset time match. For a different installation, ask the operator for a separate device ID.

The one-time code sits after the `#` in the link, so browsers do not send it to the server. Still treat the message as private.

During a connection loss, the device keeps its last confirmed allowance for that window. Check the last sync time before relying on a peer's totals. Turn off **Share** and save to leave one subscription, or select **Disconnect** to leave all of them.

If the Hub cannot confirm removal of your published subscriptions, uploads stop and your device keeps its key. Retry **Disconnect** once the Hub is reachable. **Forget locally** discards the key without confirmation. Your subscriptions and email may remain visible until a Hub administrator withdraws access.

Use authorized accounts and seats. Hub syncs pool-specific account fingerprints for published subscriptions, aliases, pool IDs, windows, models, cumulative tokens and available percentages. With shared estimates enabled it also receives weighted estimates, a scale identifier, meter readings and timestamps, partial coverage flags and upload status. Members may see why an upload was empty. It does not send thread names or IDs, text, project paths or provider credentials. A pool ID does not check whether two accounts share a provider allowance. Only group subscriptions that actually draw on the same limit.

## Check shared usage

Open **Quota Share** to see the HTTPS address, last successful sync and server status. If sync fails, **Check Hub** tests the public health endpoint and runs authenticated sync. BB’s **Set** badge means a device key is stored. **Key accepted** confirms an authenticated reply. A server can pass the health check and still reject a key. An accepted key with no uploaded records means the Hub has no new usage from this device. Check the reason under Friends or on that device. On existing installations select **Share weighted estimates and upload status** to enable the new calculation. This setting applies to all shared subscriptions on that Hub. A new **Connect and share** enables this option. Saving another subscription never changes the setting. View-only users can separately select **Share upload status with members**. Clear the checkbox to stop sending extended reports. Older clients can only show a generic warning. Sync retries every 30 seconds. If a device goes offline, saved limits still apply.

| What you see | What to check |
| --- | --- |
| View only | In **Settings → Quotas** choose the right subscription, enable **Share** and select **Save and share**. You can continue viewing other reports without sending yours. |
| Online with no usage | The device contacted Hub. Check Share on that device, then refresh the provider in BB. A period needs a reset time before sharing. Waiting means no report has arrived. Pending means the percentage is unavailable. |
| Different period or settings | Compare pool, period label, reset and budget on both devices. **Usage from Hub** lists other reports separately. They never change your local quota or pause a message. |
| Sync issue | Check the reason next to the address. A rejected key requires reconnection. Check the device allocation for a rejected pool. Avoid using the same device key on two installations. |
| Unavailable or stale | Check the network, DNS, certificate and proxy. Use **Check Hub** again. Old readings show when the last sync succeeded. |

In **Settings → Friends**, **Online** means the Hub saw a paired device in the last two minutes. **Usage** shows when the Hub received the latest report for an open period. A device can be online before it sends its first report. **No report this period** means the share is unknown. A confirmed **0%** means the device reported zero usage. **Awaiting pairing** means the plan link is incomplete. The invitation code may already have expired. During a Hub outage, check the last known time. Older Hubs may lack presence information.

Someone using the subscription without a reporting device may contribute to **Others**, along with missing events and rounding. That remainder cannot tell you who was active or how much any one person used.

## See past activity

Open **Usage → Details → History** and choose 7 or 30 days. Search by thread title or model, then select a bar for the day's usage. Switch back to **Current period** to see the active window instead of the historical breakdown.

The optional BB history preview looks back up to eight days, bounded by the selected window and model. BB may have already removed some records. Because past account identity is uncertain, preview events do not affect limits, sync or auto-stop. Separately verified Codex steps may already be in the Mac total. Never add a history preview to current usage.

## Track a Hermes profile

Update the Hub first. As its administrator, open **Settings → Hermes** and create a private link for each profile. Send the link directly to the owner. They have 15 minutes to [install and pair](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.14/hermes/astra-quota-share/README.md). Keep the link out of AI prompts. Opening the page or downloading the package does not consume the invitation.

Each profile starts separately. **Waiting for agent** means the Hub has yet to receive its first check-in. **Online · No usage in 7 days** means the agent has checked in recently and the Hub has recorded no requests in that period.

Expand a profile in **Usage** for its measured request count over 30 days. The table lists up to 12 provider and model pairs with the most activity. Each percentage uses all token activity recorded for that profile over those 30 days. If some pairs fall outside the list, the visible shares can add up to less than 100%.

To include one remote agent in your share, enable calibrated reporting for a shared Codex account, then choose it under **Settings → Hermes**. Check that the agent uses the same account and its activity is absent from your Mac log. A missing local calibration delays the combined percentage. Open **Usage → Details** for the model breakdown. See [how the estimate works](MEASUREMENT.md#hermes-and-the-shared-codex-quota).

## Updates in 0.10.2

Upgrade your Hub first, then update both installations. Your connection and quota settings carry over. When the shared breakdown is delayed, **Last reading** shows the time of the last complete split for the same period. Select **Refresh** to retry. Saved shares never trigger a pause.

Open **Quota Share → Settings**. Use **Rename** beside yourself or a friend to set a private name on this computer. **Share** controls publishing. **Show** only changes your own display. The owner can enable **Show my email** on a shared subscription. This sends the account email to the Hub and members of that subscription, including future members. Otherwise the provider and shared pool identify the account. Turning sharing off removes the listing on successful sync. Already received data may remain in local history or backups.

For a subscription without a unique automatic match, use **Shared with me** to select the local account with the same allowance, then **Share usage**. For automatic percentages, both people enable **Share weighted estimates and upload status**. When a percentage is unavailable, check the last report time and whether both devices use the same plan and weights. The provider total and any local estimate are separate from the matched split.

To share a different account with an existing friend, tick **Share** under **Quotas**, open **Share my own account by link**, choose the recipient and create a link. Send it privately. The friend pastes it into **Add subscription** within 15 minutes. This makes a separate 50/50 pool and keeps both device keys. Choose **Add and share** for a unique match or **View only** to skip uploads. A subscription link grants no provider access.

**Awaiting pairing** means the recipient has yet to connect. This status can remain after the link expires. Use **Replace link** to generate a new one.


### Independent estimates

For a shared Codex account with Mac tracking and weighted reports enabled, select **Share calibrated percentage** under **Quotas** and save. This replaces your weighted estimate in the shared report with a percentage calculated from verified local steps. It is optional per subscription. During gaps, a publisher also shares verified token and percentage subtotals by model. Step logs stay on this Mac. Turn it off to resume weighted reports. The Hub keeps each estimate independent and leaves unaccounted usage in **Others**. Incompatible totals show a warning and no combined estimate. Calibrated reports are approximate and cannot start an automatic pause on this device.
