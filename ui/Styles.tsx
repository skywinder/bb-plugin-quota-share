// Scope plugin styles even when BB hosts several surfaces on the same page.
export function Styles() {
  return (
    <style>{`
.aqs {
  --ink:var(--foreground, CanvasText);
  --soft:var(--muted-foreground, color-mix(in srgb, var(--ink) 66%, transparent));
  --panel:var(--card, Canvas);
  --line:var(--border, color-mix(in srgb, var(--ink) 14%, transparent));
  --tint:color-mix(in srgb,var(--ink) 5%,transparent);
  --brand:color-mix(in oklch, #0ba78e 67%, var(--ink));
  --alert:color-mix(in oklch, #db8c0c 62%, var(--ink));
  /* Fixed order, checked for color blindness and contrast in both themes. */
  --mine:color-mix(in oklch, #0a9a7c 94%, var(--ink));
  --p0:color-mix(in oklch, #6f6fe8 92%, var(--ink));
  --p1:color-mix(in oklch, #e8622a 95%, var(--ink));
  --p2:color-mix(in oklch, #2f86e6 95%, var(--ink));
  --p3:color-mix(in oklch, #d9508c 95%, var(--ink));
  --p4:color-mix(in oklch, #c48a00 96%, var(--ink));
  --p5:color-mix(in srgb,var(--ink) 62%,transparent);
  --rest:color-mix(in srgb,var(--ink) 52%,var(--panel));
  --stop:color-mix(in oklch, #ef4c53 76%, var(--ink));
  color:var(--ink); font:inherit; font-size:12px; line-height:1.38;
  font-variant-numeric:tabular-nums; overflow-wrap:anywhere;
  container-type:inline-size; min-width:0
}
.aqs * {box-sizing:border-box}
.aqs :is(h1,h2,p,form) {margin:0}
.aqs h1 {font-size:19px; font-weight:640; letter-spacing:-.04em}
.aqs h2 {font-weight:600; font-size:12px; letter-spacing:-.015em}
.aqs strong {font-weight:600}
.aqs small,.aqs .note {color:var(--soft); font-size:11px}
.aqs .pad {margin:auto; max-width:1040px; padding:20px}
.aqs .line,.aqs .row {display:flex; align-items:center; flex-wrap:wrap; gap:8px}
.aqs .line {justify-content:space-between}
.aqs .flow {display:grid; grid-template-columns:minmax(0,1fr); gap:8px}
.aqs .close {gap:6px}
.aqs .columns {display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr)); gap:10px}
.aqs .box {padding:8px 0 2px; border-top:1px solid var(--line)}
.aqs .num {font-size:24px; font-weight:600; line-height:1.2; letter-spacing:-.045em}
.aqs .good {color:var(--brand)}
.aqs .warn {color:var(--alert)}
.aqs .danger {color:var(--stop)}
.aqs .notice {color:var(--stop); padding:10px; border-radius:9px; background:color-mix(in srgb,var(--stop) 7%,transparent)}
.aqs .tag {padding:3px 8px; border-radius:9px; background:var(--tint); font-size:11px; font-weight:550}
.aqs button,.aqs input,.aqs select {
  font:inherit; font-size:12px; line-height:1.4; max-width:100%;
  padding:3px 7px; border-radius:5px; border:1px solid var(--line);
  background:var(--panel); color:var(--ink); text-align:inherit
}
.aqs button {cursor:pointer; font-weight:540}
.aqs button:hover:not(:disabled) {background:color-mix(in srgb,var(--ink) 8%,var(--panel))}
.aqs button:disabled {cursor:default; opacity:.6}
.aqs button.primary {background:var(--ink); color:var(--panel); border-color:var(--ink)}
.aqs button.primary:hover:not(:disabled) {background:color-mix(in srgb,var(--ink) 84%,var(--panel))}
.aqs button.compact {padding:3px 7px}
.aqs summary {cursor:pointer; color:var(--brand); font-weight:600}
.aqs .qs-setup {width:fit-content; border:1px solid var(--line); border-radius:8px; padding:5px 10px}
.aqs button.link {padding:0; border:none; color:var(--brand); background:transparent}
.aqs .switch {display:inline-flex; border-radius:9px; background:var(--tint); padding:3px; gap:2px; flex-wrap:wrap}
.aqs .switch button {color:var(--soft); padding:2px 7px; background:transparent; border-color:transparent}
.aqs .switch button[aria-pressed=true] {color:var(--ink); background:var(--panel); border-color:var(--line)}
.aqs :is(input,select) {display:block; width:100%; min-width:0; margin-top:4px; padding:4px 6px}
.aqs input[type=checkbox] {width:13px; height:13px; margin:0; accent-color:var(--brand)}
.aqs label {font-size:12px; min-width:0}
.aqs :is(button,input,select):focus-visible {outline:2px solid var(--brand); outline-offset:2px}
.aqs .divide {border-top:1px solid var(--line); padding-top:6px}
.aqs .clip {display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0; max-width:100%}
.aqs .sources {width:100%; border-collapse:collapse; font-size:11px}
.aqs .sources :is(th,td) {font-weight:inherit; padding:2px 0; text-align:left}
.aqs .sources :is(th,td):not(:first-child) {text-align:right; width:1%; padding-left:12px; white-space:nowrap}
.aqs .sources tfoot {border-top:1px solid var(--line); font-weight:600}
/* Keep the disclosure in its own column, including on narrow panels. */
.aqs .qs-breakdown {--indent:30px; --gap:12px}
.aqs .cell {display:grid; grid-template-columns:minmax(0,1fr) minmax(94px,14%) var(--share-width,minmax(72px,11%)); column-gap:var(--gap); align-items:center; padding:9px 8px 9px var(--indent)}
.aqs .qs-dual {--share-width:136px}
.aqs .qs-relative {display:inline-block; min-width:64px; color:var(--soft); font-weight:400}
.aqs .cell > :not(:first-child) {text-align:right; white-space:nowrap}
.aqs .cell > :first-child {min-width:0}
.aqs .cell.note {padding-block:4px 6px}
.aqs .qs-breakdown details {border-top:1px solid var(--line)}
.aqs .qs-breakdown summary {color:var(--ink); font-weight:450; border-radius:5px}
.aqs .qs-breakdown summary small {margin-top:2px; font-weight:400}
.aqs .qs-breakdown summary strong {color:var(--brand)}
.aqs :is(.qs-breakdown,.qs-detail) summary, .aqs summary.aq-guest {position:relative; list-style:none; padding-inline-start:var(--indent,24px)}
.aqs :is(.qs-breakdown summary,.qs-detail summary,summary.aq-guest)::-webkit-details-marker {display:none}
.aqs :is(.qs-breakdown summary,.qs-detail summary,summary.aq-guest)::before {content:""; position:absolute; left:10px; top:50%; width:6px; height:6px; border:solid var(--soft); border-width:1.5px 1.5px 0 0; transform:translateY(-50%) rotate(45deg)}
.aqs :is(.qs-breakdown,.qs-detail) details[open] > summary::before, .aqs details[open] > summary.aq-guest::before {transform:translate(1px,-70%) rotate(135deg)}
.aqs .qs-breakdown summary:hover {background:var(--tint)}
.aqs summary:focus-visible {outline:2px solid var(--brand); outline-offset:1px}
.aqs .qs-expanded {padding:3px 8px 14px var(--indent); display:grid; gap:8px}
.aqs .qs-expanded button {justify-self:start}
.aqs .qs-mix {display:grid; gap:7px}
.aqs .qs-mix-track {display:flex; overflow:hidden; height:8px; border-radius:5px}
.aqs .qs-mix-track i {flex:none}
.aqs .qs-mix-key {display:flex; flex-wrap:wrap; gap:4px 14px}
.aqs .qs-mix-key span {white-space:nowrap; display:inline-flex; align-items:center; gap:4px}
.aqs .qs-mix-key i.qs-dot {margin:0}
.aqs .qs-mix-key b {color:var(--ink); font-weight:550}
@container (max-width:530px) {
  .aqs .pad {padding:10px}
  .aqs .qs-breakdown {--indent:24px; --gap:8px}
  .aqs .cell {grid-template-columns:minmax(0,1fr) 82px var(--share-width,61px); padding-right:3px}
  .aqs .qs-breakdown summary::before {left:6px}
}
@container (max-width:410px) {
  .aqs .cell {grid-template-columns:minmax(0,1fr) auto; row-gap:2px}
  .aqs .cell > :first-child {grid-column:1/-1}
  .aqs .cell > :nth-child(2) {text-align:left}
  .aqs .cell.note > :first-child {display:none}
  .aqs .qs-breakdown summary::before {top:17px}
}
@container (max-width:300px) {
  .aqs .qs-dual .qs-relative {display:block}
}
.aqs .aq-info {display:inline-flex;vertical-align:middle;align-items:center;font-size:12px;flex:none}
.aqs button.aq-info-trigger {padding:0;width:20px;height:20px;display:inline-grid;place-items:center;background:none;color:var(--soft);border:0;border-radius:50%;vertical-align:middle}
.aqs button.aq-info-trigger:is(:hover,[aria-expanded=true]) {color:var(--brand);background:color-mix(in srgb,var(--brand) 10%,transparent)}
.aqs .aq-pop {
  position:fixed;inset:auto;z-index:1000;box-sizing:border-box;margin:0;
  width:min(300px,calc(100vw - 16px));max-width:none;max-height:calc(100vh - 16px);
  padding:10px 12px 12px;overflow:auto;overscroll-behavior:contain;
  border-radius:11px;border:1px solid var(--line);background:var(--panel);
  box-shadow:0 5px 28px #0002,0 2px 5px #0001;
  white-space:normal;overflow-wrap:anywhere;text-align:left;text-transform:none;
  color:var(--ink);font-size:12px;font-weight:400;letter-spacing:normal;line-height:1.5;
}
.aqs .aq-pop-head {display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:4px}
.aqs .aq-pop-head button.aq-icon {font-size:17px;margin-right:-4px}
.aqs .aq-pop-body {display:block;color:var(--soft)}
.aqs .aq-pop-body :is(strong,b) {color:var(--ink)}
.aqs .aq-info .aq-pop-body > small {display:block}
.aqs .aq-pop-body > * + * {margin-top:5px}
.aqs .aq-pop-body .line {gap:5px}
.aqs .aq-pop-body .row {white-space:normal}
.aqs .aq-grid {font-size:12px; min-width:0; line-height:1.25}
.aqs .aq-line {
  display:grid; grid-template-columns:minmax(54px,1.12fr) minmax(23px,.41fr) minmax(28px,1fr) 45px 47px;
  align-items:center; gap:5px; width:100%; min-height:22px; padding:1px 3px; margin:0;
  font-size:inherit; border-radius:5px; border:0; background:transparent; font-weight:450;
  line-height:1.25; white-space:nowrap; text-align:left
}
.aqs .aq-name {display:flex; gap:4px; align-items:center; font-weight:550; min-width:0}
.aqs .aq-name b {font-size:10px; font-weight:680}
.aqs .aq-sub {font-weight:450}
.aqs .aq-category {padding:4px 3px 2px; font-weight:580; font-size:inherit}
.aqs .aq-track {position:relative; height:4px; border-radius:3px; overflow:visible; background:color-mix(in srgb,var(--ink) 12%,transparent)}
.aqs .aq-mark {position:absolute; pointer-events:none; top:-3px; bottom:-3px; width:2px; border-radius:2px; transform:translateX(-50%); background:var(--ink); box-shadow:0 0 0 1px var(--panel)}
.aqs .aq-missing {background:repeating-linear-gradient(120deg,var(--line) 0 2px,transparent 2px 4px)}
.aqs .aq-period,.aqs .aq-time,.aqs .aq-reset {font-size:11px; color:var(--soft)}
.aqs :is(.aq-time,.aq-value,.aq-tokens,.aq-personal) {text-align:right}
.aqs .aq-old {color:var(--soft)}
.aqs .aq-old .aq-track {color:var(--soft)}
.aqs .aq-reset,.aqs .aq-brief,.aqs .aq-head {display:flex; gap:6px;align-items:center;justify-content:space-between; min-width:0;}
.aqs .aq-reset {padding:2px 3px 0; margin-top:2px; font-weight:400}
.aqs .aq-mini {container-type:inline-size; --ink:var(--sidebar-foreground, var(--foreground, CanvasText)); --soft:var(--subtle-foreground,var(--muted-foreground,GrayText)); --line:var(--sidebar-border,var(--border,#8883)); color:var(--ink); font-size:var(--text-2xs,11px); line-height:1.25; padding:5px 10px; display:flex; flex-direction:column; min-width:0}
.aqs .aq-mini .aq-grid {font-size:inherit}
.aqs .aq-head {gap:2px; margin-bottom:3px; padding-left:3px}
.aqs .aq-head strong {font-size:inherit; margin-right:3px; font-weight:560}
.aqs .aq-head .danger {font-size:10px}
.aqs .aq-spacer {flex:1}
.aqs button.aq-icon {width:20px;height:20px; border:none; background:transparent; color:var(--soft); display:inline-grid;place-items:center; padding:0;flex-shrink:0}
.aqs button.aq-brief {width:100%; padding:2px 3px; margin-top:2px}
.aqs .aq-line.aq-shared {grid-template-columns:minmax(0,max-content) minmax(22px,1fr) auto auto; gap:4px 7px; padding-block:2px}
.aqs .aq-shared > .aq-track {grid-column:1/-1; grid-row:2; width:100%; height:4px}
.aqs .aq-shared > .aq-value {font-weight:650; grid-column:4; grid-row:1}
.aqs .aq-shared > .aq-time {grid-column:3; grid-row:1}
.aqs .aq-stamp {grid-column:1/-1; color:var(--soft); font-size:11px; white-space:normal; text-align:left}
.aqs .aq-sync {gap:8px; margin-top:2px}
.aqs .aq-people {grid-column:1/-1; display:grid; gap:2px; color:var(--ink)}
.aqs .aq-people > span {display:flex; align-items:center; gap:5px; min-width:0}
.aqs .aq-people .qs-dot {margin:0; flex:none; width:6px; height:6px}
.aqs .aq-people strong {margin-left:auto; white-space:nowrap}
.aqs .aq-people strong span {color:var(--soft); font-weight:400}
.aqs .aq-apps,.aqs .aq-people > .aq-apps {display:grid; gap:4px; color:var(--soft); font-size:11px; padding-block:2px}
.aqs .aq-people > .aq-apps {padding-left:12px; margin-bottom:2px}
.aqs .aq-app-track {display:flex; height:5px; border-radius:3px; overflow:hidden; background:var(--line)}
.aqs .aq-app-track i {flex:none}
.aqs .aq-app-track i+i {box-shadow:inset 1px 0 var(--panel)}
.aqs .aq-source-0 {background:var(--mine)}
.aqs .aq-source-1 {background:#65cbb4}
.aqs .aq-source-2 {background:#24797e}
.aqs .aq-legend {display:flex; gap:3px 6px; justify-content:space-between; flex-wrap:wrap}
.aqs .aq-legend > span {display:flex; gap:3px; align-items:center; white-space:nowrap}
.aqs .aq-legend i.qs-dot {margin:0 3px 1px 0; width:5px; height:5px}
.aqs .aq-legend b {font-weight:500; color:var(--ink)}
@container (max-width:249px) {
 .aqs .aq-legend > span {flex-direction:column; align-items:flex-start; gap:1px}
 .aqs .aq-legend b {padding-left:8px}
}
.aqs .aq-mini .aq-legend {font-size:10px; letter-spacing:-.01em}
.aqs .aq-guests {border-top:1px solid var(--line); padding-top:4px; margin-top:4px}
.aqs .aq-guests small {padding-left:3px}
.aqs .aq-guests button {border:0; background:none; font-size:inherit}
.aqs summary.aq-guest {color:var(--ink); font-weight:400; font-size:12px}
.aqs .aq-invite input {flex:1; width:auto; margin:0}
.aqs .aq-invite button {white-space:nowrap}
.aqs .aq-share {margin-left:8px; font-weight:550}
.aqs select.aq-binding {width:auto; margin:0; padding:2px 5px}
.aqs .aq-people.aq-folded {display:flex; flex-wrap:wrap; justify-content:space-between; gap:2px 8px}
.aqs .aq-brief strong {font-size:11.5px; white-space:nowrap}
.aqs.aq-main .pad {container-type:inline-size; max-width:768px; padding:10px 12px;gap:8px}
.aqs :is(.aq-line,.aq-icon,.aq-brief):focus-visible {outline-offset:-1px}
@container (max-width:525px) {
 .aqs.aq-main .pad {padding:9px;gap:8px}
}
@container (max-width:284px) {
 .aqs .aq-mini {padding:5px 4px; font-size:11px}
 .aqs .aq-line {grid-template-columns:minmax(56px,1.2fr) 22px minmax(16px,.7fr) 42px 43px; gap:3px; padding-inline:2px}
 .aqs .aq-head .danger {font-size:10px}
 .aqs .aq-mini .aq-time {font-size:10px}
}
@container (max-width:246px) {
 .aqs .aq-reset .aq-repeat {display:none}
 .aqs .aq-reset .clip {white-space:normal}
 .aqs .aq-head .danger {display:none}
}
@container (max-width:226px) {
 .aqs .aq-line {grid-template-columns:minmax(0,1.5fr) 21px minmax(12px,1fr) 42px}
 .aqs .aq-line .aq-time {display:none}
 .aqs .aq-head {flex-wrap:wrap}
}
.aqs .aq-fill {display:flex; height:100%; overflow:hidden; border-radius:inherit}
.aqs .aq-fill i.aq-me + i.aq-me {box-shadow:inset 1px 0 color-mix(in srgb,var(--panel) 50%,transparent)}
.aqs .aq-fill i {display:block; height:100%; flex:none; min-width:0}
.aqs i.aq-me {background:var(--mine)}
.aqs i.aq-p0 {background:var(--p0)}
.aqs i.aq-p1 {background:var(--p1)}
.aqs i.aq-p2 {background:var(--p2)}
.aqs i.aq-p3 {background:var(--p3)}
.aqs i.aq-p4 {background:var(--p4)}
.aqs i.aq-p5 {background:var(--p5)}
.aqs i.aq-rest {background:var(--rest)}
.aqs i.aq-unknown {background:color-mix(in oklch, #82aa12 91%, var(--ink))}
.aqs .qs-rows {display:grid; border-block:1px solid var(--line)}
.aqs .qs-sub {display:grid; grid-template-columns:minmax(0,1fr); gap:5px; padding:8px 1px}
.aqs :is(.qs-sub+.qs-sub,.qs-set) {border-top:1px solid var(--line)}
.aqs .qs-sub > .aq-track {display:block; height:5px; border-radius:3px}
.aqs .qs-sub > .line {flex-wrap:nowrap; align-items:baseline}
.aqs .qs-sub > .line > .row {flex:none; align-items:baseline}
.aqs .qs-who {display:flex; align-items:baseline; gap:3px 8px; flex-wrap:wrap; min-width:0}
.aqs .qs-who strong {font-size:12px}
.aqs .qs-who b {font-size:11px}
.aqs .qs-who select {width:auto; margin:0; padding:1px 3px; color:var(--soft); background:var(--tint); border-color:transparent; border-radius:5px}
.aqs .qs-total {font-size:14px; min-width:36px; text-align:right}
.aqs .qs-stats {display:flex; flex-wrap:wrap; align-items:center; gap:2px 12px; font-size:12px; color:var(--soft)}
.aqs .qs-rest {display:inline-flex; gap:6px; align-items:center}
.aqs .qs-stats strong {color:var(--ink); font-size:12px}
.aqs .qs-stats > span:has(.qs-dot) {max-width:100%; text-wrap:balance}
.aqs .qs-dot {display:inline-block; width:6px; height:6px; border-radius:50%; margin-right:3px}
.aqs .qs-sub > .line > button {flex:none; white-space:nowrap}
.aqs .qs-detail {padding-top:8px}
.aqs .qs-detail details:not(.qs-breakdown details) > :not(summary), .aqs summary.aq-guest + .flow {margin-inline-start:24px; margin-top:6px}
.aqs .qs-detail .box {padding:0; border:0; border-radius:0; background:none}
.aqs .qs-set {display:grid; grid-template-columns:minmax(120px,1fr) auto auto; align-items:center; gap:5px 12px; padding:6px 0}
.aqs .qs-set-name {font-size:12px}
.aqs :is(.qs-quotas,.qs-toggles) {gap:4px 10px}
.aqs .qs-set-notes {grid-column:1/-1}
.aqs .qs-set-notes:not(:has(> *)) {display:none}
.aqs .qs-set-notes {display:flex; align-items:center; flex-wrap:wrap; gap:4px 16px}
.aqs .qs-set-notes > :not(label) {flex-basis:100%}
.aqs .qs-set-notes > :empty {display:none}
.aqs .qs-set-notes label {font-size:11px; color:var(--soft)}
.aqs .qs-set-notes label.row {gap:5px}
.aqs .qs-percent {display:inline-flex; align-items:center; gap:4px; color:var(--soft)}
.aqs input.qs-name {width:180px; margin:0; padding:4px 6px}
.aqs input.qs-pool {width:150px; margin:0; padding:4px 6px}
.aqs .qs-percent input {width:53px; margin:0; padding:2px 5px; text-align:right}
@container (max-width:435px) {
 .aqs .qs-sub > .line:has(.qs-stats) {align-items:flex-start}
 .aqs .qs-stats {display:grid; gap:4px}
 .aqs .qs-set .qs-toggles {gap:6px 12px}
}
@container (max-width:635px) {
 .aqs .qs-set {grid-template-columns:minmax(0,1fr)}
 .aqs .qs-set:not(:has(.qs-quotas > :nth-child(2))) {grid-template-columns:minmax(0,1fr) auto}
 .aqs .qs-toggles {grid-column:1/-1}
}
@container (max-width:300px) {
 .aqs .qs-set:not(:has(.qs-quotas > :nth-child(2))) {grid-template-columns:minmax(0,1fr)}
}
`}</style>
  );
}
