import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const timeout = 8_000;
const run = promisify(execFile);

function percentage(value, scale, invert = false) {
  if (!Number.isFinite(value) || value < 0 || value > scale) return null;
  const percent = (100 * value) / scale;
  return invert ? 100 - percent : percent;
}

async function codex() {
  const child = spawn("codex", ["app-server", "--listen", "stdio://"], {
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = createInterface({ input: child.stdout });
  try {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timeout")), timeout);
      const finish = (error, value) => {
        clearTimeout(timer);
        if (error) reject(error);
        else resolve(value);
      };
      const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
      child.on("error", finish);
      child.stdin.on("error", finish);
      lines.on("close", () => finish(new Error("closed")));
      lines.on("line", (line) => {
        try {
          const message = JSON.parse(line);
          if (message.method || ![0, 1].includes(message.id)) return;
          if (!message.result) throw new Error("RPC failed");
          if (message.id === 0) {
            send({ method: "initialized" });
            send({ id: 1, method: "account/rateLimits/read" });
          } else {
            finish(null, message.result);
          }
        } catch (error) {
          finish(error);
        }
      });
      send({
        id: 0,
        method: "initialize",
        params: { clientInfo: { name: "exponential_model_allowance", version: "0.1.0" } },
      });
    });
    const buckets = result.rateLimitsByLimitId ?? { codex: result.rateLimits };
    return Object.entries(buckets).flatMap(([bucket, limits]) =>
      ["primary", "secondary"].flatMap((window) => {
        const entry = limits?.[window];
        if (entry == null) return [];
        return [{
          bucket,
          window,
          windowMinutes: entry.windowDurationMins,
          remainingPercent: percentage(entry.usedPercent, 100, true),
          resetAtUnixSeconds: entry.resetsAt,
        }];
      }),
    );
  } finally {
    lines.close();
    child.kill("SIGKILL");
  }
}

async function antigravity() {
  const { stdout } = await run("agy", ["usage", "--json"], { timeout, killSignal: "SIGKILL" });
  const result = JSON.parse(stdout);
  if (result.command?.name !== "usage") return [];
  return result.command.data.groups.flatMap(({ name, buckets }) =>
    buckets.map((bucket) => ({
      group: name,
      bucket: bucket.id,
      window: bucket.window,
      remainingPercent: percentage(bucket.remaining_fraction, 1),
      resetAt: bucket.reset_time,
    })),
  );
}

async function snapshot(read) {
  try {
    const windows = await read();
    if (windows.some(({ remainingPercent }) => remainingPercent !== null)) {
      return { status: "reported", windows };
    }
  } catch {
    return { status: "unavailable" };
  }
  return { status: "unavailable" };
}

const [codexQuota, antigravityQuota] = await Promise.all([snapshot(codex), snapshot(antigravity)]);
console.log(JSON.stringify({
  checkedAt: new Date().toISOString(),
  codex: codexQuota,
  antigravity: antigravityQuota,
}, null, 2));
