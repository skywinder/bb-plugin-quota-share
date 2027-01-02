# Budgets, percentages and calibration

Quota Share keeps raw token counts separate from the percentage charged by a provider. Open **Usage → Details** to see the available measurements. Use the ⓘ buttons for calculation notes.

> The interface sets only a quota in percent and uses automatic estimates. Budgets, weights, calibration and thresholds described below apply to installations that saved them in an earlier version. **Settings → Use simple quota** clears them.

## Which percentage am I seeing?

The colored bar ends at the provider’s total. The legend, bar segments and dashboard use the same plan estimates. If their sum exceeds the total, the plugin multiplies each current estimate by the total divided by the sum. For example, 40% and 10% against a 40% meter become ≈32% and ≈8%. The same factor applies to the member’s apps, linked agent and session breakdown. For smaller sums, the dashboard labels the difference **Others** when it can reconcile the reports and **Unassigned** when it cannot. Historical percentages stay outside this calculation. Raw token counts cannot establish plan usage.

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

**Local model estimates** use a calibrated Codex device’s own usage to price its apps and models. Both participants use the Hub’s estimate for a peer. This avoids a second calculation based on a different computer’s model and cache mix. A clock beside a percentage marks an earlier estimate from the current period. Hover to see when it was saved.

**Me (local)** is a provisional estimate for a shared subscription with one device covering your seat. It appears while the Hub is waiting and no peer has a current usage report. **Others** holds the difference between the plan reading and this estimate when there is no reported peer activity. If a peer reports activity without a current price, **Unassigned** shows the gap between the plan total and current estimates. It cannot identify which member used that amount. **Waiting** means a member has yet to report. Both panels keep a reported seat visible with a dash (**—**) and its cap when no usable percentage is available. Each peer’s usable independent estimate is saved locally with its Hub receipt time. Both panels can show it during a gap, outside the current bar. Hover over a dash or saved value for the reason. A reset, roster change, incompatible scale or lower plan reading invalidates the corresponding history. New activity rules out a previous personal zero. A current local estimate takes precedence over an older, dated breakdown. The next compatible Hub split replaces both figures. The local estimate cannot trigger or release a pause. It stays local by default.

For Codex with Mac tracking enabled, the plugin groups verified local work by the whole percentage shown on each step in the same plan and reset window. BB and the native Codex log may differ by less than ten seconds on the reset time. Each step must fall inside both windows, with the same account, plan and duration. A step at 12% can contribute only to the interval from 12% to 13%, up to the latest plan reading. Costs use the configured model weights. Each interval contributes at most one point, so busy intervals cannot absorb increases during gaps. With at least five completed intervals that have readings on both sides, the local rate is the median weighted cost of those intervals, bounded below by the default plan rate. Otherwise it uses the plan rate. Without per-step readings the plugin can show an unclipped plan estimate below the total.

If a price, reading or BB event is missing and the aligned Mac scan has no complete estimate, the local estimate uses only verified steps in that period. Each band’s points are divided between those steps in proportion to their model costs. Incomplete bands do not set the median rate. If a missing step has no known band, the estimate uses the plan rate. A row without verified work in a completed band shows a dash. Matching a Codex cost to a BB row requires a verified session ID, matching token counts and the same model. Unmatched portions may leave the visible rows below your total. This estimate excludes remote agents. With **Share calibrated percentage** enabled, a publisher sends verified subtotals by model during gaps. Each percentage uses the same completed intervals as its token count. These subtotals never change allowance, calibration or automatic pauses. When only an older split is available, the bar labels any new provider usage **Unassigned** and keeps the previous shares dated.

Rounding, delayed readings, simultaneous work and missing events can shift the estimate in either direction. Work after the last reading waits for the next poll. The command-line JSON field is `localEstimate`, separate from `personalUsed`.

A fresh report with zero activity can confirm 0% at reset. A missing report cannot. Stale readings and uncertain window boundaries suppress estimates. Check the timestamps and percentages in **Last reports**, verify the plan and model weights, then refresh. Local activity can arrive before the next provider poll. A missing estimate cannot trigger a new percentage-based pause. A threshold already reached by measured models still applies if an unmeasured model appears.

### Hub estimates for gaps

With fresh Codex reports for the same period and matching meters (within one point), the Hub can estimate a missing percentage from the publisher’s current per-model points divided by tokens. It multiplies each rate by the guest’s recorded tokens for that model. The Hub prices only models with a matching rate. An unknown model or a named model without a rate leaves that part unassigned. A pending child does not suppress verified costs for other models. Different cache and output mixes can change the actual cost. The estimate is for display only and never grants allowance, trains rates or pauses BB. The Hub skips projections for missing model names. Clients also ignore projections that older Hubs flag as assuming Astra. Records without a model keep their original label. Recorded model labels, counters, calibration and automatic pauses remain unchanged.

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

Saved measurements keep working until you reset the rules or change the weights or units. New manual measurements are no longer supported. A measurement left in progress shows **Cancel it** in Settings.

### Automatic estimates

A subscription without a budget uses automatic estimates. The [estimator](../estimate.ts) divides weighted use by an estimated number of units per percentage point. For example, it assumes 400 weighted units for an entire Codex Pro week until it has usable local observations. This is a plugin assumption. [Pro tiers](https://help.openai.com/en/articles/9793128-about-chatgpt-pro-tiers) have different weekly allowances. The [Standard credit rates](https://help.openai.com/en/articles/12642688-chatgpt-rate-card-for-plus-pro-and-business) give relative costs. They do not specify how many credits equal a full Pro week. The weekly denominator uses the same scale as the weights, so changing the scale of both leaves every percentage unchanged. Speed settings, other clients and concurrent work can change actual consumption. The estimate cannot exceed reported subscription use.

BB forks sometimes inherit their parent’s cumulative counter. The Mac scan checks the explicit parent in the same profile, the last snapshot before the fork, all counter categories and the exact first BB event. A proven inherited prefix contributes no new usage. The raw ledger stays intact. When a Codex step omits the plan tier, an exact reset and matching BB event on the verified profile can recover its cost for display. These steps cannot establish a profile or calibrate a rate.

A cumulative counter gap disables complete reporting. Fresh, verified last steps in completed intervals can still contribute to a partial display estimate. Carried-over entries from missing files and open intervals are excluded. Affected intervals cannot calibrate Hermes.

For delegated Codex turns, BB can report the parent session without a model name. A model must come from an explicit spawn with a matching call and provider session, a matching child session and turn snapshot, a provider fallback for that turn, or a verified native match. The parent’s model and delegation text do not identify the child. When all model evidence is absent, the entry stays **unknown**. Startup recovery only relabels exact retained steps on unshared installations with no upload history. It skips ambiguous steps, gaps and previously queued child rows.

A full automatic estimate needs a rate for each included model. On a shared BB-only Codex seat covering one device, **Me** can show a subtotal for priced steps on a recognized plan. It must be positive and below the current meter. When weighted reports are on, a guest can send these per-model subtotals to a published Codex pool for display. Hub 0.11.19 prefers the guest’s own weighted costs over estimates based on the publisher’s cache mix. The complete price stays unavailable. This subtotal cannot train a rate, reserve allowance or trigger a pause. When even the available subtotal exceeds the meter, neither the plan total nor the member cap supplies a defensible personal percentage.

With Mac tracking on, the plugin waits for an unambiguous match to a verified child session before uploading those tokens. The report marks the total as partial while tokens are pending. In BB-only mode the plugin queues steps without model evidence as **unknown**. Those entries keep that classification after a switch to Mac tracking, since the Hub cannot move previously shared counters between models. Late events for the 32 most recently completed child turns can still update their own counters.

With extended reports enabled for a shared automatic window each client sends its unclipped plan estimate when available or the opted-in calibrated percentage, a weight scale identifier, the provider reading and the reading time alongside its counters. The Hub checks that each member has a fresh, compatible report from a single full device for the same period. A complete zero-token report counts as zero. Empty heartbeats do not. For fresh readings within one percentage point of each other it uses the smaller value and marks a mismatch as partial. If fresh meters disagree by more than one point, the joint split stays unknown. A single valid positive price can still appear on the reporting device. A missing price on another device does not prevent a comparable direct estimate from appearing. The display fits high estimates to the provider total using the common factor above. When peers have no current report, the local estimate described above may be available. **Last reports** keeps dated totals separate. An incomplete split cannot release an existing hold or increase an active grant. The Hub preserves each independent percentage. For a 9% reading, estimates of 3.68 and 1.28 leave 4.04 in **Others**. If the sum exceeds the meter, the Hub withholds the confirmed split and remainder. An explicit choice to pause on rough estimates also covers a partial split with a current numeric estimate, such as a one-point meter difference. Missing shares, saved readings and locally calibrated estimates cannot start a pause.

With **Share calibrated percentage**, the Hub receives the aggregate estimate from verified Codex bands. A clean scan can produce a complete report. A partial scan keeps its partial status. Gaps, failed scans, missing weights or missing readings can prevent an estimate. Excluded native steps receive no credit. An unmatched BB event must match an excluded native step by session, timestamp and counters before the verified subset can be used. This exception requires opt-in.

Both calibrated and plan-based estimates use percentage points of the same subscription. They can differ in accuracy. The Hub accepts mixed methods on a compatible plan and weight scale. While any report is partial, the Hub defers rebalancing and changes to active grants that require confirmed spending. With older clients sending 30 and 20 against a 15% meter, the updated Hub reports an unknown split instead of forcing a 9/6 allocation. The client may display these proportions without changing Hub grants or pauses. Work entirely within the current open interval has no measured percentage yet. When a scan lags, the last report expires normally rather than being replaced by an empty reading.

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

When the Mac has only a partial reading, **Hermes** can show a separate estimate in both panels. It uses the ratio of verified local percentage points to weighted cost over the same completed intervals. The calculation excludes the open interval and intervals marked incomplete. It requires a fresh check-in, a matching local subtotal at the same poll, and known weights for all reported Hermes activity. A delegated BB step pending attribution does not prevent a separate period read. While waiting for the next Hub response, both views can keep the previous preview with its original timestamp for up to two minutes if the period, total and local subtotal still match. With no usable sample the panels keep the last dated percentage if available. A recent check-in alone never implies 0%.

The label **assumed plan rate** means the result uses the plan assumption alone. When the separate estimates exceed plan usage, the panels warn that the estimates conflict. This preview stays separate from the Mac subtotal. The combined reading still awaits full calibration. The preview cannot change a Hub report, pause, grant or quota. Both panels show the preview outside the shared bar. The same normalization still applies to the member percentages on every client.

The member's combined percentage includes Hermes once. The Hub sends Hermes reports only to the administrator. If a device loses that role, it stops receiving reports. Previously downloaded readings can still appear in the local breakdown on that device. BB session percentages and local token counts exclude remote work. The small bars show relative shares of your usage, while the numbers and the main bar use the entire plan. The last dated reading keeps its own breakdown until the linked agent changes. A one-member pool uses the calibrated breakdown only when the acknowledged counters agree. During a BB turn the last aligned app breakdown is for display only. If the Hub cannot confirm a new solo estimate, the dashboard keeps the dated snapshot. CLI and thread shares wait for a current estimate.

Hermes checks in about every 30 seconds. Even an online agent can have requests waiting to upload. An empty period therefore leaves its share unknown. A check-in alone cannot confirm an earlier reading. If the agent has never checked in or was last seen more than two minutes ago, the next report after BB learns this status marks known subtotals as partial.

When the provider shows usage and the linked agent has no counters for that period, BB marks the local estimate as partial. With no local activity either, BB sends an unknown member total. This prevents the Hub from using an incomplete report to reduce a solo owner's current quota when adding a person. If the provider confirms zero, a complete idle Mac scan and a recent check-in within the period can still establish a zero for the member. The agent's individual share remains unknown.

An earlier Hub receipt can still be recent when the provider reading changes. Before adding someone to a linked plan, BB checks the accepted counters for each affected budget and the matching reading for each automatic period. After a reset time shifts or a budget changes, BB may wait for an older receipt to expire. Hub 0.11.13 can still use it for two minutes, even if the period has disappeared from the latest response. Hub 0.11.14 also limits reductions to periods accepted in the administrator's most recent counter upload.

BB records a pending upload before sending counters. It saves the receipt and clears that marker in the same transaction. When the queue is empty, BB also saves the sync time and counter sequence with the receipt. On startup, BB checks both values before preparing any new counters. This detects uploads by an older client during a rollback, even if a missing reply left the last sync time unchanged.

If the receipt history is incomplete, an older counter may still be usable on the Hub even after a restart or a settings change. On a plan linked to Hermes, **Add person** then waits until more than two minutes have elapsed on the Hub clock since the first successful sync. It still checks the current periods before sending the request. Usage reporting and local limits continue throughout.

When reading an older offline snapshot, **Last reports** shows **—** for a solo owner's unconfirmed zero and keeps the report time. Choosing **Separate** clears the agent breakdown. The last member report keeps its status until a new report replaces it. Stored usage and local limits stay intact.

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

## Shared weekly meter changes

When individual prices are missing, compatible Codex clients and the Hub can show a provisional split. With weighted reporting enabled, the client supplies cumulative relative model weights up to its poll. Desktop collection also requires calibrated sharing. For a linked, recently reporting agent, the admin includes an aggregate weight from the same interval. Peers see the combined seat percentage. Only the admin gets the agent percentage separately.

The first matched pair of readings divides the current meter in proportion to known activity. The estimate assumes the recorded work represents the whole period. Unknown models are excluded, so missing coverage can overstate other shares. For older clients the Hub uses the publisher's average for exactly matching models. Cache mix can differ. No fixed weekly allowance enters this calculation.

Each later increase is divided using only changes in weighted activity since the previous meter increase. For example, if the plan moves from 20% to 22% and two people account for 25% and 75% of the recorded increase, their estimates rise by 0.5 and 1.5 percentage points. Equal readings never spend the increase twice. A change in unknown activity, a counter rollback, a long interruption or an increase without work leaves the interval unassigned. A new period or incompatible source mix needs a new baseline.

The Hub retains one aggregate checkpoint per active window and clears expired checkpoints on sync. Simultaneous work, provider rounding and delayed reports prevent exact individual attribution. Estimates stay outside quota enforcement and are separate from the local plan-rate fallback.
