# BIMLog audit remediation

Base 22578d78. Local evidence covers disposable projects only. A local result does not certify production, installed plugins or customer acceptance. Keep existing access and sessions intact. Use the [build acceptance standard](../standards/BUILD_ACCEPTANCE.md) before release.

| Ticket | Current evidence or decision | Remaining acceptance |
|---|---|---|
| BL-01 | Public by owner decision. Temporary credentials replaced per owner. | Prevent new accidental disclosures without changing visibility or sessions. |
| BL-02 | Limited directory read for active project members | Three invited roles received redacted results. Inactive, unassigned and archived access was denied in loopback HTTP tests. |
| BL-03 | HTTP verified independent approval, blocked self-review and rollback on audit failure | Independent administrator required. Reviewed records reject edits, deletion and repeated decisions. Verify subsequent revisions in the UI. |
| BL-04 | Lens deletion redirected to void, test reset restricted | Verify append-only history and maintenance compatibility. |
| BL-05 | Lens edit permission checked | Exercise all write paths across roles. |
| BL-06 | HTTP rejected unknown decisions, direct approval and self-review. Two concurrent decisions gave one success, one conflict and one audit entry | A second administrator who edited and submitted the order received 403 on approve and reject. Imports enter as drafts. |
| BL-07 | 200 concurrent allocations each for CO, T, SUB and RFI | Bulk writers share the allocation lock. Verify mixed writes and database uniqueness. |
| BL-08 | Shared sign-in counter concurrency passed | Verify multiple instances and administrator second factor rollout. |
| BL-09 | Project-code check scoped by company | HTTP verified concurrent same-company conflict, independent cross-company reuse and inactive exclusion. |
| BL-10 | USD and BOB draft rates passed, mismatches rejected | BOB activation and reopen passed in the isolated browser harness. |
| BL-11 | 5,001 synthetic issues, cursor, interruption and mismatched capture tests | Ten parallel first-page reads over 10,000 synthetic rows completed in 388 ms locally, 89,067 bytes per response and 182 MiB process RSS sampled after reading. Capture authorization and stale-version tests passed. A streamed 10,000-row snapshot completed in 1.33 s. The legacy response completed at 1,508,929,041 bytes with 386 MiB peak sampled RSS. Installed client and sustained load pending. |
| BL-12 | Parser respects storage capacity. Multipart and storage suites passed | Verify dedicated file storage and large file round trip. |
| BL-13 | Active administrator recipients | Verify notification deduplication. |
| BL-14 | Single-run lock and retry on failed delivery | Verify concurrent workers and escalation. |
| BL-15 | Route-specific parsing limits and earlier authorization | Profile images at 2 and 5 MiB passed. Larger images returned structured 413 errors. Verify plugin requests. |
| BL-16 | Synthetic restore matched all 77 fixture tables in 3.6 s. Configuration fixture was empty | Time a clean restore and verify seed roles. |
| BL-17 | Impact validation | Verify linked financial changes and reversals. |
| BL-18 | Open | Establish new-account policy without restricting existing users. |
| BL-19 | Browser verified named project selection, destination and restricted-tool filter | Verify tools and project selection by role. |
| BL-20 | Intake footer spacing adjusted | Measure at desktop and mobile widths. |
| BL-21 | Navigation links corrected | Exercise each destination in browser. |
| BL-22 | Explicit hours confirmation, draft audit and reopen tested locally | Two approvals with revised hours declined retained the original hours and permitted activation and reopen. Verify reference labels. |
| BL-23 | Import translations updated | Review Spanish errors and warnings end to end. |
| BL-24 | Open | Check headings, control names, contrast and keyboard access across routes. |
| BL-25 | Unsupported download claims removed from sidebar and features | Check remaining public copy. |
| BL-26 | Sub-trade access denied on register, single order, PDF and export in HTTP tests | Verify trade and company boundaries with synthetic roles. |
| BL-27 | Open | Validate host headers and embedded client compatibility. |
| BL-28 | Open | Run applicable CI and integration gates. |
| BL-29 | HTTP reproduced pool exhaustion, then 24 parallel requests created 24 unique numbers and local outbox events after the fix | Verify mixed imported and explicit numbers. |
| BL-30 | Activity wording, reset digest and vision corrected | Verify one-time consumption without changing real accounts. |
| BL-31 | Deferred behind critical fixes | Verify event-driven overdue workflow and cost visibility. |

Request independent re-audit against the exact resulting revision. Record unresolved findings separately from verified fixes.
