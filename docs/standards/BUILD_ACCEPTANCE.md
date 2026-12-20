# BIMLog Build Acceptance

This standard applies to all BIMLog products, modules and integrations, including BIMLog Web, Lens Next, and the Navisworks and Revit plugins. Apply the four steps to the exact release candidate and record the evidence in the existing release record.

## 1. Build & Test

Complete the implementation and pass the required automated tests and existing build gates. Record the candidate commit or package identity, affected surfaces, and test results.

## 2. UX Review

Use Playwright, Playwright MCP, or equivalent UI automation to exercise complete affected workflows end to end. Start at the normal entry point and use the intended user role and project scope. Verify that affected buttons, menus, fields, and actions are discoverable, accessible, and functional. Verify the final result and check for visual and functional regressions in adjacent workflows. Capture representative screenshots.

For native Autodesk plugins, use appropriate desktop automation and screen recording in the supported Autodesk host. Exercise the installed candidate plugin from its normal entry point through the actual host workflow. Record the host version and installed package identity. Backend tests and embedded web checks can support this evidence. If the installed plugin cannot be tested in an applicable host, record native acceptance as **Pending**, with the missing host or other blocker and the remaining workflow.

## 3. Correct & Demonstrate

Fix issues found in review, then rerun the affected workflow and regression checks against the corrected candidate. Record a short screen tutorial showing the working workflow from the user's entry point to the confirmed outcome. Store large videos outside Git in approved storage and link to them from the release record. Check that the intended reviewers can open the links and that recordings and screenshots protect sensitive data.

## 4. Release Acceptance

Before requesting release approval through the existing procedure, provide a concise summary of the candidate identity, automated and end-to-end results, screenshots, tutorial links, and any pending issues or checks. Identify the environment and role used. Keep build evidence, independent acceptance, publication, and live or customer verification distinct. A build is complete once the developer has demonstrated that its functionality is discoverable, usable, and complete from the intended user's perspective and all applicable acceptance checks have passed.

For a backend-only build, document why visual validation, screenshots, or video are not applicable and provide evidence for the affected API, data, or integration outcomes. For a documentation-only change, follow the existing documentation acceptance checks in [QUALITY.md](../../living-brief/QUALITY.md).

Use this standard within the existing security, governance, versioning, packaging, approval, and deployment protocols. The existing [Quality requirements](../../living-brief/QUALITY.md) and [release procedures](../../living-brief/CLAUDE.md) govern their respective gates and authorities.
