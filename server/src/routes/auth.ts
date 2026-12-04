import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { env } from '../config/env.js';
import { paramStr } from '../lib/http.js';
import {
  generateOpaqueToken,
  hashPassword,
  hashToken,
  signAccessToken,
  verifyPassword,
} from '../lib/crypto.js';
import { sendTransactionalEmail } from '../lib/email.js';
import { prisma } from '../lib/prisma.js';
import { writeAuditLog } from '../lib/audit.js';
import { type AuthenticatedRequest, requireAuth } from '../middleware/auth.js';

export const authRouter = Router();

const registerSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(8).max(128),
  displayName: z.string().min(2).max(60),
  newsletterOptIn: z.boolean().optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

function setSessionCookie(res: Response, token: string): void {
  res.cookie('elyndor_token', token, {
    httpOnly: true,
    secure: env.nodeEnv === 'production',
    sameSite: env.nodeEnv === 'production' ? 'none' : 'lax',
    domain: env.cookieDomain,
    maxAge: 7 * 24 * 60 * 60 * 1000,
    path: '/',
  });
}

authRouter.post('/register', async (req: Request, res: Response) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid registration input', details: parsed.error.flatten() });
    return;
  }

  const email = parsed.data.email.toLowerCase().trim();
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    res.status(409).json({ error: 'An account with this email already exists' });
    return;
  }

  const passwordHash = await hashPassword(parsed.data.password);
  const rawVerifyToken = generateOpaqueToken();
  const verifyTokenHash = hashToken(rawVerifyToken);

  const user = await prisma.user.create({
    data: {
      email,
      passwordHash,
      profile: {
        create: {
          displayName: parsed.data.displayName.trim(),
          newsletterOptIn: Boolean(parsed.data.newsletterOptIn),
        },
      },
      wishlist: { create: {} },
      cart: { create: {} },
      verifyTokens: {
        create: {
          tokenHash: verifyTokenHash,
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
        },
      },
    },
    include: { profile: true, adminRole: true },
  });

  await sendTransactionalEmail({
    to: user.email,
    subject: 'Verify your Elyndor Interactive account',
    text: `Welcome to Elyndor Store! Verify your email: ${env.frontendUrl}/account.html?verify=${rawVerifyToken}`,
  });

  const jwt = signAccessToken(user.id, user.email);
  setSessionCookie(res, jwt);

  res.status(201).json({
    user: {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      displayName: user.profile?.displayName,
      adminRole: user.adminRole?.role ?? null,
    },
  });
});

authRouter.post('/login', async (req: Request, res: Response) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid email or password format' });
    return;
  }

  const email = parsed.data.email.toLowerCase().trim();
  const user = await prisma.user.findUnique({
    where: { email },
    include: { profile: true, adminRole: true },
  });

  if (!user || !user.passwordHash || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  if (user.status !== 'ACTIVE') {
    res.status(403).json({ error: 'Account is suspended or inactive' });
    return;
  }

  await prisma.user.update({
    where: { id: user.id },
    data: { lastLoginAt: new Date() },
  });

  const jwt = signAccessToken(user.id, user.email);
  setSessionCookie(res, jwt);

  res.json({
    user: {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      displayName: user.profile?.displayName,
      adminRole: user.adminRole?.role ?? null,
    },
  });
});

authRouter.post('/logout', (_req: Request, res: Response) => {
  res.clearCookie('elyndor_token', { path: '/', domain: env.cookieDomain });
  res.json({ ok: true });
});

authRouter.post('/verify-email', async (req: Request, res: Response) => {
  const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
  if (!token) {
    res.status(400).json({ error: 'Verification token is required' });
    return;
  }

  const tokenHash = hashToken(token);
  const record = await prisma.emailVerificationToken.findUnique({ where: { tokenHash } });
  if (!record || record.usedAt || record.expiresAt < new Date()) {
    res.status(400).json({ error: 'Invalid or expired verification token' });
    return;
  }

  await prisma.$transaction([
    prisma.user.update({ where: { id: record.userId }, data: { emailVerified: true } }),
    prisma.emailVerificationToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
  ]);

  res.json({ ok: true, message: 'Email verified successfully' });
});

authRouter.post('/forgot-password', async (req: Request, res: Response) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim() : '';
  if (!email) {
    res.status(400).json({ error: 'Email is required' });
    return;
  }

  const user = await prisma.user.findUnique({ where: { email } });
  if (user && user.status === 'ACTIVE') {
    const rawToken = generateOpaqueToken();
    await prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        tokenHash: hashToken(rawToken),
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    });
    await sendTransactionalEmail({
      to: user.email,
      subject: 'Reset your Elyndor Interactive password',
      text: `Reset your password here (valid for 1 hour): ${env.frontendUrl}/account.html?reset=${rawToken}`,
    });
  }

  // Always return 200 to prevent email enumeration
  res.json({ ok: true, message: 'If an account exists, a password reset link has been sent.' });
});

authRouter.post('/reset-password', async (req: Request, res: Response) => {
  const schema = z.object({
    token: z.string().min(10),
    newPassword: z.string().min(8).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid token or password (min 8 chars)' });
    return;
  }

  const record = await prisma.passwordResetToken.findUnique({
    where: { tokenHash: hashToken(parsed.data.token) },
  });
  if (!record || record.usedAt || record.expiresAt < new Date()) {
    res.status(400).json({ error: 'Invalid or expired reset token' });
    return;
  }

  const passwordHash = await hashPassword(parsed.data.newPassword);
  await prisma.$transaction([
    prisma.user.update({ where: { id: record.userId }, data: { passwordHash } }),
    prisma.passwordResetToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
  ]);

  res.json({ ok: true, message: 'Password updated successfully' });
});

authRouter.post('/google', async (req: Request, res: Response) => {
  if (!env.googleClientId) {
    res.status(501).json({ error: 'Google Sign-In is not configured on this server' });
    return;
  }
  const idToken = typeof req.body?.idToken === 'string' ? req.body.idToken : '';
  if (!idToken) {
    res.status(400).json({ error: 'Google ID token is required' });
    return;
  }

  const verifyResp = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
  if (!verifyResp.ok) {
    res.status(401).json({ error: 'Invalid Google ID token' });
    return;
  }

  const payload = (await verifyResp.json()) as {
    aud?: string;
    sub?: string;
    email?: string;
    email_verified?: string;
    name?: string;
    picture?: string;
  };

  if (payload.aud !== env.googleClientId || !payload.email || !payload.sub) {
    res.status(401).json({ error: 'Google token audience mismatch' });
    return;
  }

  const email = payload.email.toLowerCase();
  let user = await prisma.user.findUnique({
    where: { email },
    include: { profile: true, adminRole: true },
  });

  if (!user) {
    user = await prisma.user.create({
      data: {
        email,
        googleId: payload.sub,
        emailVerified: payload.email_verified === 'true',
        profile: {
          create: {
            displayName: payload.name || email.split('@')[0],
            avatarUrl: payload.picture || null,
          },
        },
        wishlist: { create: {} },
        cart: { create: {} },
      },
      include: { profile: true, adminRole: true },
    });
  } else if (!user.googleId) {
    user = await prisma.user.update({
      where: { id: user.id },
      data: { googleId: payload.sub, emailVerified: true, lastLoginAt: new Date() },
      include: { profile: true, adminRole: true },
    });
  }

  if (user.status !== 'ACTIVE') {
    res.status(403).json({ error: 'Account is suspended' });
    return;
  }

  const jwt = signAccessToken(user.id, user.email);
  setSessionCookie(res, jwt);
  res.json({
    user: {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      displayName: user.profile?.displayName,
      adminRole: user.adminRole?.role ?? null,
    },
  });
});

authRouter.get('/me', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const user = await prisma.user.findUnique({
    where: { id: req.user!.id },
    include: {
      profile: true,
      adminRole: true,
      wishlist: { include: { _count: { select: { items: true } } } },
      cart: { include: { _count: { select: { items: true } } } },
    },
  });

  if (!user) {
    res.status(404).json({ error: 'User not found' });
    return;
  }

  const unreadNotifications = await prisma.notification.count({
    where: { userId: user.id, isRead: false },
  });

  res.json({
    user: {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      displayName: user.profile?.displayName ?? '',
      stateCode: user.profile?.stateCode ?? '',
      newsletterOptIn: user.profile?.newsletterOptIn ?? false,
      adminRole: user.adminRole?.role ?? null,
      wishlistCount: user.wishlist?._count.items ?? 0,
      cartCount: user.cart?._count.items ?? 0,
      unreadNotifications,
    },
  });
});

authRouter.patch('/profile', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const schema = z.object({
    displayName: z.string().min(2).max(60).optional(),
    stateCode: z.string().max(10).optional(),
    newsletterOptIn: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid profile update', details: parsed.error.flatten() });
    return;
  }

  const profile = await prisma.userProfile.upsert({
    where: { userId: req.user!.id },
    update: parsed.data,
    create: {
      userId: req.user!.id,
      displayName: parsed.data.displayName || req.user!.email.split('@')[0],
      stateCode: parsed.data.stateCode,
      newsletterOptIn: parsed.data.newsletterOptIn ?? false,
    },
  });

  await writeAuditLog({
    actorUserId: req.user!.id,
    action: 'PROFILE_UPDATED',
    entityType: 'UserProfile',
    entityId: profile.id,
    ipAddress: req.ip,
  });

  res.json({ profile });
});

authRouter.get('/notifications', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const notifications = await prisma.notification.findMany({
    where: { userId: req.user!.id },
    orderBy: { createdAt: 'desc' },
    take: 30,
  });
  res.json({ notifications });
});

authRouter.post('/notifications/:id/read', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  await prisma.notification.updateMany({
    where: { id: paramStr(req.params.id), userId: req.user!.id },
    data: { isRead: true },
  });
  res.json({ ok: true });
});
