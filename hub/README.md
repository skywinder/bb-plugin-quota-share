# Quota Share Hub

Hub lets a trusted group compare usage and divide a quota across computers. Each BB installation connects outbound to the same HTTPS address. Participants can use separate networks. Nobody needs access to another person's BB, SSH, or provider credentials.

Hub is optional. Set up [local tracking](https://github.com/skywinder/bb-plugin-quota-share/blob/v0.11.19/docs/GUIDE.md) first. Use accounts and seats permitted by your provider. Hub receives usage statistics and any subscription labels you explicitly share.

Hub 0.11.16 and later keep a valid independent percentage visible when another report has no price or rate. A device can see its own fresh estimate while waiting for a matching peer. These estimates do not affect grants or pauses. Keep the existing volume and pairings when upgrading. Older clients can continue uploading. Update each BB client to Quota Share 0.11.19 to use the same normalized estimates. Older Hubs support basic reporting. To enable activity-based estimates, upgrade the Hub first and keep the existing volume.

With weighted reporting enabled, compatible clients can send per-model counters, weighted costs, unpriced token counts, a weight signature and, for a linked agent, its opaque identifier and cost. Individual activity reports and price references use temporary tables. The Hub persists one aggregate checkpoint per window in SQLite (`meter_steps`). It contains seat and device identifiers, model totals or costs, the meter and estimated shares. Expired checkpoints are deleted on a subsequent sync. A guest previously reporting direct weights must refresh those weights after a Hub restart before the split can resume.

Hub 0.11.19 keeps unknown models unpriced. A matched subset can still appear as a partial estimate even if another named model has no rate. With 0.11.19 clients, the Hub first checks for the BB guest’s own weighted cost for complete model rows. Only the publisher can supply rates for other members. Partial model references expire with the report and are held in memory. If that estimate exceeds the meter the Hub withholds the percentage and returns an optional diagnostic flag. Existing clients can continue syncing with no database migration.

## Upgrade to 0.11.6

Upgrade the Hub before the two plugins. Older clients can keep syncing. The account_matches table stores one pool-specific digest per published account. The invite_scopes table keeps opaque per-device references for pools assigned at pairing, including those awaiting publication. The roster exposes it only to authorized participants. Publishers need 0.11.6 for matching. Withdrawal removes the digest. No new endpoint or key rotation is required. An older Hub can use the existing volume, but automatic matches need 0.11.6 and will fail closed on downgrade. Hermes stays at 1.0.1.

Back up SQLite with its backup API or stop the Hub before copying the database and WAL. Keep your Compose project, volume, environment and admin identity. Extract the Hub ZIP over the existing service files, then rebuild the service as shown below. Existing devices and paired agents keep their keys. If you build from Git, first run `python3 scripts/pack_hermes.py` from the repository root to include the invitation download. The release ZIP already contains it.

## Run the service

Run the commands below on the server from the same `hub/` directory each time. Compose uses the project name to select its data volume. The admin CLI works directly with the server's SQLite database. Members, devices, revocation and key rotation require the server CLI. In-app invitations are disabled by default.

### Existing HTTPS reverse proxy

Start the service and check its local health endpoint.

```sh
docker compose up -d --build
curl -fsS http://127.0.0.1:8787/health
```

Route a dedicated HTTPS hostname to `http://127.0.0.1:8787` on that host. Forward the `Authorization` header. Keep request bodies and authorization headers out of logs. Keep the backend port bound to loopback.

### New HTTPS endpoint with Caddy

Point a DNS name at the server and allow inbound TCP traffic on ports 80 and 443. Replace the example with the DNS name alone, without a scheme, port or path.

```sh
export HUB_DOMAIN=quota.example.org
docker compose -f compose.yaml -f compose.https.yaml up -d --build
curl -fsS "https://${HUB_DOMAIN}/health"
```

Caddy obtains and renews the certificate. Use the same domain and both `-f` arguments for future operations on the whole stack. The base Compose file suffices for `exec`. Give clients an HTTPS origin such as `https://quota.example.org`, without a path or redirects.

### Local development

The container runs Node.js 24. Outside Compose, use Node.js 22.13+ with `node:sqlite`. Run `node server.mjs` and replace `docker compose exec -T hub node cli.mjs` below with `node cli.mjs`. Both processes must use the same `HUB_DATA_DIR`, which defaults to `./data` relative to the working directory. The server listens on `127.0.0.1:8787` by default. Set `HOST` and `PORT` to change the bind address.

## Connect two people

Start with a subscription whose window label and reset time match on both computers. In this example, two members each get half the subscription and one device per member gets their entire share.

```sh
docker compose exec -T hub node cli.mjs plan test '{"me":{"cap":50,"devices":{"mac":100}},"friend":{"cap":50,"devices":{"pc":100}}}'
docker compose exec -T hub node cli.mjs invite me mac
docker compose exec -T hub node cli.mjs invite friend pc
```

Each `invite` command prints a **single-use secret valid for 15 minutes**. Send only the intended recipient's code over a private channel. Keep invitations out of logs, tickets and Git. A fresh invitation for an unpaired device invalidates the previous code.

1. Build one link per device. It holds the HTTPS origin, that device's code and the shared pools as `provider:pool` pairs. Example `https://quota.example.org/#invite=CODE&share=codex:test`.
2. In each BB, open **Quota Share → Settings**, paste the link and select **Connect and share**.
3. After both clients report usage, allow about 30 seconds for sync. Compare the members under **Usage**.

To count **Codex outside BB** as well, enable **Count Codex outside BB on this Mac** before sharing Codex. The first sync includes available model totals and percentages since the start of the window, including earlier usage. The per-app breakdown stays local. To change sources, turn off **Share** and save first. Leaving a pool or disconnecting preserves this local tracking and previously sent totals.

Automatic estimates are available in a pool when one device has 100% of its member's share. The plugin does not learn from changes to the shared meter. For multiple devices per member, agree on a budget instead.

## Optional invitations from BB

The operator can let one paired device issue codes for specific seats. Pair the issuing device with the CLI first. For the example above, add these lines to the Compose project's `.env` file on the server.

```env
HUB_INVITE_FROM=me/mac
HUB_INVITE_TO=friend/pc
```

To let that device manage people and quotas too, see [the next section](#manage-people-and-quotas-from-bb).

Run `docker compose up -d --build hub` with the same project and volume. If your reverse proxy filters paths, allow HTTPS `POST` to `/v1/invite`, `/v1/quota`, `/v1/member` and `/v1/member/remove` with the authorization header, and `GET /` for people who click a link instead of copying it. The endpoints accept the issuing device's existing credential.

1. In **Settings → Friends** on the issuing device, select **Invite** and send the message. The link expires in 15 minutes and works once. It lists only pools where that member has a quota. A new link replaces a pending one.
2. The recipient pastes the message into **Quota Share → Settings** and selects **Connect and share**.
3. For an already paired seat, use **Reinvite** only to reconnect the original installation with its ledger intact. Its existing key keeps working until the link is used. Redemption replaces the key without clearing counters. Use a separate device ID for a fresh installation.

`HUB_INVITE_TO` accepts up to 64 comma-separated `member/device` pairs belonging to other members. Both devices must appear together in a configured plan. A code grants the recipient that device's access across all pools, so list only seats the issuer is trusted to recover. Revoked seats and devices awaiting CLI rotation are unavailable. A member named `owner` gets no automatic permission.

To disable in-app invitations or management, remove the matching entries and recreate the service with the same Compose command. Pending in-app codes require an active grant and the original issuer credential at redemption. Previously paired devices keep their keys. Never log codes or response bodies.

## Manage people and quotas from BB

Two settings put one paired device in charge of the pools it belongs to. Both are off by default, and `HUB_INVITE_FROM` implies neither.

```env
HUB_ADMIN=me/mac
```

`HUB_ADMIN` allows everything below. `HUB_QUOTA_FROM` takes the same value and allows only the first item. Clients need version 0.8 to manage people.

- **Edit member quotas.** An edit applies to an open window only if every member has one device there, no rebalance is pending, everyone whose quota changes reported in the last two minutes and the new quotas cover what is already spent. Other windows keep their allocation until the next reset. A device that goes offline right after such an edit keeps its previous quota until it syncs again.
- **Add a person.** Hub creates a permanent member ID from the name and one device called `bb`. The quota comes from the unassigned share first, then from the administrator's own quota, which stays at 1% or more. Starting in 0.11.14, the Hub can reduce an administrator's current quota only for periods accepted in that device's latest counter upload and only by the verified unspent amount. After a Hub restart, sync usage before adding a person. Other periods keep their allocations until reset. The name is visible to everyone who shares a pool with them.
- **Invite anyone in those pools**, without listing them in `HUB_INVITE_TO`.
- **Remove a person** from those pools. If they are left without pools, their keys and pending links stop working at once. Recorded usage stays and the ID is never reused.

It cannot change the split between devices, create pools or remove itself. Use the CLI for that. Treat this device's key as an administrator credential.

## Track Hermes Agent instances

Set `HUB_ADMIN` as above and update both Quota Share and the Hub to 0.11 or later. In the administrator's BB, open **Settings → Hermes** and create one private link per instance. The release includes the agent ZIP. When building from a source checkout, run `python3 -B ../scripts/pack_hermes.py` inside `hub/` before rebuilding the container to enable downloads. The landing page only submits the code to this Hub when the recipient explicitly requests the ZIP. Downloading leaves the invitation valid. A paired, expired or cancelled link no longer authorizes a download. Without a packaged ZIP, send the archive separately.

The administrator can include a remote agent in a shared Codex quota. In **Usage → Details**, expand the linked profile to see its 30-day request count and up to 12 provider and model pairs with the most activity. Each percentage is a share of all recorded token activity for that profile over 30 days, including pairs outside the list. The admin-only period endpoint returns per-model Codex sums for the selected instance and interval.

Hermes credentials can only upload to their own source. They cannot read dashboards or access BB quota pools. The server keeps past measurements when the administrator disconnects an instance. If the HTTPS proxy filters routes, allow `POST /v1/hermes/invite`, `/v1/hermes/package`, `/v1/hermes/join`, `/v1/hermes/upload`, `/v1/hermes/period` and `/v1/hermes/revoke` and continue forwarding authorization headers.

## Add subscriptions or computers

Give each subscription its own pool ID, even for two plans from the same provider. Here, one member splits their half of Codex 80/20 between a desktop and a laptop. A second plan uses a different split.

```sh
docker compose exec -T hub node cli.mjs plan codex '{"me":{"cap":50,"devices":{"desktop":80,"laptop":20}},"friend":{"cap":50,"devices":{"mac":100}}}'
docker compose exec -T hub node cli.mjs plan gemini '{"me":{"cap":60,"devices":{"desktop":50,"laptop":50}},"friend":{"cap":40,"devices":{"mac":100}}}'
docker compose exec -T hub node cli.mjs status
```

- Choose aliases for members and devices. Identifiers are 1–64 ASCII letters, digits, dots, underscores or hyphens, starting with a letter or digit.
- Member caps total at most 100%. Each member's device shares must total exactly 100%. Use at most two decimal places. The BB editor accepts your own quota from 1% to 100%.
- The first usage report fixes the roster and plan for the full window. Running `plan` again changes **future windows**. Only the administrator's changes in BB can reach an open one. An offline device keeps its existing allocation.
- Match the pool ID, window label, reset time and accounting mode. For a fixed budget, agree on the total, units and weights. Each model's cumulative counter belongs to one member and device in that window.

If provider polls differ by **less than five seconds**, Hub can match a single open window with the same pool, label and budget. The response preserves each client's exact timestamp. Multiple candidates require an exact match. A gap of five seconds or more creates separate windows. Closed windows ignore late records. Use the timestamp from `status` for admin commands.

Invite each new computer once. For a new group using the second example, run the following.

```sh
docker compose exec -T hub node cli.mjs invite me desktop
docker compose exec -T hub node cli.mjs invite me laptop
docker compose exec -T hub node cli.mjs invite friend mac
```

After pairing, turn on **Share** for each subscription in BB. Without an invite link that names the pool, BB uses the provider ID as the pool ID, such as `codex` or `claude-code`. Name pools accordingly. Hub ignores records for unknown pools and devices outside the plan.

### Reconnect or replace a device

To reconnect the **same installation with its original ledger**, rotate its key. This immediately invalidates the old key and prints a new single-use invitation.

```sh
docker compose exec -T hub node cli.mjs rotate me laptop
```

Reconnect in BB and turn on **Share**. Keep the existing counter sequence intact. Never reuse this invitation for a fresh installation.

To permanently revoke a member/device pair, run the following.

```sh
docker compose exec -T hub node cli.mjs revoke me laptop
```

Revocation blocks server access immediately. It keeps recorded usage and reserves that pair of IDs permanently. Hub cannot withdraw an allocation already cached offline. Give a replacement computer a new device ID, update the plan and issue a new invitation. The new device joins future windows.

## Rebalance the remaining quota

A device initially gets the member's cap multiplied by its device share. Routine sync leaves these ceilings in place. Use `rebalance` to divide **what remains** according to the same shares.

For example, a member has 50 percentage points. Their desktop has spent 40 and their laptop 0. Splitting the remaining 10 at 80/20 gives absolute ceilings of 48 and 2. After another 6 and 1 points of use, the devices have 2 and 1 left. Once the member has exceeded their total, no extra capacity is granted.

1. Pause usage on **all** of that member's devices. Keep BB running. Refresh provider data and sync each device. Avoid one-time overrides during this process. Every device needs a report from the last two minutes and a numeric estimate for every model with usage.
2. Run `status`. Copy the exact `pool`, `window`, `end` (Unix milliseconds) and `member` values. Keep any budget suffix, such as `7d · T1000`. Replace the example values below.
3. Run `rebalance` and allow at least two sync cycles per device. Check for `waiting: null` and a new version in `status`. Refresh every device once more before resuming.

```sh
docker compose exec -T hub node cli.mjs status
docker compose exec -T hub node cli.mjs rebalance codex "7d" 1924992000000 me
docker compose exec -T hub node cli.mjs status
```

Hub first lowers the ceilings temporarily. It increases them only after every device has applied the lower ceiling and acknowledged that version with its counters. If one device is unreachable, the others cannot spend its reserve. Cancel a pending rebalance to restore the previous absolute ceilings while retaining all recorded usage.

```sh
docker compose exec -T hub node cli.mjs cancel codex "7d" 1924992000000 me
```

## Diagnose a missing report

Hub 0.9.1 adds optional weighted reports and empty-upload reasons in separate SQLite tables. Existing connections keep the original payload until the user enables **Share weighted estimates and upload status**. The Settings screen on each device also shows its local reason without transmission. The browser page can copy an invitation from the URL fragment locally. It never exchanges a device key.

Hub 0.9 keeps the latest packet counts per device in SQLite. Update in the same Compose project with the same data volume and settings. No new invitations are required. Allow public GET requests to `/health` and authenticated POST requests to `/v1/sync`.

```sh
docker compose up -d --build hub
docker compose exec -T hub node cli.mjs status
```

In the operator-only `sync` list, `submitted: 0` means a heartbeat without usage. Check Share and the provider reset on the sending device. `excluded` counts records outside the device's allocation, `expired` counts closed periods and `outdated` counts conflicting or older counters. `accepted` includes safe retries. The public health endpoint checks that the Hub can read its plans. Only authenticated sync confirms key validity and uploads.

Run `docker compose exec -T hub node cli.mjs diagnostics 2` for the last two hours. The Hub keeps seven days of five-minute counts for successful sync packets. `missing_points` counts reports whose client could not calculate a percentage. `discarded_points` counts supplied estimates the Hub could not reconcile with the counters. The `windows` list shows the latest cumulative tokens, percentage estimate and provider reading by device and period. Packet counts include retries. These diagnostics are available through the server CLI and contain no request bodies or credentials.

Devices receive the member names, planned caps and latest contact time for each of their common pools. No other device names or packet diagnostics are included in the ordinary member roster. Pending invitations and editing rights remain restricted. Existing clients can ignore these response fields.

## Storage, privacy and limits

The `hub-data` volume holds SQLite data, including aliases, hashed credentials, plans, windows and model counters. Data survives restarts. Usage history has no automatic expiry. The Hub prunes diagnostic counts older than seven days on sync. To back up, stop writes and copy the full data directory, including the WAL. Removing the volume destroys the ledger and requires pairing again.

A usage record contains only `pool`, `window`, `end`, `model`, `seq`, `tokens` and `used`. Keep model and window labels free of sensitive information. Hub rejects extra record fields and derives member and device identity from the device credential. Peers see member totals and model counts for open windows. Hub cannot browse threads, send requests to BB or distribute provider keys.

Peers trust each other's local accounting. A user can disable the plugin, override a pause or work outside BB. Hub can show only counters it has received. An unknown percentage is `null`. A Hub older than 0.7 turns an unknown reading without tokens into 0, so update it before relying on a member’s zero. Replaying the same cumulative counters does not increase the total. Older sequence numbers cannot roll back newer readings.

## Test

```sh
npm test
docker compose config --quiet
HUB_DOMAIN=quota.example.org docker compose -f compose.yaml -f compose.https.yaml config --quiet
```

Tests require OpenSSL with `-addext` and an available loopback port. A temporary certificate exercises HTTPS verification without public DNS. The suite covers pairing, revocation, retries, reset timing, separate subscriptions, two-phase rebalancing and database restart.

## Subscription discovery in 0.10.0

With HUB_ADMIN configured, the administrator's updated plugin publishes its selected provider and pool IDs every sync. A subscription email is optional and explicitly enabled per account. The list replaces the previous publication. Other devices receive only published subscriptions in their plan after the first publication. Existing plans remain compatible before migration. Withdrawals hide even existing allocations from other members while retaining counters. Local device labels remain private.

Connected members can issue a separate, one-use 15-minute subscription link for another member of an existing plan via authenticated /v1/offer and /v1/accept. A link creates a separate 50/50 pair and confers no management rights. A publisher's Codex meter can anchor nearby resets less than ten seconds apart. Matching retries replace cumulative counters without adding old windows.
