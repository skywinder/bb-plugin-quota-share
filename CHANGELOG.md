# Changelog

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
