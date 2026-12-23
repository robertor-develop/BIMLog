import { activityLogTable } from "@workspace/db/schema";
import { and, inArray, or, sql } from "drizzle-orm";

export function visibleActivity(memberships: ReadonlyArray<{ projectId: number; role: string | undefined }>) {
  const permitted = memberships.filter(m => m.role && m.role !== "sub_trade").map(m => m.projectId);
  return and(inArray(activityLogTable.projectId, memberships.map(m => m.projectId)),
    or(sql`${activityLogTable.entityType} IS DISTINCT FROM 'change_order' AND coalesce(${activityLogTable.details}, '') !~* 'change[ _-]?order'`, inArray(activityLogTable.projectId, permitted)));
}
