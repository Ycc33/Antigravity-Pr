import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const EXTRA_PATHS = [
  "/opt/homebrew/bin",
  "/usr/local/bin",
  "/usr/bin",
  "/bin",
  "/usr/sbin",
  "/sbin",
];

/** Build an env object with Homebrew and standard macOS binary paths prepended. */
export function buildExecEnv() {
  const existing = (process.env.PATH || "").split(":").filter(Boolean);
  const merged = [...EXTRA_PATHS];
  for (const p of existing) {
    if (!merged.includes(p)) merged.push(p);
  }
  return {
    ...process.env,
    PATH: merged.join(":"),
  };
}

/** Run a subprocess cleanly without shell interpolation and capture stdout/stderr. */
export function runCmd(command, args, options = {}) {
  const { input = null, timeoutMs = 30000, extraEnv = null } = options;
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: extraEnv ? { ...buildExecEnv(), ...extraEnv } : buildExecEnv(),
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let settled = false;

    const timer = timeoutMs > 0
      ? setTimeout(() => {
          if (!settled) {
            settled = true;
            child.kill("SIGKILL");
            reject(new Error(`Command timed out after ${timeoutMs}ms: ${command} ${args.join(" ")}`));
          }
        }, timeoutMs)
      : null;

    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(err);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const stdout = Buffer.concat(stdoutChunks).toString("utf8");
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (code !== 0) {
        const msg = stderr.trim() || stdout.trim() || `exit code ${code}`;
        const err = new Error(`${command} failed (${code}): ${msg}`);
        err.code = code;
        err.stderr = stderr;
        err.stdout = stdout;
        reject(err);
        return;
      }
      resolve({ stdout, stderr });
    });

    if (input !== null && input !== undefined) {
      child.stdin.write(String(input), "utf8");
    }
    child.stdin.end();
  });
}

/** Atomically write JSON data to targetPath via temp file + rename. */
export function writeJsonAtomic(targetPath, data) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = path.join(dir, `.tmp.${process.pid}.${Date.now()}.json`);
  const content = JSON.stringify(data, null, 2) + "\n";
  fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmpPath, targetPath);
}

/** Parse `--data-dir=...` from argv or fall back to plugin_data directory. */
export function resolveDataDir(argv = process.argv.slice(2)) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith("--data-dir=")) {
      const val = arg.slice("--data-dir=".length).trim();
      if (val) return val;
    } else if (arg === "--data-dir" && argv[i + 1]) {
      return argv[i + 1].trim();
    }
  }
  return path.join(os.homedir(), ".gemini", "antigravity", "plugin_data", "agy-pr-review");
}

/** Copy plain text into macOS system pasteboard via /usr/bin/pbcopy. */
export async function copyToClipboard(text) {
  await runCmd("/usr/bin/pbcopy", [], { input: text, timeoutMs: 5000 });
}
