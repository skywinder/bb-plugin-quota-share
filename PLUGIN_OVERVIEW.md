Track usage percentages, personal limits and shared subscriptions locally or with a private Hub.

## Install

Moving from Astra? [Copy your history and Hub pairing](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.13/docs/GUIDE.md#move-from-astra) before installing.

Use BB 0.52+ and Git on the BB server.

```sh
bb plugin install 'git:github.com/skywinder/bb-plugin-quota-share@^0.11.13'
```

Update an existing Git install with `bb plugin update quota-share-peers --range '^0.11.13'`. Updates preserve local history and settings. Uninstalling deletes them.

Without Git, [download the plugin ZIP](https://github.com/skywinder/bb-plugin-quota-share/releases/download/v0.11.13/Quota-Share-0.11.13.zip) and extract it to a permanent location. On a Mac, open a terminal in the extracted `bb-plugin-quota-share-peers` folder containing `package.json` and run `bb plugin install "$PWD"`.

## First check

1. Open **Quota Share** at the bottom left of BB. Use **Display** in its settings to move the summary into **Provider Usage**. The tick marks your quota, and ≈ marks an estimate.
2. In **Settings**, set **My quota** and choose **Pause at quota** if BB should hold new messages there.
3. **Details** shows each model or session’s share of the plan and, in parentheses, of your own usage. Expand a row to see the breakdown in percentages.

## Compare usage

Use a [self-hosted Hub](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.13/hub/README.md) running 0.11.6 or later for automatic matching. In **Settings → Friends**, invite a friend privately. They paste the invitation in Settings and select **Connect and share**. Matching BB accounts sync automatically. Clear the checkbox for view only. Links expire after 15 minutes and work once. They grant no provider access.

**Share** publishes a subscription. **Show** changes your local display. Use **Rename** for local names. To share another account with a connected friend, choose **Share my own account by link** under **Quotas**. They paste the link in **Add subscription** and choose **Add and share** or **View only**.

Enable **Share weighted estimates and upload status** on both devices for automatic percentages. **Others** includes usage not attributed to a member. When sync is delayed, check the timestamp under **Last reading** or select **Refresh**. Saved readings never trigger a pause.

On a Mac, enable **Count Codex outside BB on this Mac** before sharing to include Codex app and CLI usage. The optional **Share calibrated percentage** replaces your weighted estimate with verified model totals, including during gaps. It cannot trigger a new pause on your device.

## Hermes

Hub administrators can [pair Hermes profiles](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.13/hermes/astra-quota-share/README.md) in **Settings → Hermes**. Each sends model and provider labels, token counts, timestamps, request categories and hashed event IDs. You can include one remote profile in your calibrated Codex estimate.

## Privacy

Hub receives pool-specific account fingerprints for published subscriptions, shared pool and provider IDs, member and device aliases, period labels, model names, cumulative tokens and available percentages, including earlier usage this period. Optional reports include estimates, weight scale IDs, meter readings, timestamps, coverage and upload status. **Show my email** shares the selected address with the Hub and current and future members of that subscription. Turning off sharing removes the listing after a successful sync. Past records can remain. Messages, session logs, thread names and provider credentials stay local.

[User guide](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.13/docs/GUIDE.md) · [Budgets and estimates](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.13/docs/MEASUREMENT.md)
