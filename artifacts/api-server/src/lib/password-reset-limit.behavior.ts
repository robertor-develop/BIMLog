import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const target = new URL(process.env.GITHUB_ACTIONS === "true" ? "postgresql://postgres@127.0.0.1:55439/bimlog_p147_fixture" : process.env.PROD_DATABASE_URL ?? "postgres://invalid/invalid");
if (target.hostname !== "127.0.0.1" || target.port !== "55439" || target.pathname !== "/bimlog_p147_fixture") {
  throw new Error("Use the disposable local P147 database");
}
const schema = "reset_test_" + randomUUID().replaceAll("-", "");
target.searchParams.set("options", "-c search_path=" + schema);
process.env.DATABASE_URL = process.env.PROD_DATABASE_URL = target.toString();
const { pool } = await import("@workspace/db");
const { reservePasswordReset, reserveSignIn } = await import("./sign-in-limit");
await pool.query("CREATE SCHEMA " + schema);
try {
  await pool.query("CREATE TABLE " + schema + ".team_resource_mutation_rate_limits (bucket_key text PRIMARY KEY, window_started_at timestamptz, request_count integer, expires_at timestamptz)");
  const email = "fixture@example.test";
  const results = await Promise.all(Array.from({length: 8}, (_, i) => reservePasswordReset(email, "fixture-" + i)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(await reserveSignIn(email, "fixture-0"), true);
  for (let i = 0; i < 30; ++i) assert.equal(await reservePasswordReset(i + "@example.test", "shared"), true);
  assert.equal(await reservePasswordReset("other@example.test", "shared"), false);
  await pool.query("UPDATE " + schema + ".team_resource_mutation_rate_limits SET expires_at=now()-interval '1 minute'");
  assert.equal(await reservePasswordReset(email, "shared"), true);
  console.log("PASS reset concurrency, address limit, isolated sign-in and expiry");
} finally {
  await pool.query("DROP SCHEMA " + schema + " CASCADE");
  await pool.end();
}
