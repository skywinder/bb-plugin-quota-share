"""Build shareable archives from a fixed allowlist. Verify the extracted bytes."""
from hashlib import sha256
from pack_hermes import pack_hermes
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile
import json
import os
import subprocess
import sys

local_only = "--local" in sys.argv

root = Path(__file__).resolve().parents[1]
out = root / "release"
out.mkdir(exist_ok=True)
package = json.loads((root / "package.json").read_text())
version = package["version"]
plugin = package["name"]
artifacts = [out / "Quota-Share-demo.html"]


def archive(prefix, name, files, source=root):
    path = out / f"{prefix}-{version}.zip"
    with ZipFile(path, "w", ZIP_DEFLATED, compresslevel=9) as z:
        for src in files.split():
            item = source / src
            assert item.is_file() and not item.is_symlink()
            content = item.read_bytes()
            if src.endswith(".map"):
                value = json.loads(content)
                value["sources"] = [
                    s.replace(root.as_posix() + "/", "") for s in value["sources"]
                ]
                content = json.dumps(value, ensure_ascii=False).encode()
            if b"/Users/" in content or b"/private/tmp/" in content:
                raise RuntimeError(f"local path in {src}")
            filename = name + "/" + src if name else src
            z.writestr(filename, content)
    artifacts.append(path)
    return path


plugin_zip = archive(
    "Quota-Share", plugin,
    """package.json package-lock.json PLUGIN_OVERVIEW.md ZOD-LICENSE.txt assets/icon.svg docs/preview.png
    docs/provider-usage-settings.png docs/provider-usage-footer.png
    scripts/migrate_astra.py scripts/test_codex_audit.py docs/GUIDE.md docs/MEASUREMENT.md
    app.tsx desktop.ts rollout.ts weights.ts recovery.ts turns.ts personal.ts estimate.ts insights.ts cli.ts history.ts invite.ts distribution.ts preinstall.ts collector.ts guard.ts ledger.ts server.ts sync.ts types.ts tsconfig.json
    ui/Info.tsx ui/Distribution.tsx ui/Compact.tsx ui/ProviderUsage.ts ui/ThreadUsage.tsx ui/Dashboard.tsx ui/Hermes.tsx ui/History.tsx ui/Settings.tsx ui/Styles.tsx ui/Usage.tsx ui/TokenMix.tsx ui/format.ts ui/presence.ts
    scripts/build.mjs scripts/codex-audit.py scripts/verify-local.mjs
    dist/package.json dist/server.js dist/server.js.map dist/server.meta.json
    dist/app.js dist/app.css dist/app.meta.json"""
)
hermes_zip = out / f"Astra-Quota-Share-Hermes-{version}.zip"
hermes_zip.write_bytes(pack_hermes().read_bytes())
artifacts.append(hermes_zip)
hub_zip = None if local_only else archive(
    "Quota-Share-Hub", "",
    """hub/.dockerignore hub/Caddyfile hub/compose.https.yaml hub/compose.yaml
    hub/Dockerfile hub/README.md hub/package.json hub/cli.mjs hub/model.mjs
    hub/store.mjs hub/server.mjs hub/hermes.mjs hub/hermes-plugin.zip hub/test/hub.test.mjs"""
)
# Node resolves the real BB SDK from the development project above the test copy.
with TemporaryDirectory(dir=out) as tmp:
    with ZipFile(plugin_zip) as z:
        z.extractall(tmp)
    base = Path(tmp) / plugin
    if hub_zip:
        with ZipFile(hub_zip) as z:
            z.extractall(base)
    for side in ("app", "server"):
        meta = json.loads((base / f"dist/{side}.meta.json").read_text())
        assert meta["pluginId"] == "quota-share-peers" and meta["pluginVersion"] == version
        assert (base / f"dist/{side}.js").stat().st_size > 0
    subprocess.run([sys.executable, "-B", "scripts/test_codex_audit.py"], check=True, cwd=base)
    subprocess.run(["node", "--test", "scripts/verify-local.mjs"], check=True, cwd=base)
    if hub_zip:
        subprocess.run(["node", "--test", "scripts/verify-build.mjs"], check=True, cwd=root,
                       env=dict(os.environ, QUOTA_VERIFY_DIR=str(base)))

with (out / "SHA256SUMS").open("w") as sums:
    for p in artifacts:
        print(f"{sha256(p.read_bytes()).hexdigest()}  {p.name}", file=sums)
        print(p.name)
