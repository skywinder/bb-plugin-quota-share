# Quota Share for BB

Track tokens by subscription, model, session and turn. See your remaining share and the next reset in the BB sidebar. Start locally and connect a private HTTPS Hub when you want to compare usage with other participants.

## Install

Start BB 0.52 or later. On the computer running the BB server, use Git and the BB CLI.

```sh
bb plugin install 'git:github.com/skywinder/bb-plugin-quota-share@^0.6.0'
```

Confirm the repository in BB. Check the result with `bb quota-share-peers status --json`. To update an existing 0.6.x Git install, run `bb plugin update quota-share-peers`. Uninstalling deletes the local ledger and settings.

Without Git, [download the plugin ZIP](https://github.com/skywinder/bb-plugin-quota-share/releases/download/v0.6.6/Quota-Share-0.6.6.zip) and extract it to a permanent location. On a Mac, open a terminal in the extracted `bb-plugin-quota-share-peers` folder containing `package.json` and run `bb plugin install "$PWD"`.

## First check

1. Open **Quota Share** at the bottom left of BB. **Total** shows subscription usage. **Mine** shows how much of your own allocation you have used. Select a bar for details. Select an ⓘ button for an explanation.
2. In **Quotas & Hub**, select a subscription and set your personal share. Only change **Advanced · Devices** to split it across computers. For two people with one computer each, try 50% per person and 100% per device. A shared budget of 1,000,000 tokens gives each person 500,000 tokens.
3. Choose **Warn only** for a first test and save. You can also pause or reject new BB messages. The provider may account for usage differently. An ≈ marks an estimate. A dash means the value is unknown.
4. **Usage** shows one bar per subscription. Pick one period for the bar and member figures. Open **Details** for models and sessions. Expand **Advanced · Charts & devices** for extra meters. The **Quota Share** tab in a thread shows individual turns.

In **Quotas & Hub**, **Show** controls visibility independently of **Share**. **Shared only** filters by saved pools. In **Plan** the tick marks your cap. In **Mine** it shows usage against your own 100%.

## Compare usage

Set up a [self-hosted Hub](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.6.6/hub/README.md). Authorized devices can issue a single-use code under **Hub sync → Invite friend**. On the receiving computer, open **Hub sync → Connect a device** and enter the Hub URL and its own single-use invitation. Select **Connect Hub**. Turn on **Share** and enter the same **Hub pool ID** for the same subscription, agree on the window and budget, then save. Use a different pool for each subscription.

Check **Usage → Details → Advanced · Charts & devices → Members** after the next sync, usually within 30 seconds. A reserved **Friend** shows a dash until the first sync in that window. **Others** is the estimated remainder, which can include your own untracked usage. Estimates work in a pool when one device gets the member's full share. Use a common budget for multiple devices.

On a Mac, enable **Include Codex Desktop on this Mac** before joining a pool. Quota Share checks local counters against BB to avoid duplicates. Sharing the combined total requires separate consent. The per-app breakdown stays on the Mac. Auto-stop applies only in BB.

Hub receives aliases, window labels, model names, cumulative tokens and available percentages for the selected pools, including usage already recorded this period. Thread names, messages and provider credentials stay local. Hub does not grant access to a subscription.

[User guide](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.6.6/docs/GUIDE.md) · [Budgets and estimates](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.6.6/docs/MEASUREMENT.md)
