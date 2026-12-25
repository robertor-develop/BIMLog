import { Router, type IRouter } from "express";
import bcrypt from "bcryptjs";
import { reservePasswordReset, reserveSignIn, releaseSuccessfulSignIn } from "../lib/sign-in-limit";
import { createHash, randomBytes } from "crypto";
const resetDigest = (token: string) => createHash("sha256").update(token).digest("hex");
import { db } from "@workspace/db";
import {
  usersTable,
  companiesTable,
  projectInvitations,
  projectMembersTable,
  filesTable,
  rfisTable,
  submittalsTable,
} from "@workspace/db/schema";
import { sendEmail, makePasswordResetEmail } from "../lib/email";
import { eq, and, sql, isNull } from "drizzle-orm";
import { RegisterBody, LoginBody } from "@workspace/api-zod";
import {
  signToken,
  signLaunchStepUpToken,
  authMiddleware, credentialVersion,
  type AuthPayload,
} from "../middlewares/auth";
import { effectiveCommercialAccessForUser } from "../lib/commercial-entitlement";
import { waitForProjectInvitationMigration } from "../lib/project-invitation-migration";
import { resolveAccessProfile } from "../lib/access-profile";
import { assertNewCompanyName } from "../lib/company-identity";
import { lockInvitation, validateInvitationAuthority, acceptLockedInvitation } from "../lib/invitation-acceptance";
import { invitationTokenHash, validateInvitationState } from "../lib/invitation-token";
import {
  invitationEmailLockKey,
  normalizeInvitationEmail,
} from "../lib/project-invitation-contract";

const router: IRouter = Router();

router.post("/auth/launch-step-up", authMiddleware, async (req, res) => {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const [user] = await db.select({ passwordHash: usersTable.passwordHash, isSuperAdmin: usersTable.isSuperAdmin }).from(usersTable).where(eq(usersTable.id, req.user!.userId)).limit(1);
  if (!user?.isSuperAdmin || !password || !(await bcrypt.compare(password, user.passwordHash))) { res.status(401).json({ code: "LAUNCH_STEP_UP_DENIED" }); return; }
  res.json({ stepUpToken: signLaunchStepUpToken(req.user!.userId), expiresInSeconds: 600 });
});

class RegistrationConflictError extends Error {}

router.post("/auth/register", async (req, res) => {
  try {
    const body = RegisterBody.parse(req.body);
    if (body.password.length < 12) {
      res.status(400).json({ error: "Password must be at least 12 characters" }); return;
    }
    const invitationToken = req.body?.invitationToken;
    const email = normalizeInvitationEmail(body.email);
    await waitForProjectInvitationMigration();
    const existing = await db
      .select()
      .from(usersTable)
      .where(sql`lower(trim(${usersTable.email})) = ${email}`)
      .limit(1);
    if (existing.length > 0) {
      res.status(409).json({ error: "Email already exists" });
      return;
    }
    const passwordHash = await bcrypt.hash(body.password, 10);
    const registered = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${invitationEmailLockKey(email)}))`,
      );
      const concurrentExisting = await tx
        .select({ id: usersTable.id })
        .from(usersTable)
        .where(sql`lower(trim(${usersTable.email})) = ${email}`)
        .limit(1);
      if (concurrentExisting.length)
        throw new RegistrationConflictError("Email already exists");
      const selectedInvitation = invitationToken ? await lockInvitation(tx, invitationToken, email) : null;
      const pending = await tx.select({id:projectInvitations.id}).from(projectInvitations)
        .where(and(sql`lower(trim(${projectInvitations.email})) = ${email}`,eq(projectInvitations.status,"pending")));
      if (!selectedInvitation && pending.length) throw new Error("INVITATION_LINK_REQUIRED");
      if (selectedInvitation) await validateInvitationAuthority(tx,selectedInvitation,email);
      const boundCompanyId = selectedInvitation?.purpose === "company_join" ? selectedInvitation.companyId : null;

      let company = boundCompanyId
        ? await tx
            .select()
            .from(companiesTable)
            .where(and(eq(companiesTable.id, boundCompanyId), isNull(companiesTable.retiredIntoCompanyId)))
            .limit(1)
        : [];
      if (!company.length) {
        if (boundCompanyId)
          throw new Error(
            "The company assigned by this invitation no longer exists.",
          );
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('bimlog:company-identity'))`);
        // A name match is never proof that a registrant belongs to that tenant.
        const existingNames = await tx.select({ name: companiesTable.name }).from(companiesTable);
        assertNewCompanyName(body.companyName, existingNames.map(row => row.name));
        const [createdCompany] = await tx
          .insert(companiesTable)
          .values({ name: body.companyName.trim() })
          .returning();
        company = [createdCompany];
      }

      const [user] = await tx
        .insert(usersTable)
        .values({
          email,
          passwordHash,
          fullName: body.fullName.trim(),
          companyId: company[0]!.id,
        })
        .returning();
      if (selectedInvitation) await acceptLockedInvitation(tx,selectedInvitation,user);
      if (!boundCompanyId) {
        await tx.execute(sql`INSERT INTO company_master_catalog_administrators(id,company_id,user_id,state,granted_by_id)
          VALUES(${randomBytes(16).toString("hex")},${company[0]!.id},${user.id},'active',${user.id})`);
      }

      return {
        user,
        company: company[0]!,
        acceptedProjectIds: selectedInvitation ? [selectedInvitation.projectId] : [],
      };
    });

    const { user, company } = registered;
    const companyName = company.name;
    const payload: AuthPayload = {
      userId: user.id,
      email: user.email,
      companyId: user.companyId,
      fullName: user.fullName,
      companyName,
      credentialVersion: credentialVersion(user.passwordHash),
    };

    const token = signToken(payload);
    const commercial = await effectiveCommercialAccessForUser(user.id);

    res.status(201).json({
      token,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        companyName,
        companyId: user.companyId,
        createdAt: user.createdAt.toISOString(),
        commercialAccess: commercial.any,
        commercialFeatures: commercial,
        acceptedProjectIds: registered.acceptedProjectIds,
      },
    });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Registration failed";
    const companyConflict = message === "COMPANY_JOIN_REQUIRED";
    res
      .status(error instanceof RegistrationConflictError || companyConflict ? 409 : 400)
      .json(companyConflict ? { code: "COMPANY_JOIN_REQUIRED", error: "Use your company invitation or contact the administrator to resolve company identity." } : {
        error: error instanceof RegistrationConflictError || /^INVITATION_[A-Z_]+$/.test(message)
          ? message : "Registration could not be completed. Check the required fields or contact support.",
      });
  }
});

// Tokens travel in POST bodies, not route/query strings or access logs.
router.post("/auth/invitations/preview",async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  try {
    await waitForProjectInvitationMigration();
    const [row]=await db.select().from(projectInvitations).where(eq(projectInvitations.tokenHash,invitationTokenHash(req.body?.token))).limit(1);
    if(!row)throw new Error("INVITATION_INVALID");
    validateInvitationState(row);
    const [company]=await db.select({name:companiesTable.name,retired:companiesTable.retiredIntoCompanyId}).from(companiesTable).where(eq(companiesTable.id,row.companyId!)).limit(1);
    if(!company || company.retired!==null)throw new Error("INVITATION_REISSUE_REQUIRED");
    res.json({email:row.email,companyName:company.name,purpose:row.purpose,projectId:row.projectId,expiresAt:row.expiresAt});
  } catch(error) {res.status(400).json({error:error instanceof Error && error.message.startsWith("INVITATION_")?error.message:"INVITATION_UNAVAILABLE"});}
});
router.post("/auth/invitations/accept",authMiddleware,async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  try {
    await waitForProjectInvitationMigration();
    const result=await db.transaction(async tx=>{
      const row=await lockInvitation(tx,req.body?.token,req.user!.email);
      const [user]=await tx.select().from(usersTable).where(eq(usersTable.id,req.user!.userId)).for("update");
      if(!user)throw new Error("INVITATION_WRONG_ACCOUNT");
      return acceptLockedInvitation(tx,row,user);
    });
    res.json(result);
  } catch(error) {res.status(409).json({error:error instanceof Error && error.message.startsWith("INVITATION_")?error.message:"INVITATION_UNAVAILABLE"});}
});

router.post("/auth/login", async (req, res) => {
  try {
    const body = LoginBody.parse(req.body);
    const email = body.email.trim().toLowerCase();
    const address = req.ip || req.socket.remoteAddress || "unknown";
    if (!await reserveSignIn(email, address)) {
      res.set("Retry-After", "60").status(429).json({ error: "Too many sign-in attempts. Try again in one minute." });
      return;
    }
    const users = await db
      .select()
      .from(usersTable)
      .where(sql`lower(trim(${usersTable.email})) = ${email}`)
      .limit(2);
    if (users.length !== 1) {
      if (users.length > 1)
        console.error(
          "[auth/login] Duplicate normalized email identities require administrator repair",
        );
      res.status(401).json({ error: "Invalid credentials" });
      return;
    }

    const user = users[0];
    const valid = await bcrypt.compare(body.password, user.passwordHash);
    if (valid) await releaseSuccessfulSignIn(email, address);
    if (!valid) {
      res.status(401).json({ error: "Invalid credentials" });
      return;
    }

    const companies = await db
      .select()
      .from(companiesTable)
      .where(eq(companiesTable.id, user.companyId))
      .limit(1);
    const companyName = companies[0]?.name || "";

    const payload: AuthPayload = {
      userId: user.id,
      email: user.email,
      companyId: user.companyId,
      fullName: user.fullName,
      companyName,
      isSuperAdmin: user.isSuperAdmin,
      credentialVersion: credentialVersion(user.passwordHash),
    };

    const token = signToken(payload);
    const commercial = await effectiveCommercialAccessForUser(user.id);

    res.json({
      token,
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        companyName,
        companyId: user.companyId,
        createdAt: user.createdAt.toISOString(),
        isSuperAdmin: user.isSuperAdmin,
        commercialAccess: commercial.any,
        commercialFeatures: commercial,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Login failed";
    res.status(400).json({ error: message });
  }
});

router.get("/auth/me", authMiddleware, async (req, res) => {
  const user = req.user!;
  const users = await db
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, user.userId))
    .limit(1);
  if (users.length === 0) {
    res.status(404).json({ error: "User not found" });
    return;
  }

  const u = users[0];
  const companies = await db
    .select()
    .from(companiesTable)
    .where(eq(companiesTable.id, u.companyId))
    .limit(1);
  const c = companies[0];
  const commercial = await effectiveCommercialAccessForUser(u.id);

  res.json({
    id: u.id,
    email: u.email,
    fullName: u.fullName,
    companyName: c?.name || "",
    companyId: u.companyId,
    createdAt: u.createdAt.toISOString(),
    jobTitle: u.jobTitle || null,
    phone: u.phone || null,
    avatarUrl: u.avatarUrl || null,
    signatureUrl: u.signatureUrl || null,
    apiToken: u.apiToken || null,
    notificationPreferences: u.notificationPreferences || null,
    isSuperAdmin: u.isSuperAdmin,
    commercialAccess: commercial.any,
    commercialFeatures: commercial,
    openai_api_key: u.openaiApiKey ? "configured" : null,
    company: c
      ? {
          id: c.id,
          name: c.name,
          website: c.website || null,
          address: c.address || null,
          phone: c.phone || null,
          companyLogoUrl: c.companyLogoUrl || null,
        }
      : null,
  });
});

router.get("/auth/access-profile", authMiddleware, async (req, res) => {
  const profile = await resolveAccessProfile(req.user!.userId);
  if (!profile) {
    res.status(401).json({ code: "AUTHORITY_INVALID" });
    return;
  }
  res.json(profile);
});

router.patch("/users/me", authMiddleware, async (req, res) => {
  try {
    const {
      fullName,
      jobTitle,
      phone,
      avatarUrl,
      signatureUrl,
      notificationPreferences,
    } = req.body;
    const userId = req.user!.userId;

    const updates: Partial<typeof usersTable.$inferInsert> = {};
    if (fullName !== undefined) updates.fullName = fullName;
    if (jobTitle !== undefined) updates.jobTitle = jobTitle;
    if (phone !== undefined) updates.phone = phone;
    if (avatarUrl !== undefined) updates.avatarUrl = avatarUrl;
    if (signatureUrl !== undefined) updates.signatureUrl = signatureUrl;
    if (notificationPreferences !== undefined)
      updates.notificationPreferences = notificationPreferences;

    await db.update(usersTable).set(updates).where(eq(usersTable.id, userId));

    const updated = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);
    const u = updated[0];
    const companies = await db
      .select()
      .from(companiesTable)
      .where(eq(companiesTable.id, u.companyId))
      .limit(1);
    const c = companies[0];

    res.json({
      id: u.id,
      email: u.email,
      fullName: u.fullName,
      companyName: c?.name || "",
      companyId: u.companyId,
      createdAt: u.createdAt.toISOString(),
      jobTitle: u.jobTitle || null,
      phone: u.phone || null,
      avatarUrl: u.avatarUrl || null,
      signatureUrl: u.signatureUrl || null,
      apiToken: u.apiToken || null,
      notificationPreferences: u.notificationPreferences || null,
      company: c
        ? {
            id: c.id,
            name: c.name,
            website: c.website || null,
            address: c.address || null,
            phone: c.phone || null,
            companyLogoUrl: c.companyLogoUrl || null,
          }
        : null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Update failed";
    res.status(400).json({ error: message });
  }
});

router.patch("/users/me/company", authMiddleware, async (req, res) => {
  try {
    const { name, website, address, phone, companyLogoUrl } = req.body;
    const userId = req.user!.userId;

    const users = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);
    if (!users.length) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    const companyId = users[0].companyId;
    const updates: Partial<typeof companiesTable.$inferInsert> = {};
    if (name !== undefined) updates.name = name;
    if (website !== undefined) updates.website = website;
    if (address !== undefined) updates.address = address;
    if (phone !== undefined) updates.phone = phone;
    if (companyLogoUrl !== undefined) updates.companyLogoUrl = companyLogoUrl;

    await db
      .update(companiesTable)
      .set(updates)
      .where(eq(companiesTable.id, companyId));

    const updated = await db
      .select()
      .from(companiesTable)
      .where(eq(companiesTable.id, companyId))
      .limit(1);
    res.json(updated[0]);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Update failed";
    res.status(400).json({ error: message });
  }
});

router.patch("/users/me/password", authMiddleware, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword) {
      res
        .status(400)
        .json({ error: "currentPassword and newPassword are required" });
      return;
    }
    if (newPassword.length < 8) {
      res
        .status(400)
        .json({ error: "New password must be at least 8 characters" });
      return;
    }

    const userId = req.user!.userId;
    const users = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.id, userId))
      .limit(1);
    if (!users.length) {
      res.status(404).json({ error: "User not found" });
      return;
    }

    const ok = await bcrypt.compare(currentPassword, users[0].passwordHash);
    if (!ok) {
      res.status(400).json({ error: "Current password is incorrect" });
      return;
    }

    const newHash = await bcrypt.hash(newPassword, 10);
    await db
      .update(usersTable)
      .set({ passwordHash: newHash })
      .where(eq(usersTable.id, userId));

    res.json({ success: true });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Password update failed";
    res.status(400).json({ error: message });
  }
});

router.post("/auth/openai-key", authMiddleware, async (req, res) => {
  res.status(410).json({
    error: "LEGACY_AI_KEY_RETIRED",
    message:
      "Use /api/v1/ai-control/provider-connections. Existing legacy values are preserved pending audited migration.",
  });
});

router.delete("/auth/openai-key", authMiddleware, async (req, res) => {
  try {
    await db
      .update(usersTable)
      .set({ openaiApiKey: null })
      .where(eq(usersTable.id, req.user!.userId));
    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: "Failed to remove OpenAI key" });
  }
});

router.post("/users/me/api-token", authMiddleware, async (req, res) => {
  try {
    const userId = req.user!.userId;
    const token = randomBytes(32).toString("hex");
    await db
      .update(usersTable)
      .set({ apiToken: token })
      .where(eq(usersTable.id, userId));
    res.json({ apiToken: token });
  } catch (error) {
    res.status(500).json({ error: "Failed to generate token" });
  }
});

router.get("/users/me/performance-score", authMiddleware, async (req, res) => {
  try {
    const userId = req.user!.userId;

    const namingComplianceResult = await db
      .select({
        total: sql<number>`count(*)`,
        passed: sql<number>`sum(case when "content_verification_result" = 'pass' then 1 else 0 end)`,
      })
      .from(filesTable)
      .where(eq(filesTable.uploadedById, userId));

    const totalFiles = Number(namingComplianceResult[0]?.total ?? 0);
    const passedFiles = Number(namingComplianceResult[0]?.passed ?? 0);
    const namingCompliance =
      totalFiles > 0 ? Math.round((passedFiles / totalFiles) * 100) : null;

    const rfiResult = await db
      .select({
        total: sql<number>`count(*)`,
        closed: sql<number>`sum(case when status = 'closed' then 1 else 0 end)`,
      })
      .from(rfisTable)
      .where(eq(rfisTable.assignedToId, userId));

    const totalRfis = Number(rfiResult[0]?.total ?? 0);
    const closedRfis = Number(rfiResult[0]?.closed ?? 0);
    const rfiCloseRate =
      totalRfis > 0 ? Math.round((closedRfis / totalRfis) * 100) : null;

    const submittalsResult = await db
      .select({
        total: sql<number>`count(*)`,
        approved: sql<number>`sum(case when status = 'approved' then 1 else 0 end)`,
      })
      .from(submittalsTable)
      .where(eq(submittalsTable.submittedById, userId));

    const totalSubmittals = Number(submittalsResult[0]?.total ?? 0);
    const approvedSubmittals = Number(submittalsResult[0]?.approved ?? 0);
    const submittalsApprovalRate =
      totalSubmittals > 0
        ? Math.round((approvedSubmittals / totalSubmittals) * 100)
        : null;

    const scores = [
      namingCompliance,
      rfiCloseRate,
      submittalsApprovalRate,
    ].filter((s) => s !== null) as number[];
    const overallScore =
      scores.length > 0
        ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
        : null;

    res.json({
      overallScore,
      namingCompliance: {
        rate: namingCompliance,
        passed: passedFiles,
        total: totalFiles,
      },
      rfiCloseRate: {
        rate: rfiCloseRate,
        closed: closedRfis,
        total: totalRfis,
      },
      submittalsApprovalRate: {
        rate: submittalsApprovalRate,
        approved: approvedSubmittals,
        total: totalSubmittals,
      },
    });
  } catch (error) {
    res.status(500).json({ error: "Failed to compute performance score" });
  }
});

// ─── POST /auth/forgot-password ──────────────────────────────────────────────
router.post("/auth/forgot-password", async (req, res) => {
  try {
    const { email: rawEmail } = req.body as { email?: string };
    if (!rawEmail) {
      res.status(400).json({ error: "Email is required" });
      return;
    }
    const email = normalizeInvitationEmail(rawEmail);
    if (!await reservePasswordReset(email, req.ip || req.socket.remoteAddress || "unknown")) {
      res.json({ message: "If an account with that email exists, a reset link has been sent." });
      return;
    }
    const matchingUsers = await db
      .select()
      .from(usersTable)
      .where(sql`lower(trim(${usersTable.email})) = ${email}`)
      .limit(2);
    if (matchingUsers.length > 1)
      console.error(
        "[auth/forgot-password] Duplicate normalized email identities require administrator repair",
      );
    const user = matchingUsers.length === 1 ? matchingUsers[0] : undefined;
    // Always respond with success to avoid email enumeration
    if (!user) {
      res.json({
        message:
          "If an account with that email exists, a reset link has been sent.",
      });
      return;
    }
    const token = randomBytes(32).toString("hex");
    const expires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
    await db
      .update(usersTable)
      .set({
        passwordResetToken: resetDigest(token),
        passwordResetExpires: expires,
      })
      .where(eq(usersTable.id, user.id));
    const resetLink = `${process.env.BIMLOG_URL || "https://bimlog.app"}/reset-password?token=${token}`;
    await sendEmail({
      to: user.email,
      subject: "Reset your BIMLog password",
      html: makePasswordResetEmail({
        lang: "en",
        recipientName: user.fullName,
        token,
      }),
    });
    res.json({
      message:
        "If an account with that email exists, a reset link has been sent.",
    });
  } catch (error) {
    res.status(500).json({ error: "Failed to process request" });
  }
});

// ─── POST /auth/reset-password ────────────────────────────────────────────────
router.post("/auth/reset-password", async (req, res) => {
  try {
    const { token, password } = req.body as {
      token?: string;
      password?: string;
    };
    if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token) || typeof password !== "string" || !password) {
      res.status(400).json({ error: "Token and password are required" });
      return;
    }
    if (password.length < 12) {
      res.status(400).json({ error: "Password must be at least 12 characters" });
      return;
    }
    const now = new Date();
    const [user] = await db
      .select()
      .from(usersTable)
      .where(eq(usersTable.passwordResetToken, resetDigest(token)))
      .limit(1);
    if (
      !user ||
      !user.passwordResetExpires ||
      user.passwordResetExpires < now
    ) {
      res.status(400).json({ error: "Invalid or expired reset token" });
      return;
    }
    const hashed = await bcrypt.hash(password, 10);
    const [changed] = await db
      .update(usersTable)
      .set({
        passwordHash: hashed,
        passwordResetToken: null,
        passwordResetExpires: null,
      })
      .where(sql`${usersTable.id} = ${user.id} and ${usersTable.passwordResetToken} = ${resetDigest(token)} and ${usersTable.passwordResetExpires} > now()`)
      .returning({ id: usersTable.id });
    if (!changed) { res.status(400).json({ error: "Invalid or expired reset token" }); return; }
    res.json({ message: "Password updated successfully" });
  } catch (error) {
    res.status(500).json({ error: "Failed to reset password" });
  }
});

export default router;
