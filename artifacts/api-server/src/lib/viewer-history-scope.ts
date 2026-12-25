import { pool } from "@workspace/db";

// The project owner sees the full ledger. Guests see only their own view events.
export async function ownsViewerHistory(projectId: number, userId: number) {
  const result = await pool.query(`SELECT 1 FROM projects p JOIN users creator ON creator.id=p.created_by_id
    JOIN users viewer ON viewer.id=$2 WHERE p.id=$1 AND viewer.company_id=COALESCE(
      (SELECT company_id FROM project_company_binding_versions WHERE project_id=p.id ORDER BY version DESC LIMIT 1),
      creator.company_id)`,[projectId,userId]);
  return result.rows.length > 0;
}
