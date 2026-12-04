import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { paramStr } from '../lib/http.js';
import { calculateLineItemPricing } from '../lib/tax.js';
import { type AuthenticatedRequest, requireAuth } from '../middleware/auth.js';

export const storeRouter = Router();

function formatGameCard(game: any) {
  const now = new Date();
  const activeDiscount = (game.discounts || []).find(
    (d: any) => d.isActive && !d.code && d.startsAt <= now && d.endsAt >= now,
  );
  const pricing = calculateLineItemPricing({
    listedPricePaise: game.pricePaise,
    quantity: 1,
    taxMode: game.taxMode,
    gstRateBps: game.gstRateBps,
    discount: activeDiscount ? { type: activeDiscount.type, value: activeDiscount.value } : null,
  });

  return {
    id: game.id,
    slug: game.slug,
    title: game.title,
    subtitle: game.subtitle,
    shortDescription: game.shortDescription,
    developerName: game.developerName,
    publisherName: game.publisherName,
    isOriginal: game.isOriginal,
    isFeatured: game.isFeatured,
    isPopular: game.isPopular,
    availability: game.availability,
    preorderEnabled: game.preorderEnabled,
    platforms: game.platforms,
    releaseDate: game.releaseDate,
    currentVersion: game.currentVersion,
    coverImageUrl: game.coverImageUrl,
    heroBannerUrl: game.heroBannerUrl,
    externalStoreUrl: game.externalStoreUrl,
    categories: (game.categories || []).map((c: any) => c.category),
    tags: (game.tags || []).map((t: any) => t.tag),
    pricing: {
      currency: game.currency,
      listedPricePaise: game.pricePaise,
      finalPricePaise: pricing.finalTotalPaise,
      discountPaise: pricing.discountPaise,
      taxMode: game.taxMode,
      gstRateBps: game.gstRateBps,
      activeSaleName: activeDiscount?.name ?? null,
    },
  };
}

const gameInclude = {
  categories: { include: { category: true } },
  tags: { include: { tag: true } },
  discounts: { where: { isActive: true } },
};

storeRouter.get('/home', async (_req: Request, res: Response) => {
  const games = await prisma.game.findMany({
    where: { isPublished: true },
    include: gameInclude,
    orderBy: [{ releaseDate: 'desc' }, { createdAt: 'desc' }],
  });

  const formatted = games.map(formatGameCard);
  const featured = formatted.filter((g) => g.isFeatured).slice(0, 3);
  const recentlyReleased = formatted.filter((g) => g.availability === 'AVAILABLE').slice(0, 6);
  const upcomingReleases = formatted.filter((g) => g.availability === 'UPCOMING').slice(0, 6);
  const popularGames = formatted.filter((g) => g.isPopular).slice(0, 6);
  const elyndorOriginals = formatted.filter((g) => g.isOriginal).slice(0, 6);
  const specialOffers = formatted.filter((g) => g.pricing.discountPaise > 0).slice(0, 6);
  const recentlyUpdated = [...formatted].slice(0, 6);

  const categories = await prisma.gameCategory.findMany({ orderBy: { name: 'asc' } });

  res.json({
    featured: featured.length ? featured : formatted.slice(0, 2),
    recentlyReleased,
    upcomingReleases,
    popularGames: popularGames.length ? popularGames : recentlyReleased,
    elyndorOriginals,
    specialOffers,
    recentlyUpdated,
    categories,
  });
});

storeRouter.get('/games', async (req: Request, res: Response) => {
  const category = typeof req.query.category === 'string' ? req.query.category.trim() : undefined;
  const search = typeof req.query.q === 'string' ? req.query.q.trim() : undefined;
  const availability = typeof req.query.availability === 'string' ? req.query.availability.trim() : undefined;
  const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
  const limit = Math.min(24, Math.max(1, parseInt(String(req.query.limit || '12'), 10) || 12));

  const where: any = { isPublished: true };
  if (availability && ['AVAILABLE', 'UPCOMING', 'UNAVAILABLE'].includes(availability)) {
    where.availability = availability;
  }
  if (category) {
    where.categories = { some: { category: { slug: category } } };
  }
  if (search) {
    where.OR = [
      { title: { contains: search, mode: 'insensitive' } },
      { shortDescription: { contains: search, mode: 'insensitive' } },
    ];
  }

  const [total, games] = await Promise.all([
    prisma.game.count({ where }),
    prisma.game.findMany({
      where,
      include: gameInclude,
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);

  res.json({
    games: games.map(formatGameCard),
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  });
});

storeRouter.get('/games/:slug', async (req: Request, res: Response) => {
  const game = await prisma.game.findUnique({
    where: { slug: paramStr(req.params.slug) },
    include: {
      categories: { include: { category: true } },
      tags: { include: { tag: true } },
      discounts: { where: { isActive: true } },
      images: { orderBy: { sortOrder: 'asc' } },
      reviews: {
        where: { isVisible: true },
        include: { user: { include: { profile: true } } },
        orderBy: { createdAt: 'desc' },
        take: 20,
      },
    },
  });

  if (!game || !game.isPublished) {
    res.status(404).json({ error: 'Game not found' });
    return;
  }

  const card = formatGameCard(game);
  const related = await prisma.game.findMany({
    where: { isPublished: true, id: { not: game.id } },
    include: gameInclude,
    take: 4,
  });

  res.json({
    game: {
      ...card,
      longDescription: game.longDescription,
      trailerUrl: game.trailerUrl,
      systemRequirements: game.systemRequirements,
      reviewsEnabled: game.reviewsEnabled,
      allowMultipleKeys: game.allowMultipleKeys,
      hsnSacCode: game.hsnSacCode,
      images: game.images,
      reviews: game.reviewsEnabled
        ? game.reviews.map((r) => ({
            id: r.id,
            rating: r.rating,
            title: r.title,
            body: r.body,
            authorName: r.user.profile?.displayName || 'Player',
            createdAt: r.createdAt,
          }))
        : [],
    },
    relatedGames: related.map(formatGameCard),
  });
});

storeRouter.post('/games/:slug/reviews', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const schema = z.object({
    rating: z.number().int().min(1).max(5),
    title: z.string().max(100).optional(),
    body: z.string().min(5).max(2000),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid review input', details: parsed.error.flatten() });
    return;
  }

  const game = await prisma.game.findUnique({ where: { slug: paramStr(req.params.slug) } });
  if (!game || !game.isPublished || !game.reviewsEnabled) {
    res.status(403).json({ error: 'Reviews are not enabled for this title' });
    return;
  }

  const entitlement = await prisma.gameEntitlement.findUnique({
    where: { userId_gameId: { userId: req.user!.id, gameId: game.id } },
  });
  if (!entitlement || entitlement.isRevoked) {
    res.status(403).json({ error: 'Only verified owners can review this game' });
    return;
  }

  const review = await prisma.review.upsert({
    where: { userId_gameId: { userId: req.user!.id, gameId: game.id } },
    update: {
      rating: parsed.data.rating,
      title: parsed.data.title,
      body: parsed.data.body,
    },
    create: {
      userId: req.user!.id,
      gameId: game.id,
      rating: parsed.data.rating,
      title: parsed.data.title,
      body: parsed.data.body,
    },
  });

  res.status(201).json({ review });
});
