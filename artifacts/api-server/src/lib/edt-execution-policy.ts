import { FinancialControlError } from "./financial-control-contract";

type Reader = { query(text: string, values: unknown[]): Promise<{rows: any[]}> };

// Only a marked Intake needs an immutable, matching director decision. Existing
// jobs have no marker and retain their previous execution rights.
export async function awaitingDirector(db: Reader, projectId: number, companyId: number) {
  const result = await db.query(`SELECT EXISTS(
    SELECT 1 FROM job_intakes i
    WHERE i.project_id=$1 AND i.company_id=$2 AND i.status='activated'
      AND i.activation_summary->'directorApprovalRequired'='true'::jsonb
      AND NOT EXISTS (
        SELECT 1 FROM job_activation_requests r
        JOIN job_activation_decisions d ON d.request_id=r.id
          AND d.project_id=r.project_id AND d.company_id=r.company_id
          AND d.request_fingerprint=r.request_fingerprint
        WHERE r.intake_id=i.id AND r.project_id=i.project_id AND r.company_id=i.company_id
          AND r.state='approved' AND d.outcome='approved' AND d.eligible_role='OPERATIONS_DIRECTOR'
      )
  ) AS pending`, [projectId, companyId]);
  return result.rows[0].pending === true;
}

export function requireExecutionApproval(pending: boolean) {
  if (pending) throw new FinancialControlError(409, "EDT_DIRECTOR_APPROVAL_PENDING",
    "Planning is available. An Operations Director must approve the EDT before execution.");
}
