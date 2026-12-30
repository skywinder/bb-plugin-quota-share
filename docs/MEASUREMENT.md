# Budgets, percentages and calibration

Quota Share keeps raw token counts separate from the percentage charged by a provider. Open **Usage → Details** to see the available measurements. Use the ⓘ buttons for calculation notes.

> The interface sets only a quota in percent and uses automatic estimates. Budgets, weights, calibration and thresholds described below apply to installations that saved them in an earlier version. **Settings → Use simple quota** clears them.

## Which percentage am I seeing?

The compact **Plan by activity** fallback multiplies the provider's usage by each participant's share of recorded activity. For a 12% meter and a 5-to-1 activity ratio, the footer shows ≈10% and ≈2%. If a local session or a peer's activity report is newer than the provider reading, the breakdown waits for the next poll. This calculation only affects the display. The dashboard keeps the recorded activity ratio separate from the plan estimates, and the Hub continues to wait for compatible measurements.

Suppose a provider reports **60% used**. Your personal allocation is **50%** of the full limit, and the plugin estimates you consumed **24 percentage points**.

| Question | Calculation | Result |
| --- | --- | ---: |
| How much of the full subscription did I use? | Your attributed usage | ≈24% |
| What fraction of the usage so far is mine? | 24 ÷ 60 | ≈40% |
| How much of my allocation is gone? | 24 ÷ 50 | ≈48% |
| How much of the subscription is left for me? | 50 − 24 | ≈26 points |
| How much is unassigned before a friend connects? | 60 − 24 | ≈36 points |

If a friend later reports ≈10 points for the same window, **Others** falls to ≈26 points. This remainder can include work on other devices, missing events and imperfect estimates. Treat it as unattributed usage. A member's share of the group's **tokens** has a different denominator, the sum of tokens reported to Hub for that window.

### Sessions and models

In **Details**, **Plan (My usage)** shows the estimated share of the full subscription for the current period, then the share of your own usage in parentheses. For example, a row that used 6 points of the plan out of your 24 points shows **≈6% (25%)**, regardless of your assigned cap. **Budget (My usage)** uses your configured local budget as the first denominator. If an unknown rate prevents a personal total, a known budget share still appears, for example **6% (—)**. Linked agents or other devices may account for the rest. **Est. usage** uses relative model costs on this device when there is no personal reading. Rows without a rate show a dash. **My activity** shows a share of recorded activity when no usage estimate is available and in History. Expanding the list or filtering history keeps the same period total.

The expanded bar shows the composition of that row’s tokens. Cache reads and writes are separate from uncached input. Reasoning is separated from the remaining output.

### While waiting for a peer

**Local model estimates** appears when a calibrated Codex device has a current report and a peer supplies model counts without a compatible split. The panel divides this device’s calibrated spend, excluding Hermes, among its models by weighted cost. It multiplies each peer’s count for a matching model by the resulting local plan percentage per token. This assumes a similar input, cache and output mix. A missing model rate leaves the peer’s share unknown. The panel keeps unassigned usage in **Others** and hides the remainder if estimates exceed the plan reading. Old counts carry a timestamp. A fresh compatible Hub breakdown takes priority. These display estimates never enter uploads, grants or pause decisions.

**Me (local)** is a provisional estimate for a shared subscription with one device covering your seat. It appears while the Hub is waiting and no peer has a current usage report. **Others** holds the difference between the plan reading and this estimate when there is no reported peer activity. Delayed peer activity without a price leaves the remainder unknown. **Waiting** means a member has yet to report. In the dashboard, **Pending** means a report arrived without a percentage. The compact panel omits that placeholder. Where possible it shows an earlier estimate with its original time. New activity rules out a previous personal zero. A current local estimate takes precedence over an older, dated breakdown. The next compatible Hub split replaces both figures. The local estimate cannot trigger or release a pause. It stays local by default.

For Codex with Mac tracking enabled, the plugin groups verified local work by the whole percentage shown on each step in the same plan and reset window. BB and the native Codex log may differ by less than ten seconds on the reset time. Each step must fall inside both windows, with the same account, plan and duration. A step at 12% can contribute only to the interval from 12% to 13%, up to the latest plan reading. Costs use the configured model weights. Each interval contributes at most one point, so busy intervals cannot absorb increases during gaps. With at least five completed intervals that have readings on both sides, the local rate is the median weighted cost of those intervals, bounded below by the default plan rate. Otherwise it uses the plan rate. Without per-step readings the plugin can show an unclipped plan estimate below the total.

If a price, reading or BB event is missing and the aligned Mac scan has no complete estimate, **Partial local estimate** uses only verified steps in that period. Each band’s points are divided between those steps in proportion to their model costs. Incomplete bands do not set the median rate. If a missing step has no known band, the estimate uses the plan rate. A row without verified work in a completed band shows a dash. Matching a Codex cost to a BB row requires a verified session ID, matching token counts and the same model. Unmatched portions may leave the visible rows below your total. This estimate excludes remote agents. With **Share calibrated percentage** enabled, a publisher sends verified subtotals by model during gaps. Each percentage uses the same completed intervals as its token count. These subtotals never change allowance, calibration or automatic pauses. When only an older split is available, the bar shows any new provider usage in lime green and keeps the previous shares dated.

Rounding, delayed readings, simultaneous work and missing events can shift the estimate in either direction. Work after the last reading waits for the next poll. The command-line JSON field is `localEstimate`, separate from `personalUsed`.

A fresh report with zero activity can confirm 0% at reset. A missing report cannot. Stale readings and uncertain window boundaries suppress estimates. Check the timestamps and percentages in **Last reports**, verify the plan and model weights, then refresh. Local activity can arrive before the next provider poll. A missing estimate cannot trigger a new percentage-based pause. A threshold already reached by measured models still applies if an unmeasured model appears.

### Hub estimates for gaps

With fresh Codex reports for the same period and matching meters (within one point), the Hub can estimate a missing percentage from the publisher’s current per-model points divided by tokens. It multiplies each rate by the guest’s recorded tokens for that model. Every active model needs a rate. Different cache and output mixes can change the actual cost. The estimate is for display only and never grants allowance, trains rates or pauses BB. Codex entries without a model use the GPT-6.3 Astra rate when available. The panel labels this assumption. Other named models require their own rates. Recorded model labels, counters, calibration and automatic pauses remain unchanged.

## Choose a method

| Method | Best for | How the plugin gets a percentage |
| --- | --- | --- |
| Fixed token budget | Several computers or a known raw token target | Counted tokens divided by your budget |
| Fixed weighted budget | Models with very different costs | Weighted usage divided by your chosen capacity |
| Manual calibration | Exclusive BB use for a measurable interval | Observed provider change for a single model and window |
| Automatic estimates | Getting started without a budget | Model weights and either past observations or assumed plan capacity |

A fixed budget takes priority over calibration. An automatic estimate never overwrites a manual rate, even when manual measurements cover only part of the activity.

### Fixed token budget

With a total budget of 1,000,000 tokens, a 50% personal share gives you 500,000. Splitting it 80/20 assigns 400,000 to your main computer and 100,000 to your laptop.

The default budget represents 100% for each window. Budgets by period set independent targets, for example 100,000 tokens per five hours and 1,000,000 per week. Blank fields inherit the default. Settings survive a reset. When both periods apply, the same event counts toward both. Never add overlapping window totals together.

A token threshold works immediately, even if the provider uses a different measure such as requests, time or model cost. Without a reset date the plugin uses an approximate start and the known window duration. If BB supplies no periods, the fallback is a calendar month in UTC.

### Weighted budget

All devices in the same pool need matching weights, units and budgets.

[Model rates](../weights.ts) assign separate weights to uncached input, output, cache reads and cache writes. Reasoning is already included in output. The GPT rates use relative [OpenAI Standard credit rates](https://help.openai.com/en/articles/12642688-chatgpt-rate-card-for-plus-pro-and-business) recorded on December 25, 2026. Dividing those rates by 20 keeps Sol input at 2.5 units per million tokens. Other families use approximate coefficients. Custom model rates override general category multipliers. The units compare workload. They do not establish an official subscription capacity.

### Manual calibration

Saved measurements keep working. New ones can no longer be started from the interface. A measurement left in progress shows **Cancel it** in Settings.

The plugin rejects measurements with gaps, unassigned activity or conflicting records. It stores the sum of measured units and provider percentage changes per subscription, window label and model. Changes to token weights or units invalidate earlier measurements.

### Automatic estimates

A subscription without a budget uses automatic estimates. The [estimator](../estimate.ts) divides weighted use by an estimated number of units per percentage point. For example, it assumes 400 weighted units for an entire Codex Pro week until it has usable local observations. This is a plugin assumption. Speed settings, other clients and concurrent work can change actual consumption. The estimate cannot exceed reported subscription use.

For delegated Codex turns, BB can report the parent session without a model name. With Mac tracking on, the plugin waits for an unambiguous match to a verified child session before uploading those tokens. The report marks the total as partial while tokens are pending. In BB-only mode the plugin queues the tokens as **unknown**. Those entries keep that classification after a switch to Mac tracking, since the Hub cannot move previously shared counters between models. Late events for the 32 most recently completed child turns can still update their own counters.

With extended reports enabled for a shared automatic window each client sends its unclipped plan estimate or the opted-in calibrated percentage, a weight scale identifier, the provider reading and the reading time alongside its counters. The Hub checks that each member has a fresh, compatible report from a single full device for the same period. A complete zero-token report counts as zero. Empty heartbeats do not. For fresh readings within one percentage point of each other it uses the smaller value and marks a mismatch as partial. If fresh meters disagree by more than one point, the joint split stays unknown. A single valid positive price can still appear on the reporting device. A missing price on another device does not prevent a comparable direct estimate from appearing. If separate estimates exceed the reading, both panels show a warning. The bar shows recorded activity when comparable, or a neutral total otherwise. When peers have no current report, the local estimate described above may be available. **Last reports** keeps dated totals separate. An incomplete split cannot release an existing hold or increase an active grant. The Hub preserves each independent percentage. For a 9% reading, estimates of 3.68 and 1.28 leave 4.04 in **Others**. If the sum exceeds the meter, the split and remainder stay unknown. An explicit choice to pause on rough estimates also covers a partial split with a current numeric estimate, such as a one-point meter difference. Missing shares, saved readings and locally calibrated estimates cannot start a pause.

With **Share calibrated percentage**, the Hub receives the aggregate estimate from verified Codex bands. A clean scan can produce a complete report. A partial scan keeps its partial status. Gaps, failed scans, missing weights or missing readings can prevent an estimate. Excluded native steps receive no credit. An unmatched BB event must match an excluded native step by session, timestamp and counters before the verified subset can be used. This exception requires opt-in.

Both calibrated and plan-based estimates use percentage points of the same subscription. They can differ in accuracy. The Hub accepts mixed methods on a compatible plan and weight scale. While any report is partial, the Hub defers rebalancing and changes to active grants that require confirmed spending. With older clients sending 30 and 20 against a 15% meter, the updated Hub reports an unknown split instead of forcing a 9/6 allocation. Update the Hub first to avoid normalization. Work entirely within the current open interval has no measured percentage yet. When a scan lags, the last report expires normally rather than being replaced by an empty reading.

A positive token count alongside a provider reading of zero has no attributable percentage yet. Missing rates, unsupported windows, incomplete counters and stale readings can also make a percentage unavailable. Automatic reviews contribute tokens to the total outside BB. The estimator excludes `codex-auto-review` unless you supply a rate for that model.

In local mode, an unchanged meter keeps the opening observation. The plugin accepts single-model intervals of 15 seconds to 45 minutes with gaps of at most five minutes between polls, a rise of 0.5–10 percentage points and plausible changes in weight. It keeps up to 20 measurements from the last 28 days. With at least two existing rates, a new rate more than three times above or below their median is discarded.

Three or more consistent observations covering at least three percentage points with rates within a factor of two qualify for the median rate. One sample spanning at least 15 minutes and three points supports only a preliminary estimate. The default stop additionally requires complete data and observations covering every model in use. Conflicting evidence reduces confidence for at least 15 minutes. Outside usage can still influence local measurements.

**With Hub**, one device must hold 100% of its member's share for automatic estimates. The plugin can use existing local observations and model weights. Per-step readings stay local. The optional calibrated percentage uses these readings. They never change the shared scale or saved personal rates. Set a common budget for a member with multiple computers. See [counting Codex outside BB](GUIDE.md#count-codex-outside-bb) for combined totals.

## Warnings, stopping and forecasts

The default warning starts at 80% of the personal quota or device allowance. By default a pause needs consistent readings. A saved choice to pause on rough estimates still applies. Automatic estimates can hold or reject a future BB send but cannot interrupt an active turn. Fixed budgets and manual calibration support a separate active-turn setting and a grace margin in percentage points. A standalone `/compact` is allowed by default during a pause and leaves one-time approval intact.

The provider forecast extrapolates average consumption across the subscription. The [personal forecast](../personal.ts) uses local activity since tracking began within the window, including idle time. It needs three events, at least 15 minutes, fresh readings and a fixed budget, manual calibration or reliable observations. It stays hidden in a shared pool. Neither forecast can block a request.

## Hermes and the shared Codex quota

The Hub administrator can link one remote Hermes instance to a shared Codex account with calibrated reporting. Only link an agent whose Codex activity is absent from the Mac log. The plugin cannot verify that both installations use the same account. Select **Separate** to unlink it. **Disconnect** stops uploads while preserving past usage in its original periods. Use **Remove from quota** to stop including a disconnected agent in the calculation.

For each dated window the plugin requests only `openai-codex` counters from the period start through the provider poll. It applies the same model and cache weights as BB. Hermes points equal its weighted units multiplied by the local calibrated points per weighted unit. Unknown models leave the known subtotal visible as a partial estimate. The unpriced part remains unattributed. Standalone 7-day and 30-day totals are never added to the quota.

When the Mac has only a partial reading, **Hermes (partial)** can show a separate estimate in both panels. It uses the ratio of verified local percentage points to weighted cost over the same completed intervals. The calculation excludes the open interval and intervals marked incomplete. It requires a fresh check-in, a matching local subtotal at the same poll, and known weights for all reported Hermes activity. With no usable sample the panels keep the last dated percentage if available. A recent check-in alone never implies 0%.

This preview stays separate from the Mac subtotal. The combined reading still awaits full calibration. The preview cannot change a Hub report, pause, grant or quota. Estimates that together exceed the provider reading trigger a warning.

The member's combined percentage includes Hermes once. The Hub sends Hermes reports only to the administrator. If a device loses that role, it stops receiving reports. Previously downloaded readings can still appear in the local breakdown on that device. BB session percentages and local token counts exclude remote work. The small bars show relative shares of your usage, while the numbers and the main bar use the entire plan. The last dated reading keeps its own breakdown until the linked agent changes. A one-member pool uses the calibrated breakdown only when the acknowledged counters agree. During a BB turn the last aligned app breakdown is for display only. If the Hub cannot confirm a new solo estimate, the dashboard keeps the dated snapshot. CLI and thread shares wait for a current estimate.

Hermes checks in about every 30 seconds. Even an online agent can have requests waiting to upload. An empty period therefore leaves its share unknown. A check-in alone cannot confirm an earlier reading. If the agent has never checked in or was last seen more than two minutes ago, the next report after BB learns this status marks known subtotals as partial.

When the provider shows usage and the linked agent has no counters for that period, BB marks the local estimate as partial. With no local activity either, BB sends an unknown member total. This prevents the Hub from using an incomplete report to reduce a solo owner's current quota when adding a person. If the provider confirms zero, a complete idle Mac scan and a recent check-in within the period can still establish a zero for the member. The agent's individual share remains unknown.

An earlier Hub receipt can still be recent when the provider reading changes. Before adding someone to a linked plan, BB checks the accepted counters for each affected budget and the matching reading for each automatic period. After a reset time shifts or a budget changes, BB may wait for an older receipt to expire. Hub 0.11.13 can still use it for two minutes, even if the period has disappeared from the latest response. Hub 0.11.14 also limits reductions to periods accepted in the administrator's most recent counter upload.

BB records a pending upload before sending counters. It saves the receipt and clears that marker in the same transaction. When the queue is empty, BB also saves the sync time and counter sequence with the receipt. On startup, BB checks both values before preparing any new counters. This detects uploads by an older client during a rollback, even if a missing reply left the last sync time unchanged.

If the receipt history is incomplete, an older counter may still be usable on the Hub even after a restart or a settings change. On a plan linked to Hermes, **Add person** then waits until more than two minutes have elapsed on the Hub clock since the first successful sync. It still checks the current periods before sending the request. Usage reporting and local limits continue throughout.

When reading an older offline snapshot, **Last reports** shows **Pending** for a solo owner's unconfirmed zero and keeps the report time. Choosing **Separate** clears the agent breakdown. The last member report keeps its status until a new report replaces it. Stored usage and local limits stay intact.

BB can request the Hermes period even if the agent has not checked in recently. To show **0%** for Hermes, BB must receive actual usage records with a known rate for every included model and a combined weight of zero. The agent must also have checked in recently within the period before the request. BB checks the connection again when the Hub acknowledges the report. Only the received activity is covered. Later uploads can change the estimate.

Disconnecting preserves the activity the Hub received. A dated reading retains its verified zero when the same reading is refreshed. Older snapshots lack a confirmation flag, so BB shows their zero only if they include measured counters, the binding is still valid and the recorded check-in supports that sample. Calibrated points, including Hermes usage, never establish a minimum for enforcing a BB pause.

## Check Codex counts independently

On a Mac, run `python3 scripts/codex-audit.py` from the project root. This optional read-only check compares the current week's BB ledger and local Codex counters. It needs one matched profile, a matching BB session, plan and reset time, and a compatible `state_5.sqlite` index.

- `local_tokens_including_bb` already includes matched BB tokens and automatic reviews since installation or the start of the week, whichever is later.
- `bb_matched_tokens` is the verified overlap. Do not add it to that total.
- `local_other_tokens` appears when all BB steps match. It includes other work by that profile, including background processes.
- `before_install_tokens` covers the profile's earlier activity in the current week.
- `excluded_or_partial` lists gaps and incomplete records.

The audit runs only when requested. It sends nothing, changes no quotas and cannot determine the provider's exact personal charge. From the project root or the extracted plugin directory, run `python3 scripts/test_codex_audit.py` to check the audit against temporary test databases. This test leaves your BB and Codex data untouched.

The 0.11.13 plugin ZIP omitted this test. For that release, run it from the [matching source archive](https://github.com/skywinder/bb-plugin-quota-share/archive/refs/tags/v0.11.13.zip).
