import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const databaseId = "da06585e-d2c6-42ee-b2cc-4e2f125be900";
const script = fileURLToPath(new URL("./backfill-intraday.ts", import.meta.url));
const tsx = fileURLToPath(new URL("./node_modules/tsx/dist/cli.mjs", import.meta.url));

function runBackfill(options: { apply?: boolean; tokenResult?: unknown; account?: boolean } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "backfill-cli-test-"));
  try {
    // Stub the remote boundaries, not the backfill implementation. Never contact Fitbit or D1.
    writeFileSync(
      join(dir, "pnpm"),
      `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(process.env.CALLS, JSON.stringify(args) + "\\n");
if (args.includes("--sql")) {
  console.log(process.env.TOKEN_RESULT);
} else {
  const path = args[args.indexOf("--batch") + 1].slice(1);
  fs.writeFileSync(process.env.BATCH_CAPTURE, JSON.stringify({
    batch: JSON.parse(fs.readFileSync(path, "utf8")),
    mode: fs.statSync(path).mode & 0o777,
    path,
  }));
}
`,
      { mode: 0o700 },
    );
    writeFileSync(
      join(dir, "curl"),
      `#!/usr/bin/env node
if (!process.argv.includes("Authorization: Bearer synthetic-access-token")) process.exit(1);
console.log(JSON.stringify({ "activities-heart-intraday": { dataset: [
  {time:"19:59:00",value:60}, {time:"20:00:00",value:70}, {time:"20:01:00",value:71}
] }}));
`,
      { mode: 0o700 },
    );
    const callsPath = join(dir, "calls.jsonl");
    const batchPath = join(dir, "captured.json");
    const res = spawnSync(
      process.execPath,
      [
        tsx,
        script,
        "--date",
        "2026-04-19",
        "--from",
        "20:00",
        ...(options.apply ? ["--apply"] : []),
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${dir}:${process.env.PATH}`,
          CLOUDFLARE_ACCOUNT_ID: options.account === false ? "" : "synthetic-account",
          CALLS: callsPath,
          BATCH_CAPTURE: batchPath,
          TOKEN_RESULT: JSON.stringify(
            options.tokenResult ?? [
              {
                success: true,
                results: {
                  // Exercise cf raw's column/row shape, including non-positional column lookup.
                  columns: ["expires_at", "access_token"],
                  rows: [["2099-01-01T00:00:00Z", "synthetic-access-token"]],
                },
              },
            ],
          ),
        },
      },
    );
    const calls =
      options.account === false
        ? []
        : readFileSync(callsPath, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line));
    const capture = options.apply
      ? (JSON.parse(readFileSync(batchPath, "utf8")) as {
          batch: { sql: string }[];
          mode: number;
          path: string;
        })
      : undefined;
    if (capture) {
      assert.throws(() => readFileSync(capture.path), { code: "ENOENT" });
    }
    return { res, calls, capture };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const expectedSql =
  "INSERT OR IGNORE INTO vitals (timestamp, metric_type, value) VALUES\n" +
  "('2026-04-19T11:00:00.000Z','heart_rate',70),\n" +
  "('2026-04-19T11:01:00.000Z','heart_rate',71);\n";

test("dry-run reads cf raw's token columns and emits SQL without a D1 write", () => {
  const { res, calls } = runBackfill();
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, expectedSql);
  assert.deepEqual(calls, [
    [
      "exec",
      "cf",
      "d1",
      "raw",
      databaseId,
      "--sql",
      "SELECT access_token, expires_at FROM auth_tokens LIMIT 1;",
    ],
  ]);
});

test("apply sends an explicit-ID cf raw JSON batch, then removes the protected file", () => {
  const { res, calls, capture } = runBackfill({ apply: true });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].slice(0, 6), ["exec", "cf", "d1", "raw", databaseId, "--batch"]);
  assert.ok(calls[1][6].startsWith("@"));
  assert.equal(capture?.mode, 0o600);
  assert.deepEqual(capture?.batch, [{ sql: expectedSql }]);
});

test("missing account fails before any command runs", () => {
  const { res, calls } = runBackfill({ account: false });
  assert.equal(res.status, 1);
  assert.match(res.stderr, /CLOUDFLARE_ACCOUNT_ID is required/);
  assert.deepEqual(calls, []);
});

test("unsuccessful or malformed cf token results do not fetch or write", () => {
  for (const tokenResult of [
    [{ success: false }],
    [{ success: true, results: { columns: ["wrong"], rows: [["bad"]] } }],
    [{ success: true, results: { columns: ["access_token", "expires_at"], rows: [] } }],
  ]) {
    const { res, calls } = runBackfill({ tokenResult });
    assert.equal(res.status, 1);
    assert.equal(calls.length, 1);
    assert.match(res.stderr, /unsuccessful result|invalid token columns|no row/);
  }
});
