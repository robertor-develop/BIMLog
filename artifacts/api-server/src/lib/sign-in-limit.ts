import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

// Share the existing expiring counter store across instances, with a distinct
// namespace and no raw email addresses or IPs in the keys.
const key = (type: string, value: string) =>
  "sign-in:" + type + ":" + createHash("sha256").update(value).digest("hex");

export async function reserveSignIn(email: string, ip: string) {
  return reserveBuckets([key("account", email), key("address", ip)], [5, 60]);
}

export async function reservePasswordReset(email: string, ip: string) {
  // One email per minute per recipient. Do not consume a sign-in reservation.
  return reserveBuckets([key("reset-address", ip), key("reset-recipient", email)], [30, 1]);
}

async function reserveBuckets(keys: [string, string], limits: [number, number]) {
  return db.transaction(async tx => {
    for (const [index, bucket] of keys.entries()) {
      const result = await tx.execute(sql`
        INSERT INTO team_resource_mutation_rate_limits AS counter
          (bucket_key,window_started_at,request_count,expires_at)
        VALUES (${bucket},now(),1,now()+interval '60 seconds')
        ON CONFLICT (bucket_key) DO UPDATE SET
          request_count = CASE WHEN counter.expires_at <= now() THEN 1 ELSE counter.request_count + 1 END,
          window_started_at = CASE WHEN counter.expires_at <= now() THEN now() ELSE counter.window_started_at END,
          expires_at = CASE WHEN counter.expires_at <= now() THEN now()+interval '60 seconds' ELSE counter.expires_at END
        WHERE counter.expires_at <= now() OR counter.request_count < ${limits[index]}
        RETURNING bucket_key`);
      if (!result.rows.length) return false;
    }
    await tx.execute(sql`DELETE FROM team_resource_mutation_rate_limits WHERE bucket_key IN
      (SELECT bucket_key FROM team_resource_mutation_rate_limits WHERE expires_at<=now()
       AND bucket_key LIKE 'sign-in:%' ORDER BY bucket_key LIMIT 10 FOR UPDATE SKIP LOCKED)`);
    return true;
  });
}

export async function releaseSuccessfulSignIn(email: string, ip: string) {
  await db.transaction(async tx => {
    for (const bucket of [key("account", email), key("address", ip)]) {
      const row = await tx.execute(sql`SELECT request_count FROM team_resource_mutation_rate_limits
        WHERE bucket_key=${bucket} FOR UPDATE`);
      if (row.rows[0]?.request_count === 1) {
        await tx.execute(sql`DELETE FROM team_resource_mutation_rate_limits WHERE bucket_key=${bucket}`);
      } else if (row.rows.length) {
        await tx.execute(sql`UPDATE team_resource_mutation_rate_limits SET request_count=request_count-1 WHERE bucket_key=${bucket}`);
      }
    }
  });
}
