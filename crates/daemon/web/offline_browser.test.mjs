import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("./offline_browser.mjs", import.meta.url));

test("offline browser verification reports an explicit unavailable result without Chrome", () => {
  const result = spawnSync(
    process.execPath,
    [SCRIPT, "--chrome", path.join("/nonexistent", "chrome-for-offline-test")],
    { encoding: "utf8", timeout: 5_000 },
  );
  assert.equal(result.status, 77);
  const output = JSON.parse(result.stdout.trim());
  assert.equal(output.available, false);
  assert.match(output.reason, /browser unavailable/i);
  assert.equal(result.stderr, "");
});

test("offline browser verification documents its release command usage", () => {
  const result = spawnSync(process.execPath, [SCRIPT, "--help"], {
    encoding: "utf8",
    timeout: 5_000,
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /Usage: node offline_browser\.mjs/);
  assert.match(result.stdout, /--binary PATH/);
  assert.match(result.stdout, /service-unavailable/);
});
