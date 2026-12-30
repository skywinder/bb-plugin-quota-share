# Astra Quota Share for Hermes Agent

This plugin sends token usage from one Hermes profile to an Astra Quota Share Hub over HTTPS. Use a separate invitation for each profile or host you want to see as a distinct instance. The Hub administrator names each instance and can revoke its upload credential.

## Update an existing profile

The Hermes plugin has its own version, 1.0.1. The ZIP on GitHub Releases uses the Quota Share release version in its filename. An invitation downloads `astra-quota-share.zip`. Check `plugin.yaml` inside either archive for the agent plugin version.

Update the Hub first. Back up the plugin and its data. Replace only the files under `plugins/astra-quota-share/` and leave `plugin-data/astra-quota-share/` untouched. Restart the gateway when idle and check `connect.py status` in the same profile. No new invitation is needed.

## Install and connect

1. Open the private invitation in a browser. Download the ZIP or ask the sender for it. Give Hermes the ZIP and the setup instructions only. Keep the link out of chat. Extract the archive and put its `astra-quota-share` directory in the profile's `plugins/` directory. For the default profile this is `~/.hermes/plugins/astra-quota-share/`. For Docker or Umbrel, copy it into the Hermes data volume and run the commands as the Hermes user in that environment.
2. Run the pairing script from your own terminal and paste the full invite at the hidden prompt. Check the Hub shown before confirming. The link expires in 15 minutes.

   ```sh
   python3 "${HERMES_HOME:-$HOME/.hermes}/plugins/astra-quota-share/connect.py" connect
   hermes plugins enable astra-quota-share
   ```

   For a named profile, use its plugins path and pass `--home /path/to/profile` to `connect.py`. Use `hermes -p PROFILE plugins enable astra-quota-share` to enable it for that profile.
3. Restart the Hermes gateway, or start a fresh Hermes CLI process. Make one model request. The administrator should see the instance under **Quota Share → Settings → Hermes** after the next sync.

Run the same script with `status` to see the pairing and queued count, or with `flush` to upload queued events immediately. `disconnect` removes the local pairing. Flush pending data first if you want to keep it on the Hub. The administrator can independently block uploads with **Disconnect** in BB. A revoked key stops capture and uploads when the Hub confirms rejection with HTTP 401. Pending events stay with that profile and cannot be sent under a new identity. To disconnect with an undeliverable queue, explicitly use `disconnect --discard-pending` only if you want to delete those events. Check `status` before disconnecting. The agent keeps pending events unless you explicitly discard them. Generate a fresh link for a replacement installation.

If you lost the response after pairing, retry `connect` with the same link and profile. After 15 minutes only an already accepted pairing with its original key can recover the receipt. An agent that stops checking in appears offline after two minutes.

## What gets measured

- Successful model attempts with token counters reported through Hermes Agent's [API request hooks](https://hermesagent.com/docs/user-guide/features/hooks). Requires `post_api_request`. Auxiliary work is included when Hermes provides `post_auxiliary_call` with token counts. Provider paths that omit usage, including some streamed auxiliary calls, are outside coverage.
- The Hub receives the timestamp, provider, model, request category, hashed event identifier and token buckets. Provider and model labels containing an email address or URL are replaced with `unknown`. The plugin sends no conversations, user or session names, tool data, paths or provider credentials. The Hub labels the source using its name from the invite.
- Capture starts after pairing and enabling the plugin. Pending events are kept in SQLite through restarts and Hub outages. The Hub deduplicates retransmissions and retains history when an agent disconnects.
- In **Usage**, the Hub administrator can see whether a separate profile has reported activity in the last 7 days. **Online** means the agent checked in recently, even if it made no requests.
- Expand a profile to see its measured request count over 30 days and up to 12 provider and model pairs with the most activity. Each percentage uses the profile’s total recorded token activity over those 30 days, including pairs outside the list.
