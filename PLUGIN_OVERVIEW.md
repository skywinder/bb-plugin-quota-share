# Quota Share for BB

Track tokens by subscription, model, session and turn. See your share, each member's share and the whole plan on one bar. Start locally and connect a private HTTPS Hub when you want to compare usage with other participants.

## Install

Start BB 0.52 or later. On the computer running the BB server, use Git and the BB CLI.

```sh
bb plugin install 'git:github.com/skywinder/bb-plugin-quota-share@^0.8.0'
```

Confirm the repository in BB. Check the result with `bb quota-share-peers status --json`. To update an existing 0.7.x Git install, run `bb plugin update quota-share-peers --range '^0.8.0'` once. Plain `bb plugin update quota-share-peers` stays within the saved 0.7.x range. Your settings and history are kept. Uninstalling deletes the local ledger and settings.

Without Git, [download the plugin ZIP](https://github.com/skywinder/bb-plugin-quota-share/releases/download/v0.8.0/Quota-Share-0.8.0.zip) and extract it to a permanent location. On a Mac, open a terminal in the extracted `bb-plugin-quota-share-peers` folder containing `package.json` and run `bb plugin install "$PWD"`.

## First check

1. Open **Quota Share**. Each subscription has one bar. The full bar is the whole plan. Green is you, each person has their own color, grey is everyone else and the tick is your quota. An ≈ marks an estimate. A dash means the value is unknown.
2. In **Settings**, set **My quota** and choose **Pause at quota** if BB should hold new messages there.
3. Open **Details** for models, sessions and history. The **Quota Share** tab in a thread shows individual turns.

## Compare usage

Set up a [self-hosted Hub](https://github.com/skywinder/bb-plugin-quota-share/blob/main/hub/README.md). In **Settings → Friends** select **Invite** and send the message. The other person pastes it into the same place in their BB and selects **Connect and share**. Both sides need version 0.7 or newer. The link works once for 15 minutes and already names the Hub and the shared subscriptions. Rename people privately in your own BB. With Hub 0.8 and `HUB_ADMIN`, the designated device can add, invite and remove people in Friends.

**Others** is the estimated remainder, which can include your own untracked usage. On a Mac, enable **Count Codex outside BB on this Mac** before sharing Codex to include the Codex app, the terminal, VS Code and the SDK. Matching steps count once. The per-app breakdown stays on the Mac, and pausing applies only in BB.

Hub receives aliases, window labels, model names, cumulative tokens and available percentages for the selected pools, including usage already recorded this period. Thread names, messages and provider credentials stay local. Hub does not grant access to a subscription.

[User guide](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.8.0/docs/GUIDE.md) · [Budgets and estimates](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.8.0/docs/MEASUREMENT.md)
