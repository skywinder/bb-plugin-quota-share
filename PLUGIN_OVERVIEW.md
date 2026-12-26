# Quota Share for BB

Track tokens by subscription, model, session and turn. See your share, each member's share and the whole plan on one bar. Start locally and connect a private HTTPS Hub when you want to compare usage with other participants.

## Install

Start BB 0.52 or later. On the computer running the BB server, use Git and the BB CLI.

```sh
bb plugin install 'git:github.com/skywinder/bb-plugin-quota-share@^0.10.2'
```

Confirm the repository in BB. Check the result with `bb quota-share-peers status --json`. To update an existing Git install, run `bb plugin update quota-share-peers --range '^0.10.2'`. Your settings and history are kept. Uninstalling deletes the local ledger and settings.

Without Git, [download the plugin ZIP](https://github.com/skywinder/bb-plugin-quota-share/releases/download/v0.10.2/Quota-Share-0.10.2.zip) and extract it to a permanent location. On a Mac, open a terminal in the extracted `bb-plugin-quota-share-peers` folder containing `package.json` and run `bb plugin install "$PWD"`.

## First check

1. Open **Quota Share** at the bottom left of BB. Choose its placement in **Settings → Display**. Each subscription has one bar. The full bar is the whole plan. Green is you, each person has their own color, grey is everyone else and the tick is your quota. An ≈ marks an estimate. A dash means the value is unknown.
2. In **Settings**, set **My quota** and choose **Pause at quota** if BB should hold new messages there.
3. Open **Details** for models, sessions and history.

## Compare usage

Set up a [self-hosted Hub](https://github.com/skywinder/bb-plugin-quota-share/blob/main/hub/README.md). In **Settings → Friends** select **Invite** and send the message. The other person pastes it into the same place in their BB and selects **Connect and share**. Use 0.10.2 on both devices and the Hub for weighted estimates. After updating, enable **Share weighted estimates and upload status** in Settings. The link works once for 15 minutes and already names the Hub and the shared subscriptions. Rename people privately in your own BB. With Hub 0.8 and `HUB_ADMIN`, the designated device can add, invite and remove people in Friends.

**Others** is the estimated remainder, which can include your own untracked usage. On a Mac, enable **Count Codex outside BB on this Mac** before sharing Codex to include the Codex app, the terminal, VS Code and the SDK. Matching steps count once. The per-app breakdown stays on the Mac, and pausing applies only in BB.

Hub receives aliases, window labels, model names, cumulative tokens and available percentages plus, when enabled, weighted estimates, scale identifiers, meter readings, times, partial coverage flags and upload status for the selected pools, including usage already recorded this period. Thread names, messages and provider credentials stay local. Hub does not grant access to a subscription.

[User guide](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.10.2/docs/GUIDE.md) · [Budgets and estimates](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.10.2/docs/MEASUREMENT.md)

## Updates in 0.10.2

Upgrade your Hub first, then update both installations. Your connection and quota settings carry over. When the shared breakdown is delayed, **Last reading** shows the time of the last complete split for the same period. Select **Refresh** to retry. Saved shares never trigger a pause.

Open **Quota Share → Settings**. Use **Rename** beside yourself or a friend to set a private name on this computer. **Share** controls publishing. **Show** only changes your own display. The owner can enable **Show my email** on a shared subscription. This sends the account email to the Hub and members of that subscription, including future members. Otherwise the provider and shared pool identify the account. Turning sharing off removes the listing on successful sync. Already received data may remain in local history or backups.

For an existing connection, use **Shared with me** to select the local account with the same allowance, then **Share usage**. For automatic percentages, both people enable **Share weighted estimates and upload status**. Missing data appears as a dash. The provider total and any local estimate are separate from the matched split.

To share a different account with an existing friend, tick **Share** under **Quotas**, open **Share my own account by link**, choose the recipient and create a link. Send it privately. The friend pastes it into **Add subscription** within 15 minutes. This makes a separate 50/50 pool and keeps both device keys. Accepting the link does not enable uploads. A subscription link grants no provider access.


### Independent estimates

For a shared Codex account with Mac tracking and weighted reports enabled, select **Share calibrated percentage** under **Quotas** and save. This replaces your weighted estimate in the shared report with a percentage calculated from verified local steps. It is optional per subscription. Step logs stay on this Mac. Turn it off to resume weighted reports. The Hub keeps each estimate independent and leaves unaccounted usage in **Others**. Incompatible totals show a dash. Calibrated reports are approximate and cannot start an automatic pause on this device.
