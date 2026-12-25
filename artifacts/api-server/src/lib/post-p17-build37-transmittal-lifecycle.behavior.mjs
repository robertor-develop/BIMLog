import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const api = await readFile(new URL("../routes/transmittals.ts", import.meta.url), "utf8");
const checks = [
  ["new records begin as drafts", /status: "draft"/],
  ["send requires write permission", /transmittalId\/send", authMiddleware, requirePermission\("admin", "write"\)/],
  ["send binds current project record", /send[\s\S]*eq\(transmittalsTable\.id, txId\), eq\(transmittalsTable\.projectId, projectId\)/],
  ["send records truthful state and timestamp", /status: deliveryStatus, sentAt, updatedAt: new Date\(\)/],
  ["delivery failure remains distinct from retained evidence", /retained: true, deliveryStatus, deliveryResults/],
  ["send creates truthful audit history", /actionType: deliveryStatus === "sent" \? "send" : "delivery_failed", entityType: "transmittal"/],
  ["acknowledge requires recipient or writer", /acknowledge", authMiddleware, requireProjectMember\(\)[\s\S]*getRolesByPermission\("admin","write"\)[\s\S]*if \(!own && !canWrite\)[\s\S]*if \(!recipient\)/],
  ["acknowledge is project scoped", /acknowledge", authMiddleware[\s\S]*const target = and\(eq\(transmittalsTable\.id, txId\), eq\(transmittalsTable\.projectId, projectId\)\)[\s\S]*status: "acknowledged", acknowledgedAt: now[\s\S]*\.where\(target\)/],
  ["delete is reason-bearing soft deletion", /set\(\{ deletedAt: new Date\(\), deleteReason: reason \}\)/],
  ["delete is audited", /actionType: "delete", entityType: "transmittal"[\s\S]*JSON\.stringify\(\{ reason, number: existing\.number, title: existing\.title \}\)/],
];
for (const [label, pattern] of checks) assert.match(api, pattern, label);
console.log(`PASS post-P17 Build 37 Transmittal lifecycle (${checks.length} checks)`);
