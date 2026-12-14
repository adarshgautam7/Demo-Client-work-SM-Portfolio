const crypto = require("node:crypto");
const { onRequest } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const { logger } = require("firebase-functions");
const { initializeApp } = require("firebase-admin/app");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const { getAppCheck } = require("firebase-admin/app-check");

initializeApp();

const db = getFirestore();
const auth = getAuth();

// Secrets managed via Firebase Secret Manager (never exposed to client)
const RESEND_API_KEY = defineSecret("RESEND_API_KEY");
const OTP_PEPPER = defineSecret("OTP_PEPPER");

const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
const RESEND_COOLDOWN_MS = 60 * 1000; // 60 seconds
const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutes
const MAX_EMAIL_REQUESTS_PER_WINDOW = 5;
const MAX_IP_REQUESTS_PER_WINDOW = 15;
const MAX_VERIFY_IP_ATTEMPTS_PER_WINDOW = 25;
const MAX_OTP_ATTEMPTS = 5;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function normalizeEmail(raw) {
  if (typeof raw !== "string") return "";
  return raw.trim().toLowerCase();
}

function isValidEmail(email) {
  return email.length > 3 && email.length <= 254 && EMAIL_REGEX.test(email);
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function hashOtp(emailHash, otp, pepper) {
  return crypto
    .createHmac("sha256", pepper)
    .update(`${emailHash}:${otp}`)
    .digest("hex");
}

function timingSafeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
}

function getClientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  if (typeof forwarded === "string" && forwarded.length > 0) {
    return forwarded.split(",")[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || "unknown";
}

function setCorsHeaders(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.set("Access-Control-Allow-Origin", origin);
    res.set("Vary", "Origin");
  }
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type, X-Firebase-AppCheck");
  res.set("Access-Control-Max-Age", "3600");
}

async function verifyOptionalAppCheck(req) {
  const token = req.header("X-Firebase-AppCheck");
  const enforce = process.env.ENFORCE_APP_CHECK === "true";

  if (!token) {
    if (enforce) {
      const err = new Error("App Check token required.");
      err.status = 401;
      throw err;
    }
    return;
  }

  try {
    await getAppCheck().verifyToken(token);
  } catch (err) {
    if (enforce) {
      const appCheckErr = new Error("Invalid App Check token.");
      appCheckErr.status = 401;
      throw appCheckErr;
    }
    logger.warn("App Check token verification failed (non-enforced mode).");
  }
}

async function checkAndIncrementRateLimit(key, maxRequests, windowMs) {
  const ref = db.collection("otp_rate_limits").doc(key);
  const now = Date.now();

  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      tx.set(ref, {
        count: 1,
        windowStartMs: now,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { allowed: true, retryAfterSeconds: 0 };
    }

    const data = snap.data();
    const elapsed = now - (data.windowStartMs || 0);

    if (elapsed >= windowMs) {
      tx.set(ref, {
        count: 1,
        windowStartMs: now,
        updatedAt: FieldValue.serverTimestamp(),
      });
      return { allowed: true, retryAfterSeconds: 0 };
    }

    if ((data.count || 0) >= maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((windowMs - elapsed) / 1000));
      return { allowed: false, retryAfterSeconds };
    }

    tx.update(ref, {
      count: FieldValue.increment(1),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { allowed: true, retryAfterSeconds: 0 };
  });
}

async function sendOtpEmailViaResend(email, otp, apiKey) {
  const fromEmail = process.env.RESEND_FROM_EMAIL || "SMRITI Portfolio <onboarding@resend.dev>";

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 24px; background: #fbfaf7; border: 1px solid #e5e0d8; border-radius: 8px; color: #191b1d;">
      <p style="font-size: 12px; letter-spacing: 2px; text-transform: uppercase; color: #d97736; margin: 0 0 8px;">SMRITI PORTFOLIO // VERIFICATION</p>
      <h2 style="font-size: 22px; margin: 0 0 16px; font-weight: 700;">Your 6-Digit Sign-In Code</h2>
      <p style="font-size: 15px; line-height: 1.6; color: #565d64; margin: 0 0 24px;">
        Enter the verification code below to sign in to your account. This code expires in <strong>5 minutes</strong> and can only be used once.
      </p>
      <div style="background: #ffffff; border: 1px solid #e5e0d8; border-radius: 6px; padding: 20px; text-align: center; margin: 0 0 24px;">
        <span style="font-family: 'Space Mono', monospace; font-size: 32px; font-weight: 700; letter-spacing: 8px; color: #191b1d;">${otp}</span>
      </div>
      <p style="font-size: 13px; color: #7e8790; margin: 0;">
        If you did not request this code, you can safely ignore this email.
      </p>
    </div>
  `;

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: fromEmail,
      to: [email],
      subject: `${otp} is your SMRITI Portfolio verification code`,
      html,
      text: `Your SMRITI Portfolio verification code is: ${otp}\n\nThis code expires in 5 minutes and can only be used once.`,
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    logger.error("Resend API error", { status: response.status, body: errText });
    throw new Error("Failed to send verification email.");
  }
}

/**
 * POST /requestEmailOtp
 * Generates a secure 6-digit OTP, stores only its HMAC-SHA256 hash in Firestore,
 * enforces cooldown & email/IP rate limits, and emails the OTP via Resend.
 */
exports.requestEmailOtp = onRequest(
  {
    region: "us-central1",
    secrets: [RESEND_API_KEY, OTP_PEPPER],
    maxInstances: 10,
  },
  async (req, res) => {
    setCorsHeaders(req, res);

    if (req.method === "OPTIONS") {
      return res.status(204).send("");
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method not allowed." });
    }

    try {
      await verifyOptionalAppCheck(req);

      const email = normalizeEmail(req.body?.email);
      if (!isValidEmail(email)) {
        return res.status(400).json({ error: "Please enter a valid email address." });
      }

      const emailHash = sha256(email);
      const ipHash = sha256(getClientIp(req));

      // Enforce IP and email rate limits
      const ipLimit = await checkAndIncrementRateLimit(
        `req_ip_${ipHash}`,
        MAX_IP_REQUESTS_PER_WINDOW,
        RATE_WINDOW_MS
      );
      if (!ipLimit.allowed) {
        return res.status(429).json({
          error: "Too many requests. Please wait before trying again.",
          retryAfterSeconds: ipLimit.retryAfterSeconds,
        });
      }

      const emailLimit = await checkAndIncrementRateLimit(
        `req_email_${emailHash}`,
        MAX_EMAIL_REQUESTS_PER_WINDOW,
        RATE_WINDOW_MS
      );
      if (!emailLimit.allowed) {
        return res.status(429).json({
          error: "Too many OTP requests for this email. Please try again later.",
          retryAfterSeconds: emailLimit.retryAfterSeconds,
        });
      }

      const otpRef = db.collection("email_otps").doc(emailHash);
      const now = Date.now();

      // Generate cryptographically secure 6-digit OTP
      const otp = crypto.randomInt(100000, 1000000).toString();
      const otpHash = hashOtp(emailHash, otp, OTP_PEPPER.value());

      // Atomically check 60s resend cooldown and overwrite any previous OTP
      const cooldownResult = await db.runTransaction(async (tx) => {
        const snap = await tx.get(otpRef);
        if (snap.exists) {
          const prev = snap.data();
          const lastSentAtMs = prev.lastSentAtMs || 0;
          const elapsed = now - lastSentAtMs;
          if (elapsed < RESEND_COOLDOWN_MS) {
            return {
              allowed: false,
              retryAfterSeconds: Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000),
            };
          }
        }

        tx.set(otpRef, {
          otpHash,
          createdAt: Timestamp.fromMillis(now),
          expiresAt: Timestamp.fromMillis(now + OTP_TTL_MS),
          lastSentAtMs: now,
          attempts: 0,
          maxAttempts: MAX_OTP_ATTEMPTS,
          used: false,
        });

        return { allowed: true, retryAfterSeconds: 0 };
      });

      if (!cooldownResult.allowed) {
        return res.status(429).json({
          error: `Please wait ${cooldownResult.retryAfterSeconds}s before requesting another code.`,
          retryAfterSeconds: cooldownResult.retryAfterSeconds,
        });
      }

      await sendOtpEmailViaResend(email, otp, RESEND_API_KEY.value());

      // Generic response: never reveal whether the email is already registered
      return res.status(200).json({
        success: true,
        message: "A 6-digit verification code has been sent to your email.",
        cooldownSeconds: 60,
        expiresInSeconds: 300,
      });
    } catch (err) {
      const status = err.status || 500;
      logger.error("requestEmailOtp failed", { message: err.message });
      return res.status(status).json({
        error: status === 401 ? err.message : "Unable to send verification code. Please try again.",
      });
    }
  }
);

/**
 * POST /verifyEmailOtp
 * Verifies the 6-digit OTP atomically, prevents brute-force and reuse,
 * finds or creates the Firebase Auth user (preserving UID for existing Google accounts),
 * syncs the Firestore user profile, and returns a Firebase Custom Token.
 */
exports.verifyEmailOtp = onRequest(
  {
    region: "us-central1",
    secrets: [OTP_PEPPER],
    maxInstances: 10,
  },
  async (req, res) => {
    setCorsHeaders(req, res);

    if (req.method === "OPTIONS") {
      return res.status(204).send("");
    }
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method not allowed." });
    }

    try {
      await verifyOptionalAppCheck(req);

      const email = normalizeEmail(req.body?.email);
      const otp = typeof req.body?.otp === "string" ? req.body.otp.trim() : "";

      if (!isValidEmail(email)) {
        return res.status(400).json({ error: "Invalid email address." });
      }
      if (!/^\d{6}$/.test(otp)) {
        return res.status(400).json({ error: "Please enter a valid 6-digit code." });
      }

      const ipHash = sha256(getClientIp(req));
      const ipLimit = await checkAndIncrementRateLimit(
        `verify_ip_${ipHash}`,
        MAX_VERIFY_IP_ATTEMPTS_PER_WINDOW,
        RATE_WINDOW_MS
      );
      if (!ipLimit.allowed) {
        return res.status(429).json({
          error: "Too many verification attempts. Please try again later.",
          retryAfterSeconds: ipLimit.retryAfterSeconds,
        });
      }

      const emailHash = sha256(email);
      const otpRef = db.collection("email_otps").doc(emailHash);
      const candidateHash = hashOtp(emailHash, otp, OTP_PEPPER.value());
      const now = Date.now();

      const verifyResult = await db.runTransaction(async (tx) => {
        const snap = await tx.get(otpRef);
        if (!snap.exists) {
          return { ok: false, status: 400, error: "Invalid or expired verification code." };
        }

        const data = snap.data();
        if (data.used) {
          return { ok: false, status: 400, error: "This verification code has already been used. Please request a new one." };
        }

        const expiresAtMs = data.expiresAt?.toMillis ? data.expiresAt.toMillis() : 0;
        if (now > expiresAtMs) {
          tx.update(otpRef, { used: true });
          return { ok: false, status: 400, error: "Verification code has expired. Please request a new one." };
        }

        const attempts = data.attempts || 0;
        const maxAttempts = data.maxAttempts || MAX_OTP_ATTEMPTS;
        if (attempts >= maxAttempts) {
          tx.update(otpRef, { used: true });
          return { ok: false, status: 429, error: "Maximum attempts exceeded. Please request a new code." };
        }

        const matches = timingSafeEqualHex(candidateHash, data.otpHash);
        if (!matches) {
          const nextAttempts = attempts + 1;
          const locked = nextAttempts >= maxAttempts;
          tx.update(otpRef, {
            attempts: nextAttempts,
            used: locked,
          });
          const remaining = Math.max(0, maxAttempts - nextAttempts);
          return {
            ok: false,
            status: locked ? 429 : 400,
            error: locked
              ? "Maximum attempts exceeded. Please request a new code."
              : `Invalid verification code. ${remaining} attempt(s) remaining.`,
          };
        }

        // Single-use: mark consumed atomically
        tx.update(otpRef, {
          used: true,
          usedAt: FieldValue.serverTimestamp(),
        });

        return { ok: true };
      });

      if (!verifyResult.ok) {
        return res.status(verifyResult.status).json({ error: verifyResult.error });
      }

      // Find existing Firebase Auth user by email (links seamlessly with Google accounts) or create new user
      let userRecord;
      let isNewUser = false;
      try {
        userRecord = await auth.getUserByEmail(email);
        if (!userRecord.emailVerified) {
          userRecord = await auth.updateUser(userRecord.uid, { emailVerified: true });
        }
      } catch (lookupErr) {
        if (lookupErr.code === "auth/user-not-found") {
          userRecord = await auth.createUser({
            email,
            emailVerified: true,
          });
          isNewUser = true;
        } else {
          throw lookupErr;
        }
      }

      // Create or update Firestore user profile using Firebase UID as document ID
      const userRef = db.collection("users").doc(userRecord.uid);
      const userSnap = await userRef.get();

      if (!userSnap.exists) {
        await userRef.set({
          uid: userRecord.uid,
          displayName: userRecord.displayName || email.split("@")[0],
          email,
          photoURL: userRecord.photoURL || null,
          emailVerified: true,
          provider: "email_otp",
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
          lastLoginAt: FieldValue.serverTimestamp(),
          role: "user",
          profileCompleted: false,
        });
      } else {
        await userRef.update({
          emailVerified: true,
          updatedAt: FieldValue.serverTimestamp(),
          lastLoginAt: FieldValue.serverTimestamp(),
        });
      }

      const customToken = await auth.createCustomToken(userRecord.uid);

      return res.status(200).json({
        success: true,
        customToken,
        isNewUser,
      });
    } catch (err) {
      const status = err.status || 500;
      logger.error("verifyEmailOtp failed", { message: err.message });
      return res.status(status).json({
        error: status === 401 ? err.message : "Verification failed. Please try again.",
      });
    }
  }
);
