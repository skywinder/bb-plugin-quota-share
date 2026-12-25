import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const local = join(homedir(), ".bb", "bin", "bb");
const cli = process.env.BB_CLI || (existsSync(local) ? local : "bb");
for (const args of [
  ["plugin", "types", "--check", "."],
  ["plugin", "build", "."],
]) {
  const r = spawnSync(cli, args, { stdio: "inherit" });
  if (r.error) throw r.error;
  if (r.status !== 0) process.exit(r.status ?? 1);
}
