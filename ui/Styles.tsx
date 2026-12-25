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
  --stop:color-mix(in oklch, #ef4c53 76%, var(--ink));
  color:var(--ink); font:inherit; font-size:13px; line-height:1.46;
  font-variant-numeric:tabular-nums; overflow-wrap:anywhere;
  container-type:inline-size; min-width:0
}
.aqs * {box-sizing:border-box}
.aqs :is(h1,h2,p) {margin:0}
.aqs h1 {font-size:19px; font-weight:640; letter-spacing:-.04em}
.aqs h2 {font-weight:600; font-size:14px; letter-spacing:-.015em}
.aqs strong {font-weight:600}
.aqs small,.aqs .note {color:var(--soft); font-size:12px}
.aqs .pad {margin:auto; max-width:1040px; padding:20px}
.aqs .line,.aqs .row {display:flex; align-items:center; flex-wrap:wrap; gap:8px}
.aqs .line {justify-content:space-between}
.aqs .flow {display:grid; grid-template-columns:minmax(0,1fr); gap:14px}
.aqs .close {gap:6px}
.aqs .columns {display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr)); gap:10px}
.aqs .box {padding:14px; border:1px solid var(--line); border-radius:13px; background:var(--panel)}
.aqs .num {font-size:24px; font-weight:600; line-height:1.2; letter-spacing:-.045em}
.aqs .good {color:var(--brand)}
.aqs .warn {color:var(--alert)}
.aqs .danger {color:var(--stop)}
.aqs .notice {color:var(--stop); padding:10px; border-radius:9px; background:color-mix(in srgb,var(--stop) 7%,transparent)}
.aqs .tag {padding:3px 8px; border-radius:9px; background:var(--tint); font-size:11px; font-weight:550}
.aqs .track {display:flex; width:100%; background:color-mix(in srgb,var(--ink) 9%,transparent); border-radius:5px; overflow:hidden; height:7px}
.aqs .track span {height:100%}
.aqs button,.aqs input,.aqs select {
  font:inherit; font-size:12px; line-height:1.4; max-width:100%;
  padding:6px 10px; border-radius:8px; border:1px solid var(--line);
  background:var(--panel); color:var(--ink); text-align:inherit
}
.aqs button {cursor:pointer; font-weight:540}
.aqs button:hover:not(:disabled) {background:color-mix(in srgb,var(--ink) 8%,var(--panel))}
.aqs button:disabled {cursor:default; opacity:.6}
.aqs button.primary {background:var(--ink); color:var(--panel); border-color:var(--ink)}
.aqs button.primary:hover:not(:disabled) {background:color-mix(in srgb,var(--ink) 84%,var(--panel))}
.aqs button.compact {padding:3px 7px}
.aqs button.link {padding:0; border:none; color:var(--brand); background:transparent}
.aqs .switch {display:inline-flex; border-radius:9px; background:var(--tint); padding:3px; gap:2px; flex-wrap:wrap}
.aqs .switch button {color:var(--soft); padding:4px 9px; background:transparent; border-color:transparent}
.aqs .switch button[aria-pressed=true] {color:var(--ink); background:var(--panel); border-color:var(--line)}
.aqs :is(input,select) {display:block; width:100%; min-width:0; margin-top:4px; padding:7px 9px}
.aqs input[type=checkbox] {width:15px; height:15px; margin:0; accent-color:var(--brand)}
.aqs label {font-size:12px; min-width:0}
.aqs :is(button,input,select):focus-visible {outline:2px solid var(--brand); outline-offset:2px}
.aqs .divide {border-top:1px solid var(--line); padding-top:10px}
.aqs .clip {display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0; max-width:100%}
.aqs .sources {width:100%; border-collapse:collapse}
.aqs .sources :is(th,td) {font-weight:inherit; padding:3px 0; text-align:left}
.aqs .sources :is(th,td):not(:first-child) {text-align:right; width:25%; padding-left:6px; white-space:nowrap}
.aqs .sources tfoot {border-top:1px solid var(--line); font-weight:600}
.aqs .cell {display:grid; grid-template-columns:minmax(0,1fr) repeat(3,minmax(65px,13%)); gap:10px; align-items:center}
.aqs .cell > :not(:first-child) {text-align:right}
.aqs .cell > :first-child {min-width:0}
.aqs .cell + .cell {border-top:1px solid var(--line); padding-top:7px}
.aqs .cell button.link {color:inherit; text-align:left; font-size:13px}
.aqs .cell button.link:hover {text-decoration:underline}
@container (max-width:530px) {
  .aqs .pad {padding:10px}
  .aqs .box {padding:10px}
  .aqs .cell {grid-template-columns:minmax(0,1fr) minmax(65px,auto)}
  .aqs .cell > .optional {display:none}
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
.aqs .aq-track > span {display:block; height:100%; background:currentColor; border-radius:inherit}
.aqs .aq-ticked {position:relative; overflow:visible}
.aqs .aq-ticked > span {border-radius:inherit}
.aqs .aq-mark {position:absolute; pointer-events:none; top:-3px; bottom:-3px; width:2px; border-radius:2px; transform:translateX(-50%); background:var(--ink); box-shadow:0 0 0 1px var(--panel)}
.aqs .aq-track .aq-used {background:currentColor; width:3px; top:-2px; bottom:-2px}
.aqs .aq-missing {background:repeating-linear-gradient(120deg,var(--line) 0 2px,transparent 2px 4px)}
.aqs .aq-period,.aqs .aq-time,.aqs .aq-reset {font-size:11px; color:var(--soft)}
.aqs :is(.aq-time,.aq-value,.aq-tokens,.aq-personal) {text-align:right}
.aqs .aq-old {color:var(--soft)}
.aqs .aq-old .aq-track {color:var(--soft)}
.aqs .aq-reset,.aqs .aq-brief,.aqs .aq-head {display:flex; gap:6px;align-items:center;justify-content:space-between; min-width:0;}
.aqs .aq-legend {flex-shrink:0}
.aqs .aq-reset {padding:6px 3px 2px; margin-top:4px; border-top:1px solid var(--line); font-weight:400}
.aqs .aq-mini {font-size:11.5px; line-height:1.25; padding:6px 8px 7px; display:flex; flex-direction:column; min-width:0}
.aqs .aq-mini .aq-grid {font-size:inherit}
.aqs .aq-head {gap:2px; margin-bottom:3px; padding-left:3px}
.aqs .aq-head strong {font-size:12.5px; margin-right:3px; font-weight:620}
.aqs .aq-head .danger {font-size:10px}
.aqs .aq-spacer {flex:1}
.aqs .aq-mode {display:inline-flex; border-radius:6px; padding:2px; background:var(--tint); margin-right:2px}
.aqs .aq-mode button,.aqs button.aq-icon,.aqs button.aq-brief {padding:2px 5px; border:0; background:transparent; font-size:11px; font-weight:500; line-height:1.3; color:var(--soft); border-radius:5px}
.aqs .aq-mode button[aria-pressed=true] {color:var(--ink); background:var(--panel);box-shadow:0 .5px 2px #0001}
.aqs button.aq-icon {width:22px;height:22px; display:inline-grid;place-items:center; padding:0;flex-shrink:0}
.aqs button.aq-brief {width:100%; padding:2px 3px; margin-top:2px}
.aqs .aq-brief strong {font-size:11.5px; white-space:nowrap}
.aqs .aq-scale {padding:0 4px}
.aqs .aq-picker {border-radius:10px; padding:5px; border:1px solid var(--line); background:var(--panel)}
.aqs .aq-picker > .line {padding:3px 8px 6px}
.aqs .aq-option {display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; gap:14px; padding-right:8px; border-radius:6px}
.aqs .aq-option > button {display:flex; justify-content:space-between; align-items:center; gap:8px; border:0; padding:6px 8px; background:transparent}
.aqs .aq-option.selected {background:color-mix(in srgb,var(--brand) 9%,transparent)}
.aqs .aq-option.selected button {font-weight:650}
.aqs .aq-option label {gap:5px}
.aqs .aq-option label:has(input:disabled) {opacity:.55}
.aqs .aq-wide {padding:4px; border:1px solid var(--line); border-radius:10px; background:var(--panel)}
.aqs .aq-wide .aq-line {grid-template-columns:minmax(96px,1fr) minmax(40px,.48fr) minmax(40px,2fr) 48px 118px 82px 73px; padding:5px 9px; min-height:31px;gap:10px}
.aqs .aq-wide .aq-track {height:5px}
.aqs .aq-wide .aq-name {font-size:13px}
.aqs .aq-wide .aq-sub {padding-left:12px; font-size:12px}
.aqs .aq-wide :is(.aq-reset,.aq-category) {padding:6px 9px}
.aqs .aq-wide .aq-group+.aq-group {border-top:1px solid var(--line); padding-top:2px; margin-top:2px}
.aqs .aq-wide .aq-heading {color:var(--soft); font-size:11px; min-height:24px}
.aqs .aq-wide .aq-heading .aq-name {font-size:inherit; font-weight:inherit}
.aqs .aq-barhead {grid-column:span 2; text-align:right}
.aqs .aq-wide button[aria-pressed=true] {background:color-mix(in srgb,var(--brand) 8%,transparent)}
.aqs .aq-detail > .box {border:0; padding:0; border-radius:0; background:transparent; gap:10px}
.aqs .aq-detail .num {font-size:19px}
.aqs .aq-detail .track {height:5px}
.aqs .aq-detail {padding:12px; border:1px solid var(--line); border-radius:10px; background:var(--panel)}
.aqs .aq-detail > .box+.box {border-top:1px solid var(--line);padding-top:12px}
.aqs.aq-main .pad {max-width:940px; padding:14px 18px;gap:10px}
.aqs :is(.aq-line,.aq-icon,.aq-mode button,.aq-brief):focus-visible {outline-offset:-1px}
@container (max-width:720px) {
 .aqs .aq-wide .aq-line {grid-template-columns:minmax(82px,1fr) 36px minmax(44px,1.55fr) 45px 108px 56px;gap:6px;padding:4px 7px}
 .aqs .aq-wide .aq-tokens {display:none}
 .aqs .aq-wide .aq-sub {padding-left:4px}
}
@container (max-width:525px) {
 .aqs.aq-main .pad {padding:9px;gap:8px}
 .aqs .aq-wide .aq-line {grid-template-columns:minmax(70px,.86fr) 28px minmax(28px,1fr) 42px 53px;gap:5px; min-height:27px}
 .aqs .aq-wide :is(.aq-name,.aq-sub) {font-size:12px}
 .aqs .aq-wide .aq-personal {display:none}
 .aqs .aq-legend {display:none}
}
@container (max-width:284px) {
 .aqs .aq-mini {padding:5px 4px; font-size:11px}
 .aqs .aq-line,.aqs .aq-wide .aq-line {grid-template-columns:minmax(56px,1.2fr) 22px minmax(16px,.7fr) 42px 43px; gap:3px; padding-inline:2px}
 .aqs .aq-head .danger {font-size:10px}
 .aqs .aq-mini .aq-time {font-size:10px}
}
.aqs .aq-mini .aq-mine .aq-value {font-size:10.5px}
@container (max-width:246px) {
 .aqs .aq-head .danger {display:none}
}
@container (max-width:226px) {
 .aqs .aq-line,.aqs .aq-wide .aq-line {grid-template-columns:minmax(0,1.5fr) 21px minmax(12px,1fr) 42px}
 .aqs .aq-line .aq-time,.aqs .aq-head .aq-refresh {display:none}
 .aqs .aq-mode button {padding-inline:3px}
 .aqs .aq-head {flex-wrap:wrap}
}
.aqs .qs-rows {border-block:1px solid var(--line)}
.aqs .qs-sub {display:grid; align-items:center; grid-template-columns:minmax(168px,1.1fr) minmax(120px,1fr) 66px minmax(255px,1.55fr) 53px; grid-template-areas:"who bar time stats more"; gap:6px 12px; padding:12px 4px}
.aqs .qs-sub+.qs-sub {border-top:1px solid var(--line)}
.aqs .qs-who {grid-area:who; display:flex; align-items:center; gap:3px 8px; flex-wrap:wrap; min-width:0}
.aqs .qs-who b {font-size:11px}
.aqs .qs-who select {width:auto; margin:0; padding:1px 3px; color:var(--soft); background:var(--tint); border-color:transparent; border-radius:5px}
.aqs .qs-bar {grid-area:bar; display:grid; grid-template-columns:minmax(0,1fr) auto; gap:10px; align-items:center; font-size:12px}
.aqs .qs-bar strong {min-width:39px; text-align:right}
.aqs .qs-bar .aq-track {height:5px}
.aqs .qs-time {grid-area:time; white-space:nowrap}
.aqs .qs-stats {grid-area:stats; display:flex; flex-wrap:wrap; align-items:center; gap:3px 10px; font-size:12px; color:var(--soft)}
.aqs .qs-stats > span:not(.aq-info) {white-space:nowrap}
.aqs .qs-stats strong {color:var(--ink)}
.aqs button.qs-more {grid-area:more; justify-self:end; min-height:24px}
.aqs .qs-advanced > summary {font-size:12px; cursor:pointer; color:var(--brand); font-weight:550}
.aqs .qs-advanced[open] > summary {margin-bottom:10px}
@container (max-width:810px) {
 .aqs .qs-sub {grid-template-columns:minmax(150px,1fr) minmax(110px,1.6fr) auto 54px; grid-template-areas:"who bar time more" "stats stats stats stats"; padding-block:9px}
}
@container (max-width:490px) {
 .aqs .qs-sub {grid-template-columns:minmax(0,1fr) auto; grid-template-areas:"who more" "bar time" "stats stats"; gap:5px 12px; padding-inline:1px}
 .aqs .qs-stats {column-gap:8px}
}
`}</style>
  );
}
