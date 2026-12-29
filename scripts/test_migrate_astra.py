import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from contextlib import closing
from migrate_astra import migrate, SOURCE, TARGET


class Migration(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.source = self.root / "plugins" / SOURCE
        self.target = self.source.parent / TARGET
        self.source.mkdir(parents=True)
        self.host = sqlite3.connect(self.root / "bb.db", isolation_level=None)
        self.addCleanup(self.host.close)
        self.host.execute("CREATE TABLE plugins(id, enabled)")
        self.host.execute("INSERT INTO plugins VALUES (?,0)", (SOURCE,))
        self.db = sqlite3.connect(self.source / "data.db", isolation_level=None)
        self.addCleanup(self.db.close)
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE aq_events(id, tokens);
            INSERT INTO aq_events VALUES ('event', 57);
            CREATE TABLE aq_state(k,v);
            INSERT INTO aq_state VALUES ('display','{}'),('sub:example','{"policy":{"personal":35}}');
            CREATE TABLE aq_pending(k, pool, body);
            INSERT INTO aq_pending VALUES ('a','pool','{}');
        """)

    def pair(self):
        connection = dict(url="https://example.invalid", member="me", device="bb", reportsEnabled=True)
        self.db.execute("INSERT INTO aq_state VALUES ('connection',?)", (json.dumps(connection),))
        self.key = self.source / "secrets" / "syncKey"
        self.key.parent.mkdir()
        self.key.write_bytes(b"x" * 43)

    def test_pairing_and_wal(self):
        self.pair()
        self.assertEqual(migrate(self.root), (1, True))
        with closing(sqlite3.connect(self.target / "data.db")) as copy:
            self.assertEqual(list(copy.iterdump()), list(self.db.iterdump()))
        key = self.target / "secrets" / "syncKey"
        self.assertEqual(key.read_bytes(), self.key.read_bytes())
        for p in (self.target, self.target / "data.db", key.parent, key):
            self.assertEqual(p.stat().st_mode & 0o077, 0)
        with self.assertRaises(ValueError):
            migrate(self.root)
        self.assertEqual(key.read_bytes(), self.key.read_bytes())

    def test_unpaired(self):
        self.assertEqual(migrate(self.root), (1, False))
        self.assertFalse((self.target / "secrets").exists())

    def test_invalid_key(self):
        self.pair()
        self.key.write_bytes(b"x")
        with self.assertRaises(ValueError):
            migrate(self.root)
        self.assertEqual(list(self.source.parent.iterdir()), [self.source])
        self.key.unlink()
        with self.assertRaises(ValueError):
            migrate(self.root)
        self.assertFalse(self.target.exists())

    def test_registered_or_active(self):
        self.host.execute("UPDATE plugins SET enabled=1")
        with self.assertRaises(ValueError):
            migrate(self.root)
        self.host.execute("UPDATE plugins SET enabled=0")
        self.host.execute("INSERT INTO plugins VALUES (?,0)", (TARGET,))
        with self.assertRaises(ValueError):
            migrate(self.root)
        self.assertFalse(self.target.exists())

    def test_existing_data(self):
        self.target.mkdir()
        (self.target / "data.db").write_bytes(b"existing")
        with self.assertRaises(ValueError):
            migrate(self.root)
        self.assertEqual((self.target / "data.db").read_bytes(), b"existing")


if __name__ == "__main__":
    unittest.main()
