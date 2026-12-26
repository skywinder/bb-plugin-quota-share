"""Quota Share transport and durable outbox for one Hermes profile."""

from contextlib import closing, contextmanager
import hashlib
import json
import logging
import os
from pathlib import Path
from threading import Lock
import re
import secrets
import sqlite3
import time
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

LOG = logging.getLogger(__name__)
CODE = re.compile(r"[A-Za-z0-9_-]{43}")
METRIC = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:/+@-]{0,127}")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def post(origin, path, payload, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    request = Request(origin + "/v1/hermes/" + path, json.dumps(payload).encode(), headers)
    with build_opener(NoRedirect).open(request, timeout=8) as reply:
        return json.loads(reply.read(16384))


def parse_invite(text):
    try:
        url = urlsplit(text.strip())
        params = parse_qs(url.fragment, keep_blank_values=True)
        codes = params.get("hermes", [])
        if (url.scheme == "https" and url.hostname and url.username is None
                and url.password is None and url.path in ("", "/") and not url.query
                and not any(char.isspace() for char in url.netloc)
                and (url.port is None or url.port > 0)
                and len(codes) == 1 and CODE.fullmatch(codes[0])):
            return "https://" + url.netloc, codes[0]
    except ValueError:
        pass
    raise ValueError("Paste the complete HTTPS Hermes invite.")


def stores_at(home):
    directory = Path(home) / "plugin-data" / "astra-quota-share"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    return directory / "usage.sqlite"


class Outbox:
    def __init__(self, home):
        self.path = stores_at(home)
        os.close(os.open(self.path, os.O_CREAT | os.O_WRONLY, 0o600))
        with self.open() as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS pairing (
                    slot INTEGER PRIMARY KEY CHECK(slot=1), origin TEXT NOT NULL,
                    inviteHash TEXT NOT NULL, token TEXT NOT NULL, id TEXT, name TEXT
                );
                CREATE TABLE IF NOT EXISTS revoked (
                    slot INTEGER PRIMARY KEY CHECK(slot=1)
                );
                CREATE TABLE IF NOT EXISTS outbox (
                    id TEXT PRIMARY KEY, event TEXT NOT NULL
                );
            """)

    @contextmanager
    def open(self):
        with closing(sqlite3.connect(self.path, timeout=2)) as db, db:
            db.row_factory = sqlite3.Row
            yield db

    def connect(self, origin, invite):
        invite_hash = hashlib.sha256(invite.encode()).hexdigest()
        with self.open() as db:
            db.execute("BEGIN IMMEDIATE")
            current = db.execute("SELECT * FROM pairing").fetchone()
            if current and current["id"]:
                raise ValueError("This Hermes profile is paired. Disconnect it before using a new invite.")
            if current and current["origin"] == origin and current["inviteHash"] == invite_hash:
                token = current["token"]
            else:
                token = secrets.token_urlsafe(32)
                db.execute("INSERT OR REPLACE INTO pairing VALUES (1,?,?,?,NULL,NULL)", (origin, invite_hash, token))
        result = post(origin, "join", {"invite": invite, "token": token})
        if (not isinstance(result, dict) or not isinstance(result.get("id"), str)
                or not re.fullmatch(r"[a-f0-9-]{36}", result["id"])
                or not isinstance(result.get("name"), str)):
            raise ValueError("Unexpected Hub pairing receipt.")
        with self.open() as db:
            changed = db.execute("UPDATE pairing SET id=?,name=? WHERE token=?",
                                 (result["id"], result["name"], token)).rowcount
            if not changed:
                raise ValueError("Local pairing changed. Check status.")
        return result["name"]

    def disconnect(self, discard):
        with self.open() as db:
            db.execute("BEGIN IMMEDIATE")
            if not discard and db.execute("SELECT 1 FROM outbox LIMIT 1").fetchone():
                if db.execute("SELECT 1 FROM revoked").fetchone():
                    raise ValueError("Access revoked. Pending events cannot be transferred. Use --discard-pending to disconnect.")
                raise ValueError("Usage is still queued. Flush first or explicitly discard it with --discard-pending.")
            db.execute("DELETE FROM outbox")
            db.execute("DELETE FROM pairing")
            db.execute("DELETE FROM revoked")

    def status(self):
        with self.open() as db:
            seat = db.execute("SELECT origin,name,EXISTS(SELECT 1 FROM revoked) AS revoked FROM pairing WHERE id IS NOT NULL").fetchone()
            queued = db.execute("SELECT count(*) FROM outbox").fetchone()[0]
            return seat, queued

    def enqueue(self, event):
        with self.open() as db:
            db.execute("""
                INSERT OR IGNORE INTO outbox SELECT ?,?
                WHERE EXISTS (SELECT 1 FROM pairing WHERE id IS NOT NULL) AND NOT EXISTS (SELECT 1 FROM revoked)
            """, (event["id"], json.dumps(event, separators=(",", ":"))))

    def flush_batch(self):
        with self.open() as db:
            db.execute("BEGIN")
            seat = db.execute("SELECT origin,token FROM pairing WHERE id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM revoked)").fetchone()
            if seat is None:
                return 0
            rows = db.execute("SELECT id,event FROM outbox ORDER BY rowid LIMIT 100").fetchall()
        events = [json.loads(row["event"]) for row in rows]
        # Revalidate old queued events when upgrading from a more permissive client.
        for event in events:
            for field in ("provider", "model"):
                event[field] = metric(event[field])
        try:
            receipt = post(seat["origin"], "upload", {"events": events}, seat["token"])
        except HTTPError as error:
            if error.code != 401:
                raise
            try:
                rejected = json.loads(error.read(1024)) == {"error": "unauthorized"}
            except (ValueError, OSError):
                rejected = False
            if not rejected:
                raise
            # Only stop the rejected pairing. A replacement could have been
            # installed while the old request was in flight.
            with self.open() as db:
                stopped = db.execute("""
                    INSERT OR IGNORE INTO revoked SELECT slot FROM pairing WHERE token=?
                """, (seat["token"],)).rowcount
            if stopped:
                LOG.warning("Quota Share access revoked. Capture stopped; pending events retained.")
            return 0
        if receipt != {"received": len(rows)}:
            raise ValueError("Unexpected Hub upload receipt.")
        if rows:
            with self.open() as db:
                db.executemany("""DELETE FROM outbox WHERE id=?
                    AND EXISTS (SELECT 1 FROM pairing WHERE token=?)""",
                    [(row["id"], seat["token"]) for row in rows])
        return len(rows)


def token_count(value):
    if type(value) is int and 0 <= value <= 10_000_000_000:
        return value
    return 0


def metric(value):
    if not isinstance(value, str) or not METRIC.fullmatch(value) or "://" in value:
        return "unknown"
    if "@" in value and not re.fullmatch(r"[^@]+@(?:[0-9]{8}|[0-9]{3}|default)", value):
        return "unknown"
    return value


def usage_event(kind, *, api_request_id=None, provider=None, model=None, response_model=None,
                usage=None, ended_at=None, **_ignored):
    if not isinstance(usage, dict) or not isinstance(api_request_id, str) or not api_request_id:
        return None
    input_tokens = token_count(usage.get("input_tokens"))
    output = token_count(usage.get("output_tokens", usage.get("completion_tokens")))
    cache_read = token_count(usage.get("cache_read_tokens"))
    cache_write = token_count(usage.get("cache_write_tokens"))
    if "input_tokens" not in usage:
        input_tokens = max(0, token_count(usage.get("prompt_tokens")) - cache_read - cache_write)
    if not (input_tokens or output or cache_read or cache_write):
        return None
    at = time.time()
    if type(ended_at) in (float, int) and 0 < ended_at < 1e12:
        at = ended_at
    return {
        "id": hashlib.sha256((kind + ":" + api_request_id).encode()).hexdigest(),
        "at": int(at * 1000),
        "provider": metric(provider),
        "model": metric(response_model or model),
        "kind": kind,
        "input": input_tokens,
        "output": output,
        "cacheRead": cache_read,
        "cacheWrite": cache_write,
        "reasoning": token_count(usage.get("reasoning_tokens")),
    }


class Reporter:
    def __init__(self, outbox=None, *, home=None):
        self.outbox = outbox
        self.home = home
        self.init_lock = Lock()

    def storage(self):
        # A busy SQLite file on gateway startup must not disable the hooks.
        if self.outbox is None:
            with self.init_lock:
                if self.outbox is None:
                    self.outbox = Outbox(self.home)
        return self.outbox

    def capture(self, kind, **kwargs):
        # The request already succeeded. Telemetry must never fail its hook.
        try:
            event = usage_event(kind, **kwargs)
            if event is not None:
                self.storage().enqueue(event)
        except Exception as error:
            LOG.warning("Quota Share event not recorded (%s).", type(error).__name__)

    def run(self):
        delay = 10
        last_error = None
        while True:
            try:
                delay = 0 if self.storage().flush_batch() == 100 else 30
                last_error = None
            except Exception as error:
                # Exception messages may contain remote URLs. Log only the class/status.
                reason = f"HTTP {error.code}" if isinstance(error, HTTPError) else type(error).__name__
                if reason != last_error:
                    LOG.warning("Quota Share upload deferred (%s); usage stays queued.", reason)
                    last_error = reason
                delay = min(300, max(10, delay * 2))
            time.sleep(delay)
