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
  /* Interpolate in Lab so an achromatic BB foreground cannot shift the hue. */
  --qs-accent:color-mix(in oklab, #07997e 65%, var(--ink));
  --alert:color-mix(in oklch, #db8c0c 62%, var(--ink));
  /* Fixed order, checked for color blindness and contrast in both themes. */
  --mine:color-mix(in oklch, #0a9a7c 94%, var(--ink));
  --p0:color-mix(in oklch, #6f6fe8 92%, var(--ink));
  --p1:color-mix(in oklch, #e8622a 95%, var(--ink));
  --p2:color-mix(in oklch, #2f86e6 95%, var(--ink));
  --p3:color-mix(in oklch, #d9508c 95%, var(--ink));
  --p4:color-mix(in oklch, #c48a00 96%, var(--ink));
  --p5:light-dark(#857226,#d7ba53);
  --rest:color-mix(in srgb,var(--ink) 52%,var(--panel));
  --stop:color-mix(in oklch, var(--destructive, #ef4c53) 76%, var(--ink));
  --gutter:16px;
  --wash:color-mix(in srgb,var(--ink) 3%,var(--panel));
  --accent-wash:color-mix(in srgb,var(--qs-accent) 6%,var(--panel));
  color:var(--ink); font:inherit; font-size:12px; line-height:1.42;
  font-variant-numeric:tabular-nums; overflow-wrap:anywhere;
  container-type:inline-size; min-width:0
}
.aqs * {box-sizing:border-box}
.aqs :is(h1,h2,p,form) {margin:0}
.aqs h2 {display:flex; align-items:center; gap:7px; font-weight:620; font-size:13px; letter-spacing:-.01em}
.aqs strong {font-weight:600}
.aqs small,.aqs .note {color:var(--soft); font-size:11.5px}
.aqs .qs-glyph {display:inline-block; flex:none; vertical-align:middle}
.aqs h2 .qs-glyph {color:var(--qs-accent)}
.aqs .aq-head > .qs-glyph {color:light-dark(#006b57, #6bdabb)}
.aqs .line,.aqs .row {display:flex; align-items:center; flex-wrap:wrap; gap:6px 10px}
.aqs :is(.line,.row) > * {min-width:0; max-width:100%}
.aqs .line {justify-content:space-between}
.aqs .flow {display:grid; grid-template-columns:minmax(0,1fr); gap:10px}
.aqs .close {gap:6px}
.aqs .columns {display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,240px),1fr)); gap:12px 20px}
.aqs .columns > * {min-width:0}
.aqs.aq-main {height:100%; min-height:0; flex:1; overflow-y:auto}
.aqs .pad {container-type:inline-size; margin:auto; width:100%; max-width:936px; padding:14px 20px 18px; gap:10px}
.aqs.qs-settings .pad {padding:0; max-width:none}
.aqs :is(.box,.qs-hub,.qs-sub) {padding:10px var(--gutter); background:var(--panel); border:1px solid var(--line); border-radius:11px}
.aqs .num {font-size:23px; font-weight:620; line-height:1.25; letter-spacing:-.035em}
.aqs .good {color:var(--qs-accent)}
.aqs .warn {color:var(--alert)}
.aqs .danger,.aqs button.danger {color:var(--stop)}
.aqs .notice {color:var(--stop); padding:12px var(--gutter); border-radius:10px; background:color-mix(in srgb,var(--stop) 7%,var(--panel)); border:1px solid color-mix(in srgb,var(--stop) 25%,transparent)}
.aqs .tag {padding:3px 8px; border-radius:6px; background:var(--tint); font-size:11px; font-weight:550}
.aqs button,.aqs input,.aqs select {
  font:inherit; font-size:12px; line-height:1.4; max-width:100%; margin:0;
  padding:5px 9px; border-radius:6px; border:1px solid var(--line);
  background:var(--panel); color:var(--ink); text-align:inherit
}
.aqs button {display:inline-flex; justify-content:center; align-items:center; gap:5px; cursor:pointer; font-weight:550; text-align:center}
.aqs button:hover:not(:disabled) {background:color-mix(in srgb,var(--ink) 7%,var(--panel))}
.aqs :is(button,input,select):disabled {cursor:default; opacity:.58}
.aqs button.primary {background:var(--ink); color:var(--panel); border-color:var(--ink)}
.aqs button.primary:hover:not(:disabled) {background:color-mix(in srgb,var(--ink) 84%,var(--panel))}
.aqs summary {cursor:pointer; color:var(--qs-accent); font-weight:580}
.aqs .qs-setup {width:fit-content; border:1px solid var(--line); border-radius:7px; padding:5px 10px}
.aqs button.link {padding:3px 0; border:none; color:var(--qs-accent); background:transparent; gap:4px}
.aqs button.link.danger {color:var(--stop)}
.aqs button.link:hover:not(:disabled) {text-decoration:underline; text-underline-offset:3px; background:transparent}
.aqs .switch {display:inline-flex; border-radius:9px; background:var(--tint); padding:3px; gap:2px; flex-wrap:wrap}
.aqs .switch button {color:var(--soft); padding:3px 9px; background:transparent; border-color:transparent}
.aqs .switch button[aria-pressed=true] {color:var(--ink); background:var(--panel); border-color:var(--line); box-shadow:0 1px 2px var(--tint)}
.aqs :is(input,select) {display:block; width:100%; min-width:0; margin-top:4px; padding:5px 7px}
.aqs :is(input,select):not(:disabled):hover {border-color:color-mix(in srgb,var(--ink) 32%,transparent)}
.aqs input[type=checkbox] {
  appearance:none; width:15px; height:15px; margin:0; padding:0; flex:none; display:grid; place-items:center;
  border:1px solid color-mix(in srgb,var(--ink) 34%,transparent); border-radius:4px;
  cursor:pointer; accent-color:var(--qs-accent)
}
.aqs input[type=checkbox]:checked {background:var(--qs-accent); border-color:var(--qs-accent)}
.aqs input[type=checkbox]:checked::after {
  content:""; width:8px; height:5px; border:solid var(--panel); border-width:0 0 2px 2px; transform:translateY(-1px) rotate(-45deg)
}
.aqs label {font-size:12px; min-width:0}
.aqs label.row:has(input[type=checkbox]) {gap:7px; flex-wrap:nowrap; cursor:pointer; min-height:22px}
.aqs label:has(input:disabled) {color:var(--soft); cursor:default}
.aqs :is(button,input,select,summary):focus-visible {outline:2px solid var(--qs-accent); outline-offset:2px}
.aqs .divide {border-top:1px solid var(--line); padding-top:10px}
.aqs .clip {display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0; max-width:100%}
.aqs .sources {width:100%; border-collapse:collapse; font-size:11.5px}
.aqs .sources :is(th,td) {font-weight:inherit; padding:4px 0; text-align:left}
.aqs .sources :is(th,td):not(:first-child) {text-align:right; width:1%; padding-left:12px; white-space:nowrap}
.aqs .sources thead {color:var(--soft)}
.aqs .sources tr+tr,.aqs .sources tbody {border-top:1px solid var(--line)}
.aqs .sources tbody:first-child {border:0}
.aqs .qs-toolbar .row {gap:8px}
.aqs .qs-toolbar button.aq-refresh {width:28px; height:28px; margin-left:-4px}
.aqs .qs-checked {display:inline-flex; align-items:center; gap:4px; white-space:nowrap}
.aqs .qs-checked .qs-glyph {width:12px; height:12px}
.aqs .qs-hub {padding-block:10px; gap:5px; background:var(--wash)}
.aqs .qs-endpoint strong {display:inline-flex; align-items:center; gap:7px; font-size:12.5px}
.aqs .qs-endpoint b {display:inline-flex; align-items:center; gap:5px; font-size:11.5px; font-weight:580}
.aqs .qs-endpoint b::before {content:""; width:6px; height:6px; border-radius:50%; background:currentColor}
.aqs .qs-hub .row:empty {display:none}
.aqs .qs-receipt {column-gap:14px}
.aqs .qs-receipt small+small {border-left:1px solid var(--line); padding-left:14px}
.aqs .qs-endpoint {flex:1 1 175px}
.aqs .qs-self {padding:1px 5px; background:var(--tint); border-radius:4px; font-size:10.5px}
.aqs .qs-report:not(:has(> :not(:empty))) {display:none}
.aqs .qs-report .flow {flex:1 1 265px}
.aqs .qs-report .flow:has(small) {flex-basis:100%}
@container (max-width:600px) {
  .aqs .pad {--gutter:12px; padding:12px; gap:10px}
  .aqs .qs-receipt {gap:3px 12px}
  .aqs .qs-receipt small+small {border:0; padding:0}
}
@container (max-width:380px) {
  .aqs .pad {--gutter:10px; padding:9px}
  .aqs .qs-toolbar .row {gap:5px}
  .aqs .qs-toolbar :is(h2,.qs-checked,button:not(.aq-refresh)) .qs-glyph {display:none}
  .aqs .qs-hub > .line:first-child {align-items:flex-start}
  .aqs .sources :is(th,td):not(:first-child) {padding-left:6px; white-space:normal}
}
/* Keep the disclosure in its own column, including on narrow panels. */
.aqs .qs-breakdown {--indent:30px; --gap:12px}
.aqs .cell {display:grid; grid-template-columns:minmax(0,1fr) var(--share-width,minmax(92px,15%)); column-gap:var(--gap); align-items:center; padding:9px 8px 9px var(--indent)}
.aqs .qs-dual {--share-width:136px}
.aqs .qs-relative {display:inline-block; min-width:64px; color:var(--soft); font-weight:400}
.aqs .cell > :not(:first-child) {text-align:right; white-space:nowrap}
.aqs .cell > :first-child {min-width:0}
.aqs .qs-breakdown details {border-top:1px solid var(--line)}
.aqs .qs-breakdown summary {color:var(--ink); font-weight:450; border-radius:5px}
.aqs .qs-breakdown summary small {margin-top:2px; font-weight:400}
.aqs .qs-breakdown summary strong {color:var(--qs-accent)}
.aqs :is(.qs-breakdown,.qs-detail) summary, .aqs summary.aq-guest {position:relative; list-style:none; padding-inline-start:var(--indent,24px)}
.aqs :is(.qs-breakdown summary,.qs-detail summary,summary.aq-guest)::-webkit-details-marker {display:none}
.aqs :is(.qs-breakdown summary,.qs-detail summary,summary.aq-guest)::before {content:""; position:absolute; left:10px; top:50%; width:6px; height:6px; border:solid var(--soft); border-width:1.5px 1.5px 0 0; transform:translateY(-50%) rotate(45deg)}
.aqs :is(.qs-breakdown,.qs-detail) details[open] > summary::before, .aqs details[open] > summary.aq-guest::before {transform:translate(1px,-70%) rotate(135deg)}
.aqs .qs-breakdown summary:hover {background:var(--tint)}
.aqs .qs-expanded {padding:3px 8px 14px var(--indent); display:grid; grid-template-columns:minmax(0,1fr); gap:8px}
.aqs .qs-expanded button {justify-self:start}
.aqs .qs-mix {display:grid; grid-template-columns:minmax(0,1fr); gap:7px}
.aqs .qs-mix-track {display:flex; overflow:hidden; height:8px; border-radius:5px}
.aqs .qs-mix-track i {flex:none}
.aqs .qs-mix-key {display:flex; flex-wrap:wrap; gap:4px 14px}
.aqs .qs-mix-key span {white-space:nowrap; display:inline-flex; align-items:center; gap:4px}
.aqs .qs-mix-key i.qs-dot {margin:0}
.aqs .qs-mix-key b {color:var(--ink); font-weight:550}
@container (max-width:530px) {
  .aqs .qs-breakdown {--indent:24px; --gap:8px}
  .aqs .cell {grid-template-columns:minmax(0,1fr) var(--share-width,82px); padding-right:3px}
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
  .aqs .cell > :not(:first-child) {white-space:normal; min-width:0}
}
.aqs .aq-info {display:inline-flex;vertical-align:middle;align-items:center;font-size:12px;flex:none}
.aqs button.aq-info-trigger {padding:0;width:20px;height:20px;display:inline-grid;place-items:center;background:none;color:var(--soft);border:0;border-radius:50%;vertical-align:middle}
.aqs button.aq-info-trigger:is(:hover,[aria-expanded=true]) {color:var(--qs-accent);background:color-mix(in srgb,var(--qs-accent) 10%,transparent)}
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
  display:grid; grid-template-columns:minmax(76px,1fr) 26px minmax(24px,1fr) 44px 38px;
  align-items:center; justify-items:stretch; gap:5px; width:100%; min-height:24px; padding:2px 4px; margin:0;
  font-size:inherit; border-radius:5px; border:0; background:transparent; font-weight:450;
  line-height:1.25; white-space:nowrap; text-align:left
}
.aqs .aq-group + .aq-group {border-top:1px solid var(--line); padding-top:3px; margin-top:3px}
.aqs .aq-line + .aq-shared {border-top:1px dashed var(--line); border-radius:0}
.aqs .aq-line .aq-time {grid-column:4; grid-row:1}
.aqs .aq-line .aq-value {grid-column:5; grid-row:1; font-weight:620}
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
.aqs .aq-reset {border-top:1px solid var(--line); padding:4px 4px 0; margin-top:4px; font-weight:400}
.aqs .aq-mini {container-type:inline-size; --ink:var(--sidebar-foreground, var(--foreground, CanvasText)); --soft:var(--subtle-foreground,var(--muted-foreground,GrayText)); --line:var(--sidebar-border,var(--border,#8883)); color:var(--ink); font-size:var(--text-2xs,11px); line-height:1.25; padding:6px 10px; display:flex; flex-direction:column; min-width:0}
.aqs .aq-mini .aq-grid {font-size:inherit}
.aqs .aq-head {gap:4px; margin-bottom:2px; padding-left:4px}
.aqs .aq-head strong {font-size:12px; margin-right:3px; font-weight:600}
.aqs .aq-head .danger {font-size:10px}
.aqs .aq-spacer {flex:1}
.aqs button.aq-icon {width:22px;height:22px; border:none; background:transparent; color:var(--ink); display:inline-grid;place-items:center; padding:0;flex-shrink:0}
@keyframes aqs-refresh {to {transform:rotate(1turn)}}
.aqs button.aq-refresh[aria-busy=true] {cursor:progress; opacity:1; color:var(--qs-accent); background:var(--accent-wash)}
@media (prefers-reduced-motion:no-preference) {
 .aqs .aq-refresh[aria-busy=true] .qs-glyph {animation:aqs-refresh .8s linear infinite}
}
.aqs button.aq-brief {width:100%; padding:2px 3px; margin-top:2px}
.aqs .aq-line.aq-shared {grid-template-columns:minmax(0,max-content) minmax(24px,1fr) auto 38px; gap:6px; padding-block:6px}
.aqs .aq-shared > .aq-track {grid-column:1/-1; grid-row:2; width:100%; height:6px}
.aqs .aq-shared > .aq-value {font-weight:650; grid-column:4; grid-row:1}
.aqs .aq-shared > .aq-time {grid-column:3; grid-row:1}
.aqs .aq-stamp {grid-column:1/-1; color:var(--soft); font-size:11px; white-space:normal; text-align:left}
.aqs .aq-saved {display:inline-flex; vertical-align:middle; color:var(--soft); margin-inline-start:3px}
.aqs .aq-saved .qs-glyph {width:11px; height:11px}
.aqs .aq-people {grid-column:1/-1; display:grid; grid-template-columns:minmax(0,1fr); gap:4px; color:var(--ink)}
.aqs .aq-people > span {display:flex; align-items:center; gap:5px; min-width:0}
.aqs .aq-people .qs-dot {margin:0; flex:none; width:6px; height:6px}
.aqs .aq-people strong {margin-left:auto; white-space:nowrap}
.aqs .aq-people strong span {color:var(--soft); font-weight:400}
.aqs .aq-apps,.aqs .aq-people > .aq-apps {display:grid; gap:4px; color:var(--soft); font-size:11px; padding-block:2px}
.aqs .aq-people > .aq-apps {padding:5px 6px; margin-left:10px; background:var(--tint); border-radius:5px}
.aqs .aq-app-track {display:flex; height:5px; border-radius:3px; overflow:hidden; background:var(--line)}
.aqs .aq-app-track i {flex:none}
.aqs .aq-app-track i+i {box-shadow:inset 1px 0 var(--panel)}
.aqs .aq-source-0 {background:var(--mine)}
.aqs .aq-source-1 {background:#65cbb4}
.aqs .aq-source-2 {background:light-dark(#107eac,#46c3f1)}
.aqs .aq-legend {display:flex; gap:3px 6px; justify-content:space-between; flex-wrap:wrap}
.aqs .aq-legend > span {display:flex; gap:3px; align-items:center; white-space:nowrap}
.aqs .aq-legend i.qs-dot {margin:0 3px 1px 0; width:5px; height:5px}
.aqs .aq-legend b {font-weight:500; color:var(--ink)}
@container (max-width:249px) {
 .aqs .aq-legend > span {flex-direction:column; align-items:flex-start; gap:2px}
 .aqs .aq-legend b {padding-left:8px}
}
.aqs .aq-mini .aq-legend {font-size:10.5px; letter-spacing:-.01em}
.aqs .aq-guests {border-top:1px solid var(--line); padding-top:4px; margin-top:4px}
.aqs .aq-guests small {padding-left:3px}
.aqs .aq-guests button small {flex-shrink:0; max-width:65%; white-space:normal; text-align:end}
.aqs .aq-guests button {border:0; background:none; font-size:inherit}
.aqs summary.aq-guest {color:var(--ink); font-weight:400; font-size:12px}
.aqs .aq-share {margin-left:8px; font-weight:550}
.aqs .aq-people.aq-folded {display:flex; flex-wrap:wrap; justify-content:space-between; gap:2px 8px}
.aqs .aq-people.aq-columns {grid-template-columns:repeat(3,minmax(0,1fr)); gap:6px}
.aqs .aq-columns > span {display:grid; grid-template-columns:6px minmax(0,1fr); gap:2px 4px}
.aqs .aq-columns .clip {font-size:10.5px; color:var(--soft)}
.aqs .aq-columns strong {grid-column:2; margin:0; letter-spacing:-.015em}
@container (max-width:215px) {
 .aqs .aq-people.aq-columns {grid-template-columns:minmax(0,1fr); gap:4px}
 .aqs .aq-columns > span {display:flex}
 .aqs .aq-columns strong {margin-left:auto}
}
.aqs .aq-brief strong {font-size:11.5px; white-space:nowrap}
.aqs :is(.aq-line,.aq-icon,.aq-brief):focus-visible {outline-offset:-1px}
@container (max-width:284px) {
 .aqs .aq-mini {padding:5px 6px; font-size:11px}
 .aqs .aq-line:not(.aq-shared) {grid-template-columns:minmax(0,max-content) minmax(24px,1fr) auto 38px; gap:5px 6px; padding-block:5px 6px}
 .aqs .aq-line:not(.aq-shared) > .aq-track {grid-column:1/-1; grid-row:2}
 .aqs .aq-line > .aq-value {grid-column:4}
 .aqs .aq-line > .aq-time {grid-column:3}
 .aqs .aq-reset .aq-repeat {display:none}
 .aqs .aq-reset .clip {white-space:normal}
}
@container (max-width:220px) {
 .aqs .aq-head {flex-wrap:wrap}
 .aqs .aq-people:not(.aq-folded) strong {white-space:normal; text-align:right}
 .aqs .aq-people .clip {flex:1 1 56px}
 .aqs .aq-people.aq-folded > span {flex:1 1 auto; max-width:100%}
 .aqs .aq-mini .aq-legend {display:grid; gap:3px}
 .aqs .aq-mini .aq-legend > span {flex-direction:row; justify-content:space-between}
}
.aqs.aq-provider-usage .aq-mini {padding:0}
.aqs.aq-provider-usage .aq-head {padding-left:0}
.aqs .aq-provider-status {display:flex; align-items:center; gap:8px; justify-content:space-between}
[data-astra-provider-usage="footer"] > .aq-provider-usage {
  border-bottom:1px solid var(--sidebar-border,var(--line)); padding-bottom:8px; margin-bottom:8px;
}
[data-astra-provider-usage="settings"] > .aq-provider-usage {
  background:var(--card,Canvas); border:1px solid var(--line); border-radius:8px; padding:10px 16px;
}
.aqs .aq-fill {display:flex; height:100%; overflow:hidden; border-radius:inherit}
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
.aqs .qs-rows {display:grid; grid-template-columns:minmax(0,1fr); gap:12px}
.aqs .qs-sub {display:grid; grid-template-columns:minmax(0,1fr); gap:9px; padding-block:14px; container-type:inline-size}
.aqs .qs-sub > .aq-track {display:block; height:8px; border-radius:5px}
.aqs .qs-sub > .line {flex-wrap:nowrap}
.aqs .qs-sub > .line > .row {flex:none; gap:12px}
.aqs .qs-who {display:flex; align-items:center; gap:4px 9px; flex-wrap:wrap; min-width:0}
.aqs .qs-who strong {font-size:14px; letter-spacing:-.015em}
.aqs .qs-who b {font-size:11.5px}
.aqs :is(.qs-sharing,.qs-diagnostics summary) {font-size:11.5px; font-weight:400; color:var(--soft)}
.aqs .qs-sharing.good {color:var(--qs-accent)}
.aqs .qs-diagnostics {padding-inline:var(--gutter)}
.aqs .qs-diagnostics summary {width:fit-content}
.aqs .qs-diagnostics[open] summary {margin-bottom:4px}
.aqs .qs-who > small,.aqs .qs-who select {width:auto; max-width:100%; margin:0; padding:2px 6px; color:var(--soft); background:var(--tint); border:1px solid transparent; border-radius:5px; font-size:11.5px}
.aqs .qs-who select {cursor:pointer; color:var(--ink); border-color:var(--line)}
.aqs .qs-total {font-size:18px; min-width:36px; text-align:right; letter-spacing:-.025em}
.aqs .qs-stats {display:flex; flex-wrap:wrap; align-items:center; gap:5px 18px; font-size:12px; color:var(--soft)}
.aqs .qs-rest {display:inline-flex; gap:4px; align-items:center}
.aqs .qs-stats strong {color:var(--ink)}
.aqs .qs-stats > span:has(.qs-dot) {max-width:100%; min-width:0; text-wrap:balance}
.aqs .qs-dot {display:inline-block; width:7px; height:7px; border-radius:50%; margin-right:5px; vertical-align:1px}
.aqs .qs-sub > .line > button {flex:none; white-space:nowrap}
.aqs .qs-sub > .aq-apps {padding:9px 10px; background:var(--wash); border-radius:6px; gap:6px; grid-template-columns:minmax(0,1fr)}
.aqs .qs-sub > .aq-apps .aq-legend {gap:6px 18px; justify-content:flex-start; font-size:11.5px}
.aqs .qs-sub > .aq-apps .aq-legend::before {content:"My apps"}
.aqs .qs-reading {display:inline-flex; min-width:0; max-width:100%; align-items:center}
.aqs .qs-reading .aq-info {display:none}
@container (max-width:380px) {
 .aqs .qs-reading > small:not(:only-child) {display:none}
 .aqs .qs-reading .aq-info {display:inline-flex}
}
.aqs .qs-detail {border-top:1px solid var(--line); padding-top:12px; gap:12px}
.aqs .qs-detail details:not(.qs-breakdown details) > :not(summary), .aqs summary.aq-guest + .flow {margin-inline-start:24px; margin-top:6px}
.aqs .qs-detail .box {padding:0; border:0; border-radius:0; background:none}
.aqs .qs-breakdown .cell.note {padding-block:6px; background:var(--wash); border-radius:5px 5px 0 0}
.aqs .qs-breakdown details[open] {background:var(--wash); box-shadow:inset 2px 0 var(--qs-accent)}
.aqs .qs-breakdown details[open] summary {font-weight:580}
@container (max-width:460px) {
 .aqs .qs-sub > .line:has(.qs-stats) {align-items:flex-start}
 .aqs .qs-stats {gap:5px 12px}
 .aqs .qs-sub > .line:has(.qs-stats) .qs-stats {display:grid; grid-template-columns:minmax(0,1fr); gap:5px}
 .aqs .qs-sub > .line > .row {gap:6px}
 .aqs .qs-sub > .aq-apps .aq-legend {column-gap:10px}
 .aqs .qs-sub > .aq-apps .aq-legend::before {flex-basis:100%}
 .aqs .qs-total {font-size:16px}
}
@container (max-width:290px) {
 .aqs .qs-sub > .line {flex-wrap:wrap}
 .aqs .qs-sub > .line > .row {flex:auto; justify-content:space-between}
 .aqs .qs-rest {flex-wrap:wrap}
 .aqs .qs-expanded {padding-left:8px}
}
/* One grid for the headings and every subscription. Additional members wrap
   inside Allocation without moving the switches into a neighbouring column. */
.aqs .qs-plans {
  --columns:minmax(0,1fr) minmax(0,1.6fr) clamp(184px,29%,250px);
  padding:0
}
.aqs .qs-plans-title {padding:9px var(--gutter)}
.aqs .qs-plans-title > .row {column-gap:20px}
.aqs .qs-plans-title [aria-expanded=true] .qs-glyph {transform:rotate(45deg)}
.aqs .qs-labels,.aqs .qs-set {
  display:grid; grid-template-columns:var(--columns); gap:9px 12px;
  align-items:center; padding:7px var(--gutter); border-top:1px solid var(--line)
}
.aqs .qs-labels {padding-block:6px; color:var(--soft); background:var(--wash); font-size:11.5px; font-weight:550}
.aqs .qs-set:last-child {border-end-start-radius:inherit; border-end-end-radius:inherit}
@container (570px <= width < 714px) {
 .aqs .qs-allocation {width:100%}
 .aqs .qs-allocation .qs-percent {margin-left:auto}
}
.aqs .qs-set:hover {background:var(--wash)}
.aqs .qs-set[data-dirty=true] {background:var(--accent-wash); box-shadow:inset 3px 0 var(--qs-accent)}
.aqs .qs-identity {display:flex; flex-wrap:wrap; gap:1px 10px; align-items:center}
.aqs .qs-identity small {flex-basis:100%}
.aqs .qs-set-name {font-size:12.5px}
.aqs .qs-identity .link {font-size:11.5px; padding:2px 0; gap:1px}
.aqs .qs-identity .qs-glyph {width:13px}
.aqs .qs-quotas {display:flex; align-items:center; flex-wrap:wrap; gap:6px 16px; min-width:0}
.aqs .qs-allocation {display:flex; align-items:center; gap:6px; max-width:100%; color:var(--soft)}
.aqs .qs-allocation .qs-dot {flex:none; margin:0}
.aqs .qs-percent {display:inline-grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; flex:none; width:66px; padding-right:7px; gap:3px; color:var(--soft); font-size:11.5px; background:var(--panel); border:1px solid var(--line); border-radius:6px; cursor:text}
.aqs .qs-percent:hover {border-color:var(--soft)}
.aqs .qs-percent:focus-within {outline:2px solid var(--qs-accent); outline-offset:1px}
.aqs .qs-percent input {margin:0; padding:4px 0 4px 3px; text-align:right; font-weight:550; appearance:textfield; border:none; outline:none; background:none}
.aqs input[type=number]::-webkit-inner-spin-button,.aqs input[type=number]::-webkit-outer-spin-button {appearance:none; margin:0}
.aqs .qs-toggles {display:grid; align-items:center; grid-template-columns:1fr 1.4fr 1fr; text-align:center}
.aqs .qs-toggles label {position:relative; justify-content:center; padding:4px 0}
.aqs .qs-toggles input[role=switch] {
  width:28px; height:16px; border:0; background:color-mix(in srgb,var(--ink) 26%,transparent);
  border-radius:12px; justify-content:start; padding:2px
}
.aqs .qs-toggles input[role=switch]::after {
  content:""; width:12px; height:12px; background:var(--panel); border:0; border-radius:50%; transform:none
}
.aqs .qs-toggles input[role=switch]:checked {background:var(--qs-accent); justify-content:end}
@media (forced-colors:active) {
  .aqs input[type=checkbox],.aqs .qs-toggles input[role=switch] {appearance:auto}
  .aqs input[type=checkbox]::after {display:none}
}
@container (min-width:570px) {
  .aqs .qs-inline-label {position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%)}
}
.aqs .qs-set-notes {grid-column:1/-1; display:flex; align-items:center; flex-wrap:wrap; gap:6px 16px}
.aqs .qs-set-notes:empty {display:none}
.aqs .qs-set-notes > * {min-width:0; max-width:100%}
.aqs .qs-set-notes > :not(label),.aqs .qs-set-notes > label:has(.qs-pool) {flex-basis:100%}
.aqs .qs-set-notes label.row {font-size:11.5px; gap:6px}
.aqs .qs-set-notes > label:has(input[type=checkbox]) {color:var(--soft)}
.aqs .qs-set-notes > .row:has(button[type=submit]) {margin:2px 0 4px}
.aqs .qs-set-notes label input[type=checkbox] {width:14px; height:14px}
.aqs .qs-set-notes details[open] > .row {margin-block:8px}
.aqs input.qs-name {width:180px; margin:0}
.aqs .qs-pool {width:180px; margin:0}
.aqs .qs-shared {background:var(--wash); border-top:1px solid var(--line); padding:10px var(--gutter)}
.aqs .qs-shared .qs-pool {flex:1 1 160px}
.aqs .qs-friends,.aqs .qs-hermes {row-gap:6px}
.aqs .qs-person,.aqs .qs-agent {border-top:1px solid var(--line); padding-top:6px}
.aqs .qs-person > .row {column-gap:14px}
@container (min-width:540px) {
 .aqs .qs-friends:has(.qs-person button.danger) .qs-person button.danger {width:50px}
 .aqs .qs-friends:has(.qs-person button.danger) .qs-person .row > button.link:only-child {margin-right:64px}
}
.aqs .qs-person > span:first-child {flex:1 1 200px}
.aqs .qs-person .qs-dot,.aqs .qs-agent .qs-dot {margin-right:7px}
.aqs .qs-person strong {margin-right:3px}
.aqs .qs-friends form.divide {flex-basis:100%}
.aqs .qs-agent-name {flex:1 1 160px}
.aqs .qs-agent .aq-binding {flex:1 1 200px; max-width:300px; margin:0; text-overflow:ellipsis}
.aqs .qs-display,.aqs .qs-display form {display:flex; align-items:center; gap:10px 20px; flex-wrap:wrap}
.aqs .qs-display form {flex:1 1 auto}
.aqs .qs-display form > .row {margin-left:auto}
.aqs .qs-placement {display:flex; flex-wrap:wrap; gap:3px 14px; min-width:0; margin:0; padding:0; border:0}
.aqs .qs-placement legend {padding:0; color:var(--soft); font-size:11.5px}
.aqs .qs-placement label {gap:7px; min-height:22px; flex-wrap:nowrap; cursor:pointer}
.aqs .qs-placement input[type=radio] {width:15px; height:15px; flex:none; padding:0; margin:0; accent-color:var(--qs-accent)}
.aqs .qs-placement-help {flex-basis:100%}
.aqs .aq-invite input {flex:1 1 160px; margin:0}
@container (max-width:610px) {
 .aqs .qs-display {display:grid; grid-template-columns:minmax(0,1fr)}
 .aqs .qs-display form {gap:8px 14px}
}
@container (width < 570px) {
 .aqs .qs-plans-title > .row {display:contents}
 .aqs .qs-plans-title label {order:1; flex-basis:100%}
 .aqs .qs-labels {display:none}
 .aqs .qs-set {grid-template-columns:minmax(0,1fr) auto; row-gap:7px; padding-block:12px}
 .aqs .qs-set:has(.qs-quotas > :nth-child(2)),.aqs .qs-set:has(.qs-quotas > span) {grid-template-columns:minmax(0,1fr)}
 .aqs .qs-toggles {grid-column:1/-1; display:flex; gap:3px 12px; justify-content:space-between; flex-wrap:wrap}
 .aqs .qs-toggles label {justify-content:flex-start}
 .aqs .qs-set-notes {gap:6px 12px; padding-top:7px; border-top:1px dashed var(--line)}
 .aqs .qs-set-notes label:has(input[type=checkbox]) {flex-basis:100%}
 .aqs .qs-agent .aq-binding {flex-basis:100%; max-width:100%; order:1}
 .aqs .qs-display form > .row {margin-left:0}
 .aqs .qs-person > span:first-child {flex-basis:auto}
}
@container (max-width:355px) {
 .aqs .qs-set {grid-template-columns:minmax(0,1fr)}
 .aqs .qs-toggles label.row {gap:5px; font-size:11.5px}
 .aqs .qs-allocation {width:100%}
 .aqs .qs-allocation .qs-percent {margin-left:auto}
 .aqs .qs-display form {display:grid; grid-template-columns:minmax(0,1fr)}
}
`}</style>
  );
}
