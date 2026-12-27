import type { HermesCounters } from "../types.js";
import { percent } from "./format.js";

type Counts = Omit<HermesCounters, "requests">;

// Cached tokens are already separate from input. Reasoning is inside output.
export function TokenMix({ row }: { row: Counts }) {
  const reasoning = Math.min(row.reasoning, row.output);
  const total = row.input + row.cacheRead + row.cacheWrite + row.output;
  if (!total) return <small>No token breakdown</small>;
  const parts = [
    ["Input", row.input, "var(--p2)"],
    ["Cache read", row.cacheRead, "var(--mine)"],
    ["Cache write", row.cacheWrite, "var(--p4)"],
    ["Output", row.output - reasoning, "var(--p0)"],
    ["Reasoning", reasoning, "var(--p1)"],
  ] as const;
  const partsWithShares = parts
    .filter(([, n]) => n > 0)
    .map(([label, n, color]) => ({ label, color, share: (100 * n) / total }));
  return (
    <div className="qs-mix" role="group" aria-label="Token composition">
      <div className="qs-mix-track" aria-hidden="true">
        {partsWithShares.map(({ label, color, share }) => (
          <i key={label} style={{ background: color, width: share + "%" }} />
        ))}
      </div>
      <div className="qs-mix-key note">
        {partsWithShares.map(({ label, color, share }) => (
          <span key={label}>
            <i className="qs-dot" style={{ background: color }} />
            {label} <b>{percent(share)}</b>
          </span>
        ))}
      </div>
    </div>
  );
}
