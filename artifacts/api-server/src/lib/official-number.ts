import { sql } from "drizzle-orm";
import type { db } from "@workspace/db";
import { changeOrdersTable, rfisTable, submittalsTable, transmittalsTable } from "@workspace/db/schema";

type Writer = Parameters<Parameters<typeof db.transaction>[0]>[0];
const registers = { CO: changeOrdersTable, RFI: rfisTable, SUB: submittalsTable, T: transmittalsTable };

export async function lockRegister(tx: Writer, projectId: number, kind: keyof typeof registers) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${projectId}::integer, hashtext(${"register:" + kind}))`);
}

// Always call inside the transaction that writes the document. The lock survives
// until commit, so the next reader sees the insert even on separate app instances.
export async function nextOfficialNumber(tx: Writer, projectId: number,
  kind: keyof typeof registers, code?: string) {
  const table = registers[kind];
  const prefix = code === undefined ? `${kind}-` : `${kind}-${code}-`;
  await lockRegister(tx, projectId, kind);
  const result = await tx.execute(sql`
    SELECT COALESCE(max(suffix::numeric), 0) + 1 AS next
    FROM (SELECT substr(${table.number}, length(${prefix}::text)+1) AS suffix
          FROM ${table} WHERE ${table.projectId}=${projectId}
          AND starts_with(${table.number}, ${prefix})) numbered
    WHERE suffix ~ '^[0-9]{1,18}$'`);
  return prefix + String(result.rows[0].next).padStart(4, "0");
}
