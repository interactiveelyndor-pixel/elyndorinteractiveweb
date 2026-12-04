import { Router, type Response } from 'express';
import multer from 'multer';
import Razorpay from 'razorpay';
import { z } from 'zod';
import { env } from '../config/env.js';
import { writeAuditLog } from '../lib/audit.js';
import { prisma } from '../lib/prisma.js';
import { paramStr } from '../lib/http.js';
import { uploadPrivateBuild } from '../lib/storage.js';
import { type AuthenticatedRequest, requireAdmin } from '../middleware/auth.js';

export const adminRouter = Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 500 * 1024 * 1024 } });

adminRouter.use(requireAdmin());

const gamePayloadSchema = z.object({
  slug: z.string().min(2).max(100).regex(/^[a-z0-9-]+$/),
  title: z.string().min(2).max(140),
  subtitle: z.string().max(180).optional().nullable(),
  shortDescription: z.string().min(5).max(500),
  longDescription: z.string().min(5).max(10000),
  developerName: z.string().min(2).max(120).optional(),
  publisherName: z.string().min(2).max(120).optional(),
  isOriginal: z.boolean().optional(),
  isFeatured: z.boolean().optional(),
  isPopular: z.boolean().optional(),
  isPublished: z.boolean().optional(),
  availability: z.enum(['AVAILABLE', 'UPCOMING', 'UNAVAILABLE']).optional(),
  preorderEnabled: z.boolean().optional(),
  allowMultipleKeys: z.boolean().optional(),
  reviewsEnabled: z.boolean().optional(),
  pricePaise: z.number().int().min(0),
  taxMode: z.enum(['INCLUSIVE', 'EXCLUSIVE']).optional(),
  gstRateBps: z.number().int().min(0).max(5000).optional(),
  hsnSacCode: z.string().max(20).optional(),
  releaseDate: z.string().datetime().optional().nullable(),
  currentVersion: z.string().max(40).optional(),
  platforms: z.array(z.string()).optional(),
  systemRequirements: z.any().optional(),
  coverImageUrl: z.string().min(1),
  heroBannerUrl: z.string().optional().nullable(),
  trailerUrl: z.string().optional().nullable(),
  externalStoreUrl: z.string().optional().nullable(),
  categorySlugs: z.array(z.string()).optional(),
});

// ===== GAMES MANAGEMENT =====
adminRouter.get('/games', async (_req: AuthenticatedRequest, res: Response) => {
  const games = await prisma.game.findMany({
    include: {
      categories: { include: { category: true } },
      builds: { orderBy: { createdAt: 'desc' } },
      discounts: { orderBy: { createdAt: 'desc' } },
      _count: { select: { entitlements: true, wishlistItems: true } },
    },
    orderBy: { createdAt: 'desc' },
  });
  res.json({
    games: games.map((g) => ({
      ...g,
      builds: g.builds.map((b) => ({ ...b, fileSizeBytes: Number(b.fileSizeBytes) })),
    })),
  });
});

adminRouter.post('/games', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = gamePayloadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid game payload', details: parsed.error.flatten() });
    return;
  }

  const { categorySlugs, releaseDate, ...rest } = parsed.data;
  const game = await prisma.game.create({
    data: {
      ...rest,
      releaseDate: releaseDate ? new Date(releaseDate) : null,
    },
  });

  if (categorySlugs?.length) {
    const cats = await prisma.gameCategory.findMany({ where: { slug: { in: categorySlugs } } });
    if (cats.length) {
      await prisma.gameCategoryLink.createMany({
        data: cats.map((c) => ({ gameId: game.id, categoryId: c.id })),
        skipDuplicates: true,
      });
    }
  }

  await writeAuditLog({
    actorUserId: req.user!.id,
    action: 'ADMIN_CREATE_GAME',
    entityType: 'Game',
    entityId: game.id,
    metadata: { title: game.title },
    ipAddress: req.ip,
  });

  res.status(201).json({ game });
});

adminRouter.patch('/games/:id', async (req: AuthenticatedRequest, res: Response) => {
  const parsed = gamePayloadSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid game update', details: parsed.error.flatten() });
    return;
  }

  const existing = await prisma.game.findUnique({ where: { id: paramStr(req.params.id) } });
  if (!existing) {
    res.status(404).json({ error: 'Game not found' });
    return;
  }

  const { categorySlugs, releaseDate, ...rest } = parsed.data;
  const updated = await prisma.game.update({
    where: { id: existing.id },
    data: {
      ...rest,
      releaseDate: releaseDate === undefined ? existing.releaseDate : releaseDate ? new Date(releaseDate) : null,
    },
  });

  if (categorySlugs) {
    await prisma.gameCategoryLink.deleteMany({ where: { gameId: existing.id } });
    const cats = await prisma.gameCategory.findMany({ where: { slug: { in: categorySlugs } } });
    if (cats.length) {
      await prisma.gameCategoryLink.createMany({
        data: cats.map((c) => ({ gameId: existing.id, categoryId: c.id })),
      });
    }
  }

  // Notify wishlisters if game just transitioned from UPCOMING -> AVAILABLE
  if (existing.availability === 'UPCOMING' && updated.availability === 'AVAILABLE' && updated.isPublished) {
    const wishlisters = await prisma.wishlistItem.findMany({
      where: { gameId: updated.id },
      include: { wishlist: true },
    });
    if (wishlisters.length) {
      await prisma.notification.createMany({
        data: wishlisters.map((w) => ({
          userId: w.wishlist.userId,
          type: 'WISHLIST_LAUNCH',
          title: `${updated.title} is Now Available!`,
          message: `A game on your wishlist has launched on Elyndor Store.`,
          linkUrl: `/game.html?slug=${updated.slug}`,
        })),
      });
    }
  }

  await writeAuditLog({
    actorUserId: req.user!.id,
    action: 'ADMIN_UPDATE_GAME',
    entityType: 'Game',
    entityId: updated.id,
    ipAddress: req.ip,
  });

  res.json({ game: updated });
});

adminRouter.delete('/games/:id', async (req: AuthenticatedRequest, res: Response) => {
  const existing = await prisma.game.findUnique({ where: { id: paramStr(req.params.id) } });
  if (!existing) {
    res.status(404).json({ error: 'Game not found' });
    return;
  }

  // Archive (unpublish + UNAVAILABLE) if it has orders/entitlements; otherwise delete safely
  const orderCount = await prisma.orderItem.count({ where: { gameId: existing.id } });
  if (orderCount > 0) {
    const archived = await prisma.game.update({
      where: { id: existing.id },
      data: { isPublished: false, availability: 'UNAVAILABLE' },
    });
    await writeAuditLog({
      actorUserId: req.user!.id,
      action: 'ADMIN_ARCHIVE_GAME',
      entityType: 'Game',
      entityId: existing.id,
      ipAddress: req.ip,
    });
    res.json({ archived: true, game: archived });
    return;
  }

  await prisma.game.delete({ where: { id: existing.id } });
  await writeAuditLog({
    actorUserId: req.user!.id,
    action: 'ADMIN_DELETE_GAME',
    entityType: 'Game',
    entityId: existing.id,
    ipAddress: req.ip,
  });
  res.json({ deleted: true });
});

adminRouter.post('/games/:id/discounts', async (req: AuthenticatedRequest, res: Response) => {
  const schema = z.object({
    name: z.string().min(2).max(100),
    code: z.string().max(40).optional().nullable(),
    type: z.enum(['PERCENTAGE', 'FIXED_PAISE']),
    value: z.number().int().min(1),
    startsAt: z.string().datetime(),
    endsAt: z.string().datetime(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid discount payload' });
    return;
  }

  const game = await prisma.game.findUnique({ where: { id: paramStr(req.params.id) } });
  if (!game) {
    res.status(404).json({ error: 'Game not found' });
    return;
  }

  const discount = await prisma.discount.create({
    data: {
      gameId: game.id,
      name: parsed.data.name,
      code: parsed.data.code ? parsed.data.code.trim().toUpperCase() : null,
      type: parsed.data.type,
      value: parsed.data.value,
      startsAt: new Date(parsed.data.startsAt),
      endsAt: new Date(parsed.data.endsAt),
    },
  });

  if (!discount.code) {
    const wishlisters = await prisma.wishlistItem.findMany({
      where: { gameId: game.id, notifySale: true },
      include: { wishlist: true },
    });
    if (wishlisters.length) {
      await prisma.notification.createMany({
        data: wishlisters.map((w) => ({
          userId: w.wishlist.userId,
          type: 'WISHLIST_SALE',
          title: `${game.title} is On Sale!`,
          message: `${discount.name} is now live on Elyndor Store.`,
          linkUrl: `/game.html?slug=${game.slug}`,
        })),
      });
    }
  }

  res.status(201).json({ discount });
});

// ===== PRIVATE GAME BUILD UPLOAD =====
adminRouter.post(
  '/games/:id/builds',
  upload.single('buildFile'),
  async (req: AuthenticatedRequest, res: Response) => {
    const game = await prisma.game.findUnique({ where: { id: paramStr(req.params.id) } });
    if (!game) {
      res.status(404).json({ error: 'Game not found' });
      return;
    }

    const version = String(req.body?.version || '').trim();
    const platform = String(req.body?.platform || 'Windows').trim();
    const changelog = typeof req.body?.changelog === 'string' ? req.body.changelog.trim() : null;

    if (!version || !req.file) {
      res.status(400).json({ error: 'Both version and buildFile are required' });
      return;
    }

    const safeFileName = req.file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    const storageKey = `games/${game.id}/${version}/${platform}/${safeFileName}`;

    const uploaded = await uploadPrivateBuild({
      storageKey,
      buffer: req.file.buffer,
      contentType: req.file.mimetype,
    });

    const build = await prisma.gameBuild.create({
      data: {
        gameId: game.id,
        version,
        platform,
        storageKey,
        fileName: safeFileName,
        fileSizeBytes: BigInt(uploaded.sizeBytes),
        sha256: uploaded.sha256,
        changelog,
      },
    });

    await prisma.game.update({
      where: { id: game.id },
      data: { currentVersion: version },
    });

    // Notify existing owners about the update
    const owners = await prisma.gameEntitlement.findMany({
      where: { gameId: game.id, isRevoked: false },
    });
    if (owners.length) {
      await prisma.notification.createMany({
        data: owners.map((o) => ({
          userId: o.userId,
          type: 'GAME_UPDATE',
          title: `${game.title} v${version} Available`,
          message: `A new ${platform} build is ready to download in My Library.`,
          linkUrl: '/library.html',
        })),
      });
    }

    await writeAuditLog({
      actorUserId: req.user!.id,
      action: 'ADMIN_UPLOAD_BUILD',
      entityType: 'GameBuild',
      entityId: build.id,
      metadata: { gameId: game.id, version, platform, sha256: uploaded.sha256 },
      ipAddress: req.ip,
    });

    res.status(201).json({
      build: { ...build, fileSizeBytes: Number(build.fileSizeBytes) },
    });
  },
);

// ===== ORDERS & REFUNDS =====
adminRouter.get('/orders', async (req: AuthenticatedRequest, res: Response) => {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : undefined;
  const status = typeof req.query.status === 'string' ? req.query.status.trim() : undefined;

  const where: any = {};
  if (status && ['PENDING', 'PAID', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED', 'CANCELLED'].includes(status)) {
    where.status = status;
  }
  if (q) {
    where.OR = [
      { orderNumber: { contains: q, mode: 'insensitive' } },
      { user: { email: { contains: q, mode: 'insensitive' } } },
    ];
  }

  const orders = await prisma.order.findMany({
    where,
    include: {
      user: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
      items: true,
      payments: true,
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });

  res.json({ orders });
});

adminRouter.post('/orders/:id/refund', async (req: AuthenticatedRequest, res: Response) => {
  const order = await prisma.order.findUnique({
    where: { id: paramStr(req.params.id) },
    include: { payments: true, items: true },
  });
  if (!order || order.status !== 'PAID') {
    res.status(400).json({ error: 'Only PAID orders can be refunded' });
    return;
  }

  const capturedPayment = (order as any).payments.find((p: any) => p.status === 'CAPTURED' && p.providerPaymentId);
  if (capturedPayment && env.razorpayKeyId && env.razorpayKeySecret && !capturedPayment.providerPaymentId!.startsWith('free_')) {
    const rp = new Razorpay({ key_id: env.razorpayKeyId, key_secret: env.razorpayKeySecret });
    await rp.payments.refund(capturedPayment.providerPaymentId!, {
      amount: order.totalPaise,
    });
  }

  await prisma.$transaction([
    prisma.order.update({
      where: { id: order.id },
      data: { status: 'REFUNDED', refundedPaise: order.totalPaise },
    }),
    prisma.payment.updateMany({
      where: { orderId: order.id, status: 'CAPTURED' },
      data: { status: 'REFUNDED' },
    }),
    prisma.gameEntitlement.updateMany({
      where: { userId: order.userId, orderId: order.id },
      data: { isRevoked: true },
    }),
  ]);

  await writeAuditLog({
    actorUserId: req.user!.id,
    action: 'ADMIN_REFUND_ORDER',
    entityType: 'Order',
    entityId: order.id,
    metadata: { refundedPaise: order.totalPaise },
    ipAddress: req.ip,
  });

  res.json({ ok: true });
});

// ===== USERS MANAGEMENT =====
adminRouter.get('/users', async (_req: AuthenticatedRequest, res: Response) => {
  const users = await prisma.user.findMany({
    select: {
      id: true,
      email: true,
      emailVerified: true,
      status: true,
      createdAt: true,
      lastLoginAt: true,
      profile: { select: { displayName: true } },
      adminRole: { select: { role: true } },
      _count: { select: { orders: true, entitlements: true } },
    },
    orderBy: { createdAt: 'desc' },
    take: 100,
  });
  res.json({ users });
});

adminRouter.patch('/users/:id/status', async (req: AuthenticatedRequest, res: Response) => {
  const schema = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid status' });
    return;
  }

  const user = await prisma.user.update({
    where: { id: paramStr(req.params.id) },
    data: { status: parsed.data.status },
  });

  await writeAuditLog({
    actorUserId: req.user!.id,
    action: 'ADMIN_UPDATE_USER_STATUS',
    entityType: 'User',
    entityId: user.id,
    metadata: { status: parsed.data.status },
    ipAddress: req.ip,
  });

  res.json({ ok: true, status: user.status });
});

// ===== REAL DATABASE ANALYTICS =====
adminRouter.get('/analytics', async (_req: AuthenticatedRequest, res: Response) => {
  const now = new Date();
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const monthAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

  const [paidOrders, totalUsers, wishlistCounts, topPurchasedRaw] = await Promise.all([
    prisma.order.findMany({
      where: { status: 'PAID' },
      select: {
        totalPaise: true,
        taxableValuePaise: true,
        gstPaise: true,
        gatewayFeePaise: true,
        paidAt: true,
        createdAt: true,
      },
    }),
    prisma.user.count({ where: { status: 'ACTIVE' } }),
    prisma.wishlistItem.groupBy({
      by: ['gameId'],
      _count: { gameId: true },
      orderBy: { _count: { gameId: 'desc' } },
      take: 5,
    }),
    prisma.orderItem.groupBy({
      by: ['gameId', 'gameTitle'],
      where: { order: { status: 'PAID' } },
      _count: { gameId: true },
      _sum: { finalTotalPaise: true },
      orderBy: { _count: { gameId: 'desc' } },
      take: 5,
    }),
  ]);

  const grossRevenuePaise = paidOrders.reduce((s, o) => s + o.totalPaise, 0);
  const revenueExclGstPaise = paidOrders.reduce((s, o) => s + o.taxableValuePaise, 0);
  const totalGstPaise = paidOrders.reduce((s, o) => s + o.gstPaise, 0);
  const totalGatewayFeesPaise = paidOrders.reduce((s, o) => s + o.gatewayFeePaise, 0);
  const totalPurchases = paidOrders.length;
  const averageOrderValuePaise = totalPurchases > 0 ? Math.round(grossRevenuePaise / totalPurchases) : 0;
  const conversionRatePct = totalUsers > 0 ? Number(((totalPurchases / totalUsers) * 100).toFixed(2)) : 0;

  const summarizePeriod = (since: Date) => {
    const subset = paidOrders.filter((o) => (o.paidAt || o.createdAt) >= since);
    return {
      orders: subset.length,
      grossRevenuePaise: subset.reduce((s, o) => s + o.totalPaise, 0),
    };
  };

  const wishlistGameIds = wishlistCounts.map((w) => w.gameId);
  const wishlistGames = wishlistGameIds.length
    ? await prisma.game.findMany({ where: { id: { in: wishlistGameIds } }, select: { id: true, title: true } })
    : [];
  const gameTitleById = new Map(wishlistGames.map((g) => [g.id, g.title]));

  res.json({
    totalSales: totalPurchases,
    grossRevenuePaise,
    revenueExclGstPaise,
    totalGstPaise,
    totalGatewayFeesPaise,
    numberOfPurchases: totalPurchases,
    averageOrderValuePaise,
    conversionRatePct,
    activeUsers: totalUsers,
    mostPurchasedGames: topPurchasedRaw.map((g) => ({
      gameId: g.gameId,
      title: g.gameTitle,
      purchases: g._count.gameId,
      grossRevenuePaise: g._sum.finalTotalPaise || 0,
    })),
    mostWishlistedGames: wishlistCounts.map((w) => ({
      gameId: w.gameId,
      title: gameTitleById.get(w.gameId) || 'Unknown',
      wishlists: w._count.gameId,
    })),
    performance: {
      daily: summarizePeriod(dayAgo),
      weekly: summarizePeriod(weekAgo),
      monthly: summarizePeriod(monthAgo),
    },
  });
});
