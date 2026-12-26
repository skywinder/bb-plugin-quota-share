"""Pair a Hermes profile to Quota Share using a private prompt."""

import argparse
import getpass
import os
from pathlib import Path
import sys
from urllib.error import HTTPError
import warnings

from telemetry import Outbox, parse_invite


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", type=Path,
                        default=Path(os.environ.get("HERMES_HOME") or Path.home() / ".hermes"))
    parser.add_argument("action", choices=("connect", "status", "flush", "disconnect"), nargs="?", default="connect")
    parser.add_argument("--discard-pending", action="store_true")
    args = parser.parse_args()
    outbox = Outbox(args.home)
    if args.action == "connect":
        with warnings.catch_warnings():
            warnings.simplefilter("error", getpass.GetPassWarning)
            invite = getpass.getpass("Private Hermes invite URL: ")
        origin, code = parse_invite(invite)
        print(f"Share provider, model, timestamps and token counts with {origin}.")
        if input("Connect this Hermes profile? [y/N] ").strip().lower() != "y":
            return
        print("Connected as " + outbox.connect(origin, code))
    elif args.action == "status":
        seat, queued = outbox.status()
        print(f"{seat['name']} · {seat['origin']}" if seat else "No active pairing")
        if seat and seat["revoked"]:
            print("Access revoked. Capture and upload stopped.")
        print(f"Queued usage events: {queued}")
    elif args.action == "flush":
        seat, _ = outbox.status()
        if not seat:
            raise ValueError("Connect this Hermes profile first.")
        sent = 0
        while True:
            size = outbox.flush_batch()
            sent += size
            if size < 100:
                break
        current, _ = outbox.status()
        if current and current["revoked"]:
            raise ValueError("Access revoked. Pending events retained.")
        print(f"Hub confirmed {sent} usage events.")
    else:
        outbox.disconnect(args.discard_pending)
        print("Local Hermes profile disconnected.")


if __name__ == "__main__":
    try:
        main()
    except getpass.GetPassWarning:
        sys.exit("Run connect in an interactive terminal with hidden input.")
    except HTTPError as error:
        sys.exit(f"Hub returned HTTP {error.code}. Check the link or pairing and try again.")
    except ValueError as error:
        sys.exit(str(error))
    except (EOFError, KeyboardInterrupt):
        sys.exit("Connection cancelled.")
    except Exception as error:
        sys.exit(f"Quota Share failed ({type(error).__name__}).")
