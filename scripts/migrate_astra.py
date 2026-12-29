"""One-time, offline copy from disabled Astra into an unused BB Store slot."""
import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import re
import sqlite3
from tempfile import TemporaryDirectory


SOURCE = "astra-quota-share"
TARGET = "quota-share-peers"


def readonly(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"Expected a regular {path.name} file")
    return closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True))


def check_installation(root):
    with readonly(root / "bb.db") as host:
        rows = dict(host.execute("SELECT id, enabled FROM plugins WHERE id IN (?, ?)", (SOURCE, TARGET)))
    if rows.get(SOURCE) != 0:
        raise ValueError("Astra must be installed and disabled before migration")
    if TARGET in rows or os.path.lexists(root / "plugins" / TARGET):
        raise ValueError("Store installation or data already exists. Refusing to merge or overwrite")


def copy_pairing(source, stage, row):
    key = source / "secrets" / "syncKey"
    if key.parent.is_symlink() or key.is_symlink():
        raise ValueError("Expected a local device key")
    if row is None:
        if key.exists():
            raise ValueError("Astra has a device key without a Hub connection")
        return
    connection = json.loads(row[0])
    if not isinstance(connection, dict) or not all(
        isinstance(connection.get(k), str) and connection[k] for k in ("url", "member", "device")
    ) or not connection["url"].startswith("https://"):
        raise ValueError("Invalid Astra Hub connection")
    if not key.is_file() or key.stat().st_size != 43:
        raise ValueError("Missing or invalid Hub device key")
    token = key.read_bytes()
    if not re.fullmatch(rb"[A-Za-z0-9_-]{43}", token):
        raise ValueError("Invalid Hub device key")
    (stage / "secrets").mkdir(mode=0o700)
    with os.fdopen(os.open(stage / "secrets" / "syncKey", os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "wb") as f:
        f.write(token)
        f.flush()
        os.fsync(f.fileno())


def migrate(root):
    root = root.resolve(strict=True)
    plugins = root / "plugins"
    source = plugins / SOURCE
    if plugins.is_symlink() or source.is_symlink():
        raise ValueError("Expected local BB plugin directories")
    check_installation(root)
    with TemporaryDirectory(dir=plugins, prefix=".quota-share-") as tmp:
        stage = Path(tmp) / TARGET
        stage.mkdir(mode=0o700)
        database = stage / "data.db"
        database.touch(mode=0o600)
        with readonly(source / "data.db") as old, closing(sqlite3.connect(database)) as new:
            old.backup(new)
            if new.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
                raise ValueError("Ledger integrity check failed")
            events = new.execute("SELECT count(*) FROM aq_events").fetchone()[0]
            connection = new.execute("SELECT v FROM aq_state WHERE k='connection'").fetchone()
            copy_pairing(source, stage, connection)
        # Publish the complete directory together, after SQLite has closed.
        check_installation(root)
        stage.rename(plugins / TARGET)
    return events, connection is not None


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-dir", type=Path, required=True, help="BB server data directory")
    try:
        count, paired = migrate(parser.parse_args().data_dir)
    except (OSError, sqlite3.Error, ValueError) as error:
        parser.exit(1, f"Migration stopped: {error}\n")
    print(f"Copied {count} usage events. Hub pairing copied: {paired}. Keep Astra disabled.")
