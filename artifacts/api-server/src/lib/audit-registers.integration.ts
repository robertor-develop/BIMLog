import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { projectBimtechDraft } from "./bimtech-intake-draft";
import { nextOfficialNumber } from "./official-number";

const target = new URL(process.env.PROD_DATABASE_URL ?? "postgres://invalid/invalid");
if (target.hostname !== "127.0.0.1" || target.port !== "55450" || target.pathname !== "/bimlog_bsp01_prue01")
  throw new Error("Disposable audit database required.");
const raw = JSON.parse(readFileSync(process.env.BIMLOG_FIXTURE_PACKAGE!, "utf8"));
for (const currency of ["USD", "BOB"]) {
  const pkg = structuredClone(raw);
  const baseline = pkg.modules.financialBaseline;
  pkg.modules.contract.record.currency_code = baseline.version.currency_code = currency;
  for (const rate of baseline.rateLines) rate.currency_code = currency;
  const { data } = projectBimtechDraft({}, pkg, true);
  assert.equal(data.identity.currency, currency);
  assert.equal(data.commercial.contracts[0].contractNumber, "PRUEB-001");
  assert.equal(data.scopeItems.length, 5);
  for (const item of data.scopeItems) assert.equal(item.billingHourlyRate, "35.006301");
  const revised = structuredClone(pkg);
  const node = revised.modules.executionPlan.nodes.find((row: any)=>row.node_kind === "WORK_ITEM");
  node.budget_hours = "45.2500";
  const preview = projectBimtechDraft(data, revised, false);
  assert.equal(preview.hourChanges.length, 1);
  assert.equal(preview.data.scopeItems[0].plannedHours, data.scopeItems[0].plannedHours);
  const accepted = projectBimtechDraft(data, revised, false, true);
  assert.equal(accepted.data.scopeItems[0].plannedHours, "45.25");
  assert.equal(accepted.data.scopeItems.length, 5);
  if (currency === "BOB") {
    assert.throws(() => projectBimtechDraft({ identity: { currency: "USD" } }, pkg, false), /currencies differ/);
    baseline.version.currency_code = "USD";
    assert.throws(() => projectBimtechDraft({}, pkg, true), /currencies differ/);
  }
}
console.log("USD and BOB contracts and rates, edited draft and inconsistent source rejection PASS");
const {db, pool} = await import("@workspace/db");
const { getNextAvailableNumber } = await import("./import-intelligence");
const { reserveSignIn, releaseSuccessfulSignIn } = await import("./sign-in-limit");
const account = "test-" + process.pid + "@example.invalid";
const address = "test-" + process.pid;
const allowed = await Promise.all(Array.from({length: 6}, () => reserveSignIn(account,address)));
assert.equal(allowed.filter(Boolean).length,5);
await releaseSuccessfulSignIn(account,address);
assert.equal(await reserveSignIn(account,address),true);
assert.equal(await reserveSignIn(account,address),false);
console.log("Shared sign-in counter concurrent threshold PASS");
const schema = sql.identifier("audit_" + process.pid + "_" + Date.now());
try {
  await db.execute(sql`CREATE SCHEMA ${schema}`);
  for (const [kind, name] of [["CO","change_orders"],["T","transmittals"],["SUB","submittals"],["RFI","rfis"]] as const) {
    const table = sql.identifier(name);
    await db.execute(sql`CREATE TABLE ${schema}.${table} (project_id integer, number text, unique(project_id,number))`);
    const results = await Promise.all(Array.from({length:200},()=>db.transaction(async tx => {
      await tx.execute(sql`SET LOCAL search_path TO ${schema}`);
      const number = await nextOfficialNumber(tx, 42, kind, kind === "T" || kind === "CO" ? "TEST" : undefined);
      if (kind === "RFI") {
        const proposed = await getNextAvailableNumber(42, "rfi", number, tx);
        assert.equal(proposed.isDuplicate, false);
        assert.equal(proposed.existingNumbers.length, Number(number.slice(-4)) - 1);
      }
      await tx.execute(sql`INSERT INTO ${table} VALUES (42,${number})`);
      return number;
    })));
    assert.equal(new Set(results).size, 200);
    assert.deepEqual(results.map(value=>Number(value.slice(-4))).sort((a,b)=>a-b), Array.from({length:200},(_,i)=>i+1));
    console.log(kind, "200 unique consecutive numbers PASS");
  }
} finally {
  // Leave the isolated schema to the disposable cluster lifecycle.
  await pool.end();
}
