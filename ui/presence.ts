import { fresh, hubCurrent, type Dashboard, type UploadIssue } from "../types.js";
import { dateTime } from "./format.js";

type Hub = NonNullable<Dashboard["hub"]>;

// Presence comes from the Hub roster. A usage report can be much older,
// or absent for the entire period even while the sender is connected.
function heartbeat(now: number, current: boolean, seen: number | null) {
  if (seen != null && seen > 0 && seen <= now + 5000) {
    if (current && fresh(now, seen)) return { online: true, label: "Online", brief: "Online" };
    const last = "Last seen " + dateTime(seen);
    if (current) return { online: false, offline: true, label: "Offline · " + last, brief: "Offline" };
    return { online: false, label: last, brief: "Sync delayed" };
  }
  return { online: false, label: "Presence unavailable", brief: "Unknown" };
}

export function agentStatus(
  now: number,
  current: boolean,
  seen: number | null,
  requests: number,
  separate: boolean,
) {
  if (current && seen === null) return { label: "Paired · waiting for agent", brief: "Waiting for agent" };
  const state = heartbeat(now, current, seen);
  if (!state.online) {
    if (state.offline && requests && separate)
      return { ...state, label: state.label + " · Active in last 7 days" };
    return state;
  }
  if (!requests) return { label: "Online · No usage in 7 days", brief: "No usage in 7 days" };
  return { label: separate ? "Online · Active in last 7 days" : "Online", brief: "Active" };
}

export function memberPresence(
  data: Dashboard,
  hub: Hub,
  member: string,
  pool?: string,
): { label?: string; online?: boolean; issue?: UploadIssue; invitation?: boolean } {
  const plans = (hub.roster ?? []).filter((r) => !pool || r.pool === pool);
  let latest: { lastSeen: number; issue?: UploadIssue } | undefined;
  for (const plan of plans) {
    const row = plan.members.find((m) => m.member === member);
    if (row?.lastSeen != null && row.lastSeen > (latest?.lastSeen ?? 0))
      latest = { lastSeen: row.lastSeen, issue: row.issue };
  }
  const current = hubCurrent(data, hub);
  if (latest) {
    const status = heartbeat(data.now, current, latest.lastSeen);
    return { ...status, issue: status.online ? latest.issue : undefined };
  }
  if (current) {
    // A pending plan link can outlive the invitation code.
    if (plans.some((r) => r.pendingFor === member)) return { label: "Awaiting pairing", invitation: true };
    // Invite permissions describe devices across plans. Only use them on
    // the person-level row, never as evidence for a particular period.
    if (pool) return {};
    const targets = hub.inviteTargets?.filter((t) => t.member === member) ?? [];
    if (targets.some((t) => t.paired)) return { label: "Paired · waiting for device" };
    if (targets.some((t) => (t.pendingUntil ?? 0) > data.now))
      return { label: "Invite pending", invitation: true };
    if (targets.length) return { label: "Not connected", invitation: true };
  }
  return {};
}

export function noReport(data: Dashboard, member: string, pool: string) {
  const label = "No report this period";
  const hub = data.hub;
  if (!hub || member === hub.member) return label;
  const status = memberPresence(data, hub, member, pool);
  return status.label ? label + " · " + status.label : label;
}
