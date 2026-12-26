"""Create the private Hub download from the same allowlist as the release."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED, ZipInfo

root = Path(__file__).resolve().parents[1]


def pack_hermes():
    target = root / "hub" / "hermes-plugin.zip"
    with ZipFile(target, "w") as archive:
        for name in ("plugin.yaml", "__init__.py", "telemetry.py", "connect.py", "README.md"):
            path = root / "hermes" / "astra-quota-share" / name
            if path.is_symlink() or not path.is_file():
                raise ValueError(name)
            content = path.read_bytes()
            if b"/Users/" in content or b"/private/tmp/" in content:
                raise ValueError(name)
            if name.endswith(".py"):
                compile(content, name, "exec")
            archive.writestr(ZipInfo("astra-quota-share/" + name), content, compress_type=ZIP_DEFLATED)
    return target


if __name__ == "__main__":
    print(pack_hermes().name)
