# Quota Share for BB

Track tokens by subscription, model, session and turn. See your share, each member's share and the whole plan on one bar. Start locally and connect a private HTTPS Hub when you want to compare usage with other participants.

## Install

Start BB 0.52 or later. On the computer running the BB server, use Git and the BB CLI.

```sh
bb plugin install 'git:github.com/skywinder/bb-plugin-quota-share@^0.11.5'
```

Confirm the repository in BB. Check the result with `bb quota-share-peers status --json`. To update an existing Git install, run `bb plugin update quota-share-peers --range '^0.11.5'`. Your settings and history are kept. Uninstalling deletes the local ledger and settings.

Without Git, [download the plugin ZIP](https://github.com/skywinder/bb-plugin-quota-share/releases/download/v0.11.5/Quota-Share-0.11.5.zip) and extract it to a permanent location. On a Mac, open a terminal in the extracted `bb-plugin-quota-share-peers` folder containing `package.json` and run `bb plugin install "$PWD"`.

## First check

1. Open **Quota Share** at the bottom left of BB. Use **Settings → Display** to place the widget. Each subscription has one bar. The bar spans the plan. Green is you, grey is the remainder, lime green is pending attribution. The tick marks your quota. An ≈ marks an estimate. A dash means the value is unknown.
2. In **Settings**, set **My quota** and choose **Pause at quota** if BB should hold new messages there.
3. **Details** shows each model or session’s share of the plan and, in parentheses, of your own usage. Expand a row for its token mix.

## Compare usage

Upgrade your [self-hosted Hub](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.5/hub/README.md) first, then update both installations. In **Settings → Friends**, invite a friend privately. They paste the invitation in Quota Share settings and choose an account. Links expire after 15 minutes and work once. They grant no provider access.

**Share** publishes a subscription. **Show** changes your local display. Use **Rename** for local names. To share another account with a connected friend, choose **Share my own account by link** under **Quotas**. They paste the link in **Add subscription** and choose a matching account.

Enable **Share weighted estimates and upload status** on both devices for automatic percentages. **Others** includes usage not attributed to a member. When sync is delayed, check the timestamp under **Last reading** or select **Refresh**. Saved readings never trigger a pause.

On a Mac, enable **Count Codex outside BB on this Mac** before sharing to include Codex app and CLI usage. The optional **Share calibrated percentage** replaces your weighted estimate with an estimate from local steps. It cannot trigger a new pause on your device.

## Hermes

Hub administrators can [pair Hermes profiles](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.5/hermes/astra-quota-share/README.md) in **Settings → Hermes**. Each sends model and provider labels, token counts, timestamps, request categories and hashed event IDs. You can include one remote profile in your calibrated Codex estimate.

## Privacy

Hub receives shared pool and provider IDs, member and device aliases, period labels, model names, cumulative tokens and available percentages, including earlier usage this period. Optional reports include estimates, weight scale IDs, meter readings, timestamps, coverage and upload status. **Show my email** shares the selected address with the Hub and current and future members of that subscription. Turning off sharing removes the listing after a successful sync. Past records can remain. Messages, session logs, thread names and provider credentials stay local.

[User guide](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.5/docs/GUIDE.md) · [Budgets and estimates](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.5/docs/MEASUREMENT.md)
