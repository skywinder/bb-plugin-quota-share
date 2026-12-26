import hashlib
import json
import runpy
import sqlite3
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

audit = runpy.run_path(str(Path(__file__).with_name("codex-audit.py")))["audit"]
NOW = 1_800_000_000_000
END = NOW + 10_000


class TestAudit(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        root = self.home / ".codex"
        (root / "sessions").mkdir(parents=True)
        (root / "archived_sessions").mkdir()
        directory = self.home / ".bb/plugins/quota-share-peers"
        directory.mkdir(parents=True)
        self.bb = sqlite3.connect(directory / "data.db")
        self.native = sqlite3.connect(root / "state_5.sqlite")
        self.addCleanup(self.bb.close)
        self.addCleanup(self.native.close)
        self.bb.executescript("""
          CREATE TABLE aq_state(k,v);
          CREATE TABLE qs_scan_meta(id,installed);
          CREATE TABLE qs_scan(thread,state);
          CREATE TABLE aq_events(threadId,at,tokens,session,sub);
        """)
        self.native.execute("CREATE TABLE threads(id,creator_account_id,rollout_path,model,updated_at)")
        sub = dict(active=True, key="private", provider="codex", planLabel="Pro",
                   periods=[dict(start=END-604800000, end=END)])
        self.bb.execute("INSERT INTO aq_state VALUES('sub:test',?)", (json.dumps(sub),))
        self.bb.execute("INSERT INTO qs_scan_meta VALUES(1,?)", (NOW-5000,))
        self.add_bb("private-session", 12)
        self.add_session("private-session", [self.event(1, 1, NOW-6000), self.event(13, 12), self.event(13, 12)])

    def add_bb(self, name, tokens):
        key = hashlib.sha256(json.dumps([name, name], separators=(",", ":")).encode()).hexdigest()[:16]
        self.bb.execute("INSERT INTO qs_scan VALUES(?,?)", (name, json.dumps(dict(providerThreadId=name))))
        self.bb.execute("INSERT INTO aq_events VALUES(?,?,?,?,?)", (name, NOW, tokens, key, "private"))
        self.bb.commit()

    def add_session(self, name, events, account="private", model="model", folder="sessions"):
        file = self.home / ".codex" / folder / ("rollout-" + name + ".jsonl")
        file.write_text("".join(json.dumps(event) + "\n" for event in events))
        self.native.execute("INSERT INTO threads VALUES(?,?,?,?,?)", (name, account, str(file), model, NOW//1000))
        self.native.commit()
        return file

    def event(self, total, last, at=NOW-10, plan="pro", end=END):
        return dict(type="event_msg", timestamp=datetime.fromtimestamp(at/1000, timezone.utc).isoformat(),
                    payload=dict(type="token_count",
                                 info=dict(total_token_usage=dict(total_tokens=total), last_token_usage=dict(total_tokens=last)),
                                 rate_limits=dict(limit_id="codex", plan_type=plan,
                                                  primary=dict(window_minutes=10080, resets_at=end//1000))))

    def test_account_and_window(self):
        self.add_session("other", [self.event(77, 77)], account="someone-else")
        self.add_session("archived", [self.event(7, 7)], model="codex-auto-review", folder="archived_sessions")
        self.add_session("local", [self.event(3, 3), self.event(7, 4, plan="plus"), self.event(8, 1, end=END+10000)])
        r = audit(self.home, NOW)
        self.assertEqual((r["bb_tokens"], r["bb_matched_tokens"], r["local_other_tokens"]), (12, 12, 10))
        self.assertEqual((r["before_install_tokens"], r["auto_review_tokens"]), (1, 7))
        self.assertEqual(r["excluded_or_partial"], {"unverified_steps": 2})
        self.assertNotIn("private", json.dumps(r))

    def test_reset_drift(self):
        self.add_session("shifted", [self.event(8, 8, end=END+8000), self.event(12, 4, end=END-8000)])
        result = audit(self.home, NOW)
        self.assertEqual(result["local_other_tokens"], 12)
        self.assertEqual(result["excluded_or_partial"], {})

    def test_foreign_files_and_ambiguity(self):
        file = self.add_session("bad", [self.event(500,500)])
        target = self.home / "forbidden"
        file.rename(target)
        file.symlink_to(target)
        self.add_session("escaped", [self.event(20,20)],folder="sessions/..")
        self.add_bb("unmatched", 3)
        r = audit(self.home, NOW)
        self.assertEqual(r["excluded_or_partial"]["unavailable_sessions"], 2)
        self.assertIsNone(r["local_other_tokens"])
        self.assertEqual(r["local_tokens_including_bb"], 12)
        self.add_session("unmatched", [self.event(3,3)], account="foreign")
        with self.assertRaises(ValueError):
            audit(self.home, NOW)


if __name__ == "__main__":
    unittest.main()
