#!/usr/bin/env python3
"""Explicit local diagnostic. No BB hooks, network, persisted data or usage estimates."""
import hashlib
import json
import os
import sqlite3
import stat
import sys
import time
from collections import Counter, defaultdict
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path

WEEK = 7 * 86400_000


def readonly(path):
    db = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA query_only=ON")
    db.execute("PRAGMA trusted_schema=OFF")
    db.execute("BEGIN")
    return closing(db)


@contextmanager
def session_file(root, row):
    # Resolve each component relative to a pinned directory. Never follow
    # symlinks from the sessions tree, including swapped parent directories.
    parts = Path(row["rollout_path"]).relative_to(root).parts
    if (len(parts) < 2 or parts[0] not in ("sessions", "archived_sessions")
            or ".." in parts or not parts[-1].endswith("-" + row["id"] + ".jsonl")):
        raise ValueError()
    flags = os.O_RDONLY | os.O_NOFOLLOW
    directory = os.open(root, flags | os.O_DIRECTORY)
    try:
        for part in parts[:-1]:
            child = os.open(part, flags | os.O_DIRECTORY, dir_fd=directory)
            os.close(directory)
            directory = child
        fd = os.open(parts[-1], flags | os.O_NONBLOCK, dir_fd=directory)
        with os.fdopen(fd, "rb") as stream:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                raise ValueError()
            yield stream
    finally:
        os.close(directory)


def same_window(limits, plan, end, at):
    if limits.get("limit_id") != "codex" or str(limits.get("plan_type")).lower() != plan:
        return False
    for label in ("primary", "secondary"):
        value = limits.get(label) or {}
        seconds = value.get("resets_at")
        if value.get("window_minutes") != 10080 or type(seconds) is not int:
            continue
        reset = seconds * 1000
        if abs(reset - end) < 10_000 and reset - WEEK <= at < reset:
            return True
    return False


def steps(stream, start, now, plan, end, issues):
    # Only parse numeric event records. Keep the cumulative watermark even
    # outside the window so that stale snapshots can't cross the boundary.
    watermark = 0
    for line in stream:
        if b'"token_count"' not in line[:200]:
            continue
        try:
            obj = json.loads(line)
            payload = obj["payload"]
            if obj.get("type") != "event_msg" or payload.get("type") != "token_count":
                continue
            info = payload.get("info")
            if not info:
                continue
            at = round(datetime.fromisoformat(obj["timestamp"].replace("Z", "+00:00")).timestamp() * 1000)
            total = info["total_token_usage"]["total_tokens"]
            if type(total) is not int or total < 0:
                raise ValueError()
            if total <= watermark:
                if total < watermark and start <= at <= now:
                    issues["counter_regressions"] += 1
                continue
            delta = total - watermark
            watermark = total
            if not start <= at <= now:
                continue
            if not same_window(payload.get("rate_limits") or {}, plan, end, at):
                issues["unverified_steps"] += 1
                continue
            last = info["last_token_usage"]["total_tokens"]
            if type(last) is not int or not 0 < last <= delta:
                raise ValueError()
            if delta != last:
                issues["partial_counters"] += 1
            yield at, last
        except (ValueError, TypeError, KeyError, AttributeError, OverflowError):
            issues["invalid_counters"] += 1


def audit(home, now):
    root = home / ".codex"
    with readonly(home / ".bb/plugins/quota-share-peers/data.db") as bb, readonly(root / "state_5.sqlite") as native:
        subscriptions = [json.loads(r[0]) for r in bb.execute("SELECT v FROM aq_state WHERE k GLOB 'sub:*'")]
        sub, = [s for s in subscriptions if s["provider"] == "codex" and s["active"]]
        period, = [p for p in sub["periods"] if p.get("end") and p["start"] <= now < p["end"]
                   and p["end"] - p["start"] == WEEK]
        plan = sub["planLabel"].lower().strip()
        if not plan:
            raise ValueError()
        start, end = period["start"], period["end"]
        since = max(start, bb.execute("SELECT installed FROM qs_scan_meta WHERE id=1").fetchone()[0])
        rows = list(native.execute("""SELECT id, creator_account_id, rollout_path, model FROM threads
                                     WHERE updated_at>=?""", (start // 1000 - 1,)))
        accounts = {r["id"]: r["creator_account_id"] for r in rows}
        targets, pending = set(), defaultdict(list)
        recorded = count = 0
        for event in bb.execute("""SELECT e.threadId, e.at, e.tokens, e.session, s.state
                                   FROM aq_events e LEFT JOIN qs_scan s ON s.thread=e.threadId
                                   WHERE sub=? AND at BETWEEN ? AND ? ORDER BY e.at""",
                                (sub["key"], since, now)):
            recorded += event["tokens"]
            count += 1
            provider = json.loads(event["state"] or "{}").get("providerThreadId")
            key = json.dumps([event["threadId"], provider], ensure_ascii=False, separators=(",", ":"))
            # A thread can change provider sessions. Never credit old events
            # to the last cursor unless the stored session fingerprint agrees.
            if not accounts.get(provider) or event["session"] != hashlib.sha256(key.encode()).hexdigest()[:16]:
                continue
            targets.add(accounts[provider])
            pending[provider, event["tokens"]].append(event["at"])
        target, = targets
        issues = Counter()
        matched = matched_steps = before = before_steps = local = reviews = 0
        for row in rows:
            if row["creator_account_id"] != target:
                continue
            try:
                with session_file(root, row) as stream:
                    for at, tokens in steps(stream, start, now, plan, end, issues):
                        if at < since:
                            before += tokens
                            before_steps += 1
                            continue
                        local += tokens
                        if row["model"] == "codex-auto-review":
                            reviews += tokens
                        candidates = pending.get((row["id"], tokens), ())
                        if candidates and abs(candidates[0] - at) <= 1000:
                            candidates.pop(0)
                            matched += tokens
                            matched_steps += 1
            except (OSError, ValueError):
                issues["unavailable_sessions"] += 1
        if not matched_steps:
            raise ValueError()
        def timestamp(ms):
            return datetime.fromtimestamp(ms / 1000, timezone.utc).isoformat()
        return dict(window_start=timestamp(start), since=timestamp(since), until=timestamp(now),
                    bb_tokens=recorded, bb_steps=count, bb_matched_tokens=matched,
                    bb_matched_steps=matched_steps, local_tokens_including_bb=local,
                    local_other_tokens=local - matched if matched_steps == count else None,
                    auto_review_tokens=reviews, before_install_tokens=before,
                    before_install_steps=before_steps, excluded_or_partial=dict(issues),
                    note="Only available steps for this profile. Local totals include matched BB steps and auto-reviews. Do not add them again. Pre-install counts cover this profile in the current week.")


if __name__ == "__main__":
    try:
        print(json.dumps(audit(Path.home(), time.time_ns() // 1_000_000), indent=2, ensure_ascii=False))
    except Exception:
        print("Cannot match a unique profile, BB activity and Codex week.", file=sys.stderr)
        sys.exit(2)
