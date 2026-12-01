import { spawnSync } from "node:child_process";

const androidDirectory = new URL("../android/", import.meta.url);
const task = "app:assembleRelease";
const windows = process.platform === "win32";
const command = windows ? "cmd.exe" : "./gradlew";
const args = windows ? ["/d", "/c", "gradlew.bat", task] : [task];
const result = spawnSync(command, args, {
  cwd: androidDirectory,
  env: { ...process.env, NODE_ENV: "production" },
  stdio: "inherit",
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
