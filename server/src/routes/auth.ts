import { Router, Request, Response } from "express";
import bcrypt from "bcryptjs";
import { rateLimit, ipKeyGenerator } from "express-rate-limit";
import { AuditAction, AuditSeverity } from "@prisma/client";
import { prisma } from "../lib/prisma";
import { authenticateToken, AuthRequest } from "../middleware/auth";
import { createAuditLog } from "../lib/audit";
import { validateEnrollProTeacherCredentials } from "../lib/enrollproClient";
import { departedAccountNotice } from "../lib/departureLogin";
import { isWithinTeacherOfflineGrace } from "../lib/teacherOfflineGrace";
import { getCachedEnrollProTeachers } from "../lib/syncCache";
import { triggerImmediateSync } from "../lib/syncCoordinator";
import { logger } from "../lib/logger";
import { maskId, maskEmail } from "../lib/redact";
import { validate } from "../middleware/validate";
import { loginSchema } from "../schemas/auth";
import { getSecurityPolicy } from "../lib/securityPolicy";
import {
  signAccessToken,
  generateRefreshTokenPair,
  REFRESH_COOKIE_OPTIONS,
  ACCESS_COOKIE_OPTIONS,
  hashToken,
} from "../lib/tokens";

const router = Router();

// One message for every credential failure. It stays neutral about account
// status: an unauthenticated caller must not learn whether the identifier
// exists, is closed, or simply has the wrong password. Closed accounts get the
// specific ACCOUNT_DEPARTED notice only after the password is proven.
const INVALID_CREDENTIALS_MESSAGE =
  "Invalid employee ID or password. If you recently changed your password, " +
  "use the new one. Contact the school administrator if you need help.";

// Rate limiter for login endpoint — prevents brute-force attacks
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  limit: () => getSecurityPolicy().maxLoginAttempts, // configurable in System Settings
  skipSuccessfulRequests: true, // only count failed attempts
  keyGenerator: (req) => {
    const identifier = req.body?.email || req.body?.username || "unknown";
    return `login:${ipKeyGenerator(req.ip || "127.0.0.1")}:${identifier}`;
  },
  message: { message: "Too many login attempts. Please try again in 15 minutes." },
  standardHeaders: "draft-8",
  legacyHeaders: false,
});

// Login route (rate-limited to prevent brute-force)
router.post("/login", loginLimiter, validate(loginSchema), async (req: Request, res: Response): Promise<void> => {
  try {
    const { password } = req.body;
    let email = req.body.email;
    const ipAddress = req.ip || req.socket.remoteAddress;

    if (!email || !password) {
      res.status(400).json({ message: "Email and password are required" });
      return;
    }

    email = email.trim();

    let user = null;
    let isValidPassword = false;
    let epAuthResult = null;
    let isEpServiceReachable = false;
    let authMode: "online" | "offline-grace" | "break-glass" | "enrollpro-restricted" = "online";

    // 1. Check local database first (instantly authenticates Developer & local accounts without EnrollPro rejection)
    let localUser = null;
    if (!email.includes('@')) {
      const teacher = await prisma.teacher.findUnique({
        where: { employeeId: email },
        include: { user: true },
      });
      localUser = teacher?.user ?? (await prisma.user.findUnique({ where: { username: email } }));
    }
    if (!localUser) {
      localUser = await prisma.user.findFirst({
        where: { OR: [{ email }, { username: email }] },
      });
    }

    let localMatch = false;
    if (localUser) {
      localMatch = await bcrypt.compare(password, localUser.password);
      // EnrollPro is the password SSOT for teachers. A local teacher hash is only
      // a break-glass cache (ALLOW_LOCAL_TEACHER_FALLBACK) and is never accepted
      // as the primary credential. ADMIN/REGISTRAR accounts remain SMART-local.
      if (localMatch && localUser.role !== "TEACHER") {
        user = localUser;
        isValidPassword = true;
        logger.info(`[Auth] Authenticated local user "${maskId(user.username)}".`);
      }
    }

    // 1a. Closed teacher account. The password must have been verified by
    // EnrollPro at least once before we name the departure; a synced account
    // still carries a bootstrap password it never proved ownership of.
    if (localUser && localMatch && localUser.role === "TEACHER" && localUser.lastEnrollProAuthAt) {
      const departureNotice = departedAccountNotice(localUser);
      if (departureNotice) {
        await createAuditLog(
          AuditAction.LOGIN,
          {
            id: localUser.id,
            username: localUser.username,
            firstName: localUser.firstName,
            lastName: localUser.lastName,
            role: localUser.role,
          },
          `Login blocked: ${localUser.username} (departed ${departureNotice.effectiveDate})`,
          "Auth",
          `Login attempt blocked — account closed due to ${departureNotice.reason} effective ${departureNotice.effectiveDate}`,
          ipAddress,
          AuditSeverity.WARNING,
          localUser.id,
          { code: departureNotice.code, reason: departureNotice.reason, effectiveDate: departureNotice.effectiveDate },
          "failure",
        );
        res.status(403).json(departureNotice);
        return;
      }
    }

    // 1b. Faculty gate for locally-authenticated teachers (5-min staleness closer)
    if (user && isValidPassword && user.role === 'TEACHER') {
      try {
        const epFaculty = await getCachedEnrollProTeachers(false, false);
        const employeeId = user.username;
        if (epFaculty.length > 0 && !epFaculty.some((t) => String(t.employeeId ?? '').trim() === employeeId)) {
          await createAuditLog(
            AuditAction.LOGIN,
            { id: user.id, firstName: user.firstName, lastName: user.lastName, role: user.role },
            `Login blocked: ${user.username} (not in EnrollPro faculty)`,
            'Auth',
            `Login attempt blocked — teacher not enrolled in EnrollPro for current school year`,
            ipAddress,
            AuditSeverity.WARNING,
            undefined,
            undefined,
            "failure"
          );
          res.status(401).json({ message: 'Account is not enrolled in EnrollPro for the current school year' });
          return;
        }
      } catch {
        // EP unreachable — fall back to local status check only
        logger.warn('[Auth] EP faculty list unreachable during login gate — falling back to local status');
      }
    }

    // 2. If not matched locally, try live EnrollPro authentication (EnrollPro is SSOT for live school accounts)
    if (!user || !isValidPassword) {
      try {
        epAuthResult = await validateEnrollProTeacherCredentials(email, password);
        isEpServiceReachable = epAuthResult.isReachable;
      } catch (epErr: any) {
        logger.warn(`[Auth] EnrollPro auth service unreachable for "${maskEmail(email)}":`, epErr.message);
        isEpServiceReachable = false;
      }

      if (isEpServiceReachable && epAuthResult?.user) {
        const epUser = epAuthResult.user;
        const hashedPassword = await bcrypt.hash(password, 10);
        const empId = String(epUser.employeeId ?? epUser.accountName ?? email).trim();
        const userEmail = epUser.email ?? (email.includes('@') ? email : `${empId}@deped.gov.ph`);

        const rolesList: string[] = Array.isArray(epUser.roles) ? epUser.roles : [epUser.role].filter(Boolean);
        const isAdminRole = rolesList.some((r) => ['ADMIN', 'SYSTEM_ADMIN', 'SUPER_ADMIN'].includes(String(r).toUpperCase()));
        const isRegistrarRole = rolesList.some((r) => ['REGISTRAR', 'HEAD_REGISTRAR', 'SCHOOL_REGISTRAR', 'REGISTRATION_OFFICER'].includes(String(r).toUpperCase()));
        const assignedRole = isAdminRole ? 'ADMIN' : (isRegistrarRole ? 'REGISTRAR' : 'TEACHER');

        // Faculty gate: a TEACHER must be in the EnrollPro faculty roster.
        // The roster is a second source, not the credential proof. Only a
        // non-empty roster that omits this employee is authoritative; an empty
        // or unavailable roster must not lock out an existing active teacher
        // (that made login fail whenever the integration feed was degraded).
        const requiresFacultyCheck = assignedRole === 'TEACHER';
        let facultyRosterChecked = false;
        let isFacultyMember = true;
        if (requiresFacultyCheck) {
          try {
            const epFaculty = await getCachedEnrollProTeachers(false, false);
            if (epFaculty.length > 0) {
              facultyRosterChecked = true;
              isFacultyMember = epFaculty.some((t) => String(t.employeeId ?? '').trim() === empId);
            } else {
              logger.warn(
                '[Auth] EnrollPro faculty roster is empty — deferring membership decision to the sync/prune engine for existing accounts.',
              );
            }
          } catch (err: any) {
            logger.warn(
              `[Auth] EnrollPro faculty roster unavailable — deferring membership decision to the sync/prune engine for existing accounts: ${err.message}`,
            );
          }
        }

        // Find local user by username or email
        const existingUser = await prisma.user.findFirst({
          where: { OR: [{ username: empId }, { email: userEmail }, { email }] },
        });

        if (!existingUser) {
          if (requiresFacultyCheck && (!facultyRosterChecked || !isFacultyMember)) {
            // A brand-new account needs positive proof of faculty membership;
            // an empty/unavailable roster is not proof either way.
            if (!facultyRosterChecked) {
              res.status(503).json({
                message: 'Could not verify your EnrollPro faculty membership right now. Please try again shortly.',
              });
              return;
            }
            res.status(401).json({
              message: 'Authenticated on EnrollPro but not a current faculty member. Contact your school administrator.',
            });
            return;
          }
          user = await prisma.user.create({
            data: {
              username: empId,
              email: userEmail,
              password: hashedPassword,
              role: assignedRole,
              firstName: epUser.firstName ?? '',
              lastName: epUser.lastName ?? '',
              lastEnrollProAuthAt: new Date(),
            },
          });
        } else {
          // Never modify status via live-auth — only prune engine or admin changes status
          if (requiresFacultyCheck && facultyRosterChecked && !isFacultyMember) {
            // Block login if the roster positively excludes the teacher — but
            // don't touch the existing user.
            if (existingUser.status !== 'ACTIVE') {
              res.status(401).json({ message: 'Authentication failed.' });
              return;
            }
            res.status(401).json({
              message: 'Authenticated on EnrollPro but not a current faculty member. Contact your school administrator.',
            });
            return;
          }
          user = await prisma.user.update({
            where: { id: existingUser.id },
            data: {
              username: empId,
              password: hashedPassword,
              role: assignedRole,
              firstName: epUser.firstName ?? existingUser.firstName,
              lastName: epUser.lastName ?? existingUser.lastName,
              lastEnrollProAuthAt: new Date(),
              // NOTE: status is NEVER modified here — prune engine or admin owns status
            },
          });
        }

        isValidPassword = true;
        logger.info(`[Auth] Authenticated & synced user "${maskId(empId)}" (${assignedRole}) via EnrollPro live SSOT.`);
      }
    }

    // 2a. EnrollPro verified the password but refused its own portal session
    // (403 TEACHER_ACCESS_RESTRICTED — subject teacher without a class advisory
    // or administrative assignment). The password proof stands: EnrollPro
    // checks credentials before the portal gate. SMART is exactly where
    // EnrollPro tells these teachers to work, so an existing teacher account is
    // admitted with authMode "enrollpro-restricted". No EnrollPro portal
    // session is created and nothing in EnrollPro is modified.
    if (!user && epAuthResult?.restricted) {
      if (localUser && localUser.role === 'TEACHER') {
        user = localUser;
        isValidPassword = true; // proven by EnrollPro before the portal gate
        authMode = "enrollpro-restricted";

        if (localUser.status === 'ACTIVE') {
          user = await prisma.user.update({
            where: { id: localUser.id },
            data: {
              // Refresh the offline-grace cache: this password is proven.
              password: await bcrypt.hash(password, 10),
              lastEnrollProAuthAt: new Date(),
            },
          });
          logger.info(
            `[Auth] EnrollPro password verified (portal restricted) for "${maskId(user.username)}".`,
          );
          await createAuditLog(
            AuditAction.LOGIN,
            { id: user.id, username: user.username, firstName: user.firstName, lastName: user.lastName, role: user.role },
            `Login (EnrollPro portal restricted): ${user.username}`,
            'Auth',
            `EnrollPro verified the password but restricted its portal session — ${epAuthResult.restrictionMessage ?? 'TEACHER_ACCESS_RESTRICTED'}`,
            ipAddress,
            AuditSeverity.WARNING,
            undefined,
            { restriction: 'TEACHER_ACCESS_RESTRICTED' },
          );
        }
        // A non-ACTIVE account falls through to the status gate below, which
        // reports the accurate deactivation/departure reason.
      } else {
        // Credentials verified by EnrollPro, but SMART has no teacher account
        // to admit. Say so instead of claiming an EnrollPro outage.
        res.status(403).json({
          code: "ENROLLPRO_PORTAL_RESTRICTED",
          message:
            "Your EnrollPro password is valid, but no SMART teacher account is linked to this employee ID yet. Ask the registrar to sync your teacher record.",
        });
        return;
      }
    }

    // Offline resilience: only when EnrollPro is unreachable, never when it is
    // reachable and rejects the password. A teacher must have verified through
    // EnrollPro within TEACHER_OFFLINE_GRACE_HOURS (default 24; 0 disables).
    const canUseOfflineGrace =
      !user &&
      localUser?.role === 'TEACHER' &&
      localMatch &&
      !isEpServiceReachable &&
      isWithinTeacherOfflineGrace(localUser.lastEnrollProAuthAt);

    if (canUseOfflineGrace && localUser) {
      user = localUser;
      isValidPassword = true;
      authMode = "offline-grace";
      const lastVerified = localUser.lastEnrollProAuthAt?.toISOString() ?? 'unknown';
      logger.warn(
        `[Auth] EnrollPro unreachable — allowing offline grace login for "${maskId(localUser.username)}" (last verified ${lastVerified}).`,
      );
      await createAuditLog(
        AuditAction.LOGIN,
        { id: localUser.id, firstName: localUser.firstName, lastName: localUser.lastName, role: localUser.role },
        `Login (offline grace): ${localUser.username}`,
        'Auth',
        `EnrollPro unreachable — offline grace login allowed; last verified ${lastVerified}`,
        ipAddress,
        AuditSeverity.WARNING,
        undefined,
        { lastEnrollProAuthAt: localUser.lastEnrollProAuthAt?.toISOString() ?? null },
      );
    }

    // Emergency break-glass, independent of the grace window. Default OFF.
    const canUseBreakGlass =
      !user &&
      localUser?.role === 'TEACHER' &&
      localMatch &&
      !isEpServiceReachable &&
      process.env.ALLOW_LOCAL_TEACHER_FALLBACK === 'true';

    if (canUseBreakGlass && localUser) {
      user = localUser;
      isValidPassword = true;
      authMode = "break-glass";
      logger.warn(
        `[Auth] EnrollPro unreachable — allowing break-glass local teacher login for "${maskId(localUser.username)}" (ALLOW_LOCAL_TEACHER_FALLBACK=true).`,
      );
      await createAuditLog(
        AuditAction.LOGIN,
        { id: localUser.id, firstName: localUser.firstName, lastName: localUser.lastName, role: localUser.role },
        `Login (break-glass): ${localUser.username}`,
        'Auth',
        'EnrollPro unreachable — break-glass local teacher login allowed (ALLOW_LOCAL_TEACHER_FALLBACK=true)',
        ipAddress,
        AuditSeverity.WARNING,
        undefined,
        { breakGlass: true },
      );
    }

    if (!user && !isEpServiceReachable) {
      await createAuditLog(
        AuditAction.LOGIN,
        localUser
          ? {
              id: localUser.id,
              username: localUser.username,
              firstName: localUser.firstName,
              lastName: localUser.lastName,
              role: localUser.role,
            }
          : { firstName: email, lastName: null, role: "UNKNOWN" },
        `Login attempt: ${email}`,
        "Auth",
        `Login deferred — EnrollPro auth service unreachable for: ${email}`,
        ipAddress,
        AuditSeverity.WARNING,
        undefined,
        undefined,
        "failure"
      );
      res.status(503).json({
        code: "ENROLLPRO_UNAVAILABLE",
        message: "EnrollPro is unreachable. Please try again shortly.",
      });
      return;
    }

    // Ensure teacher profile exists if teacher
    if (user && isValidPassword && user.role === 'TEACHER') {
      const empId = user.username || email;
      try {
        await prisma.teacher.upsert({
          where: { employeeId: empId },
          update: { userId: user.id },
          create: { employeeId: empId, userId: user.id },
        });
        triggerImmediateSync('login');
      } catch (tErr: any) {
        logger.warn(`[Auth] Failed to upsert Teacher record for ${empId}:`, tErr.message);
      }
    }

    if (!user || !isValidPassword) {
      // Log failed login attempt
      await createAuditLog(
        AuditAction.LOGIN,
        localUser
          ? {
              id: localUser.id,
              username: localUser.username,
              firstName: localUser.firstName,
              lastName: localUser.lastName,
              role: localUser.role,
            }
          : { firstName: email, lastName: null, role: "UNKNOWN" },
        `Login attempt: ${email}`,
        "Auth",
        `Failed login attempt for: ${email} — invalid credentials`,
        ipAddress,
        AuditSeverity.WARNING,
        undefined,
        undefined,
        "failure"
      );
      res.status(401).json({ message: INVALID_CREDENTIALS_MESSAGE });
      return;
    }

    // Check user status — suspended/deactivated users cannot log in
    if (user.status !== "ACTIVE") {
      const departureNotice = departedAccountNotice(user);
      if (departureNotice) {
        await createAuditLog(
          AuditAction.LOGIN,
          {
            id: user.id,
            username: user.username,
            firstName: user.firstName,
            lastName: user.lastName,
            role: user.role,
          },
          `Login blocked: ${user.username} (departed ${departureNotice.effectiveDate})`,
          "Auth",
          `Login attempt blocked — account closed due to ${departureNotice.reason} effective ${departureNotice.effectiveDate}`,
          ipAddress,
          AuditSeverity.WARNING,
          user.id,
          { code: departureNotice.code, reason: departureNotice.reason, effectiveDate: departureNotice.effectiveDate },
          "failure",
        );
        res.status(403).json(departureNotice);
        return;
      }

      const statusMessage = user.status === "SUSPENDED"
        ? "Your account was removed from EnrollPro and can no longer access SMART."
        : "Your account has been deactivated.";
      await createAuditLog(
        AuditAction.LOGIN,
        { id: user.id, firstName: user.firstName, lastName: user.lastName, role: user.role },
        `Login blocked: ${user.username} (status: ${user.status})`,
        "Auth",
        `Login attempt blocked — account is ${user.status.toLowerCase()}`,
        ipAddress,
        AuditSeverity.WARNING,
        undefined,
        undefined,
        "failure"
      );
      res.status(403).json({ message: statusMessage });
      return;
    }

    if (user.role === "TEACHER") {
      const sysSettings = await prisma.systemSettings.findUnique({ where: { id: "main" } });
      if (sysSettings?.transitionLock) {
        await createAuditLog(
          AuditAction.LOGIN,
          { id: user.id, firstName: user.firstName, lastName: user.lastName, role: user.role },
          `Login blocked: ${user.username} (transition lock)`,
          "Auth",
          `Login attempt blocked — school year transition in progress`,
          ipAddress,
          AuditSeverity.WARNING,
          undefined,
          undefined,
          "failure"
        );
        res.status(403).json({
          code: "TRANSITION_LOCKED",
          message: sysSettings.transitionNote || "School year transition in progress. Please try again later.",
        });
        return;
      }
    }

    // Portal gate — each login page only admits its own role
    const expectedPortal = req.body.portal as 'ADMIN' | 'TEACHER' | 'REGISTRAR' | undefined;
    if (expectedPortal && user.role !== expectedPortal) {
      await createAuditLog(
        AuditAction.LOGIN,
        { id: user.id, firstName: user.firstName, lastName: user.lastName, role: user.role },
        `Login blocked: ${user.username} (wrong portal)`,
        "Auth",
        `Login attempt blocked — ${user.role} account used the ${expectedPortal} portal`,
        ipAddress,
        AuditSeverity.WARNING,
        undefined,
        undefined,
        "failure"
      );
      res.status(403).json({
        code: "WRONG_PORTAL",
        role: user.role,
        message: `This account can't sign in through this portal. Please use the portal assigned to your role.`,
      });
      return;
    }

    // Issue access + refresh token pair
    const accessToken = signAccessToken({
      id: user.id,
      username: user.username,
      email: user.email ?? undefined,
      role: user.role,
    });

    const { raw: refreshRaw, hashed: refreshHashed, expiresAt, familyId } = generateRefreshTokenPair();

    await prisma.refreshToken.create({
      data: {
        token: refreshHashed,
        userId: user.id,
        familyId,
        expiresAt,
      },
    });

    // Set refresh token as httpOnly cookie
    res.cookie("refreshToken", refreshRaw, REFRESH_COOKIE_OPTIONS);
    // Set access token as cookie (readable by Axios for auth)
    res.cookie("accessToken", accessToken, ACCESS_COOKIE_OPTIONS);

    // Log successful login
    await createAuditLog(
      AuditAction.LOGIN,
      { id: user.id, firstName: user.firstName, lastName: user.lastName, role: user.role },
      `Login: ${user.email}`,
      "Auth",
      `${user.firstName || ""} ${user.lastName || ""} (${user.role}) logged in successfully`,
      ipAddress,
      AuditSeverity.INFO
    );

    res.json({
      message: "Login successful",
      token: accessToken,
      refreshToken: refreshRaw,
      authMode,
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        role: user.role,
        firstName: user.firstName,
        lastName: user.lastName,
      },
    });
  } catch (error) {
    logger.error("Login error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

// Refresh token endpoint — exchanges refresh token for new access + refresh pair
router.post("/refresh", async (req: Request, res: Response): Promise<void> => {
  try {
    // Accept refresh token from header, body, or cookie (multi-session support)
    const rawToken = (req.headers["x-refresh-token"] as string)
      || req.body?.refreshToken
      || req.cookies?.refreshToken;
    if (!rawToken) {
      res.status(401).json({ message: "Refresh token required" });
      return;
    }

    const hashed = hashToken(rawToken);
    const record = await prisma.refreshToken.findUnique({
      where: { token: hashed },
      include: { user: { select: { id: true, status: true } } },
    });

    // Invalid or expired token
    if (!record || record.expiresAt < new Date()) {
      res.status(401).json({ message: "Invalid refresh token" });
      return;
    }

    // Reuse detection — token was already used
    if (record.revokedAt) {
      // Revoke entire family (stolen token)
      await prisma.refreshToken.updateMany({
        where: { familyId: record.familyId },
        data: { revokedAt: new Date() },
      });
      logger.warn(`[Auth] Refresh token reuse detected for family ${record.familyId} — entire family revoked.`);
      res.status(401).json({ message: "Token reuse detected. Please log in again." });
      return;
    }

    // Check user is still active
    if (!record.user || record.user.status !== "ACTIVE") {
      res.status(403).json({ message: "Account is not active" });
      return;
    }

    // Revoke current token
    await prisma.refreshToken.update({
      where: { id: record.id },
      data: { revokedAt: new Date() },
    });

    // Issue new pair
    const newAccessToken = signAccessToken({
      id: record.user.id,
      username: record.user.id, // Will be overridden by middleware lookup
      role: "TEACHER", // Will be overridden by middleware lookup
    });

    // Get user data for new tokens
    const dbUser = await prisma.user.findUnique({
      where: { id: record.user.id },
      select: { id: true, username: true, email: true, role: true },
    });

    if (!dbUser) {
      res.status(401).json({ message: "User not found" });
      return;
    }

    const newAccessTokenFinal = signAccessToken({
      id: dbUser.id,
      username: dbUser.username,
      email: dbUser.email ?? undefined,
      role: dbUser.role,
    });

    const { raw: newRefreshRaw, hashed: newRefreshHashed, expiresAt: newExpiresAt } = generateRefreshTokenPair(record.familyId);

    await prisma.refreshToken.create({
      data: {
        token: newRefreshHashed,
        userId: record.userId,
        familyId: record.familyId,
        expiresAt: newExpiresAt,
      },
    });

    res.cookie("refreshToken", newRefreshRaw, REFRESH_COOKIE_OPTIONS);
    // Set new access token as cookie
    res.cookie("accessToken", newAccessTokenFinal, ACCESS_COOKIE_OPTIONS);
    res.json({ token: newAccessTokenFinal, refreshToken: newRefreshRaw });
  } catch (error) {
    logger.error("Refresh error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

// Get current user (protected route)
router.get("/me", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user?.id },
      select: {
        id: true,
        username: true,
        role: true,
        firstName: true,
        lastName: true,
        email: true,
        createdAt: true,
      },
    });

    if (!user) {
      res.status(404).json({ message: "User not found" });
      return;
    }

    res.json(user);
  } catch (error) {
    logger.error("Get user error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

// Logout — revoke refresh token and clear cookie
router.post("/logout", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    const ipAddress = req.ip || req.socket.remoteAddress;

    // Revoke refresh token from cookie
    const rawToken = req.cookies?.refreshToken;
    if (rawToken) {
      const hashed = hashToken(rawToken);
      await prisma.refreshToken.deleteMany({
        where: { token: hashed },
      });
    }

    // Clear the refresh token cookie
    res.clearCookie("refreshToken", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/api/auth",
    });
    // Clear the access token cookie
    res.clearCookie("accessToken", {
      httpOnly: false,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
    });

    if (req.user) {
      const user = await prisma.user.findUnique({
        where: { id: req.user.id },
        select: { id: true, username: true, firstName: true, lastName: true, role: true },
      });
      if (user) {
        await createAuditLog(
          AuditAction.LOGOUT,
          { id: user.id, firstName: user.firstName, lastName: user.lastName, role: user.role },
          `Logout: ${user.username}`,
          "Auth",
          `${user.firstName || ""} ${user.lastName || ""} (${user.role}) logged out`,
          ipAddress,
          AuditSeverity.INFO
        );
      }
    }
    res.json({ message: "Logged out successfully" });
  } catch (error) {
    logger.error("Logout error:", error);
    res.json({ message: "Logged out successfully" });
  }
});

// Logout all devices — revoke all refresh tokens for this user
router.post("/logout-all", authenticateToken, async (req: AuthRequest, res: Response): Promise<void> => {
  try {
    if (req.user) {
      const revoked = await prisma.refreshToken.deleteMany({
        where: { userId: req.user.id },
      });

      await createAuditLog(
        AuditAction.LOGOUT,
        {
          id: req.user.id,
          username: req.user.username,
          firstName: req.user.firstName,
          lastName: req.user.lastName,
          role: req.user.role,
        },
        `Logout all: ${req.user.username}`,
        "Auth",
        `Revoked ${revoked.count} refresh token(s) on every device`,
        (req.ip as string) || req.socket?.remoteAddress,
        AuditSeverity.WARNING,
        undefined,
        { allDevices: true, revokedTokens: revoked.count },
      );
    }

    res.clearCookie("refreshToken", {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/api/auth",
    });
    res.clearCookie("accessToken", {
      httpOnly: false,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
    });

    res.json({ message: "Logged out from all devices" });
  } catch (error) {
    logger.error("Logout all error:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});

export default router;
