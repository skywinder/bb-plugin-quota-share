import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const local = join(homedir(), ".bb", "bin", "bb");
const cli = process.env.BB_CLI || (existsSync(local) ? local : "bb");
const result = spawnSync(cli, ["plugin", "build", "."], { stdio: "inherit" });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
