import { Router, type Response } from 'express';
import { prisma } from '../lib/prisma.js';
import { paramStr } from '../lib/http.js';
import { calculateLineItemPricing } from '../lib/tax.js';
import { type AuthenticatedRequest, requireAuth } from '../middleware/auth.js';

export const wishlistRouter = Router();

wishlistRouter.use(requireAuth);

wishlistRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  const wishlist = await prisma.wishlist.upsert({
    where: { userId: req.user!.id },
    update: {},
    create: { userId: req.user!.id },
    include: {
      items: {
        orderBy: { addedAt: 'desc' },
        include: {
          game: {
            include: {
              discounts: { where: { isActive: true } },
              categories: { include: { category: true } },
            },
          },
        },
      },
    },
  });

  const now = new Date();
  const items = wishlist.items.map((item) => {
    const activeDiscount = item.game.discounts.find(
      (d) => d.isActive && !d.code && d.startsAt <= now && d.endsAt >= now,
    );
    const pricing = calculateLineItemPricing({
      listedPricePaise: item.game.pricePaise,
      quantity: 1,
      taxMode: item.game.taxMode,
      gstRateBps: item.game.gstRateBps,
      discount: activeDiscount ? { type: activeDiscount.type, value: activeDiscount.value } : null,
    });
    return {
      id: item.id,
      addedAt: item.addedAt,
      notifySale: item.notifySale,
      game: {
        id: item.game.id,
        slug: item.game.slug,
        title: item.game.title,
        coverImageUrl: item.game.coverImageUrl,
        availability: item.game.availability,
        preorderEnabled: item.game.preorderEnabled,
        platforms: item.game.platforms,
        listedPricePaise: item.game.pricePaise,
        finalPricePaise: pricing.finalTotalPaise,
        discountPaise: pricing.discountPaise,
        currency: item.game.currency,
      },
    };
  });

  res.json({ items, count: items.length });
});

wishlistRouter.post('/:gameId', async (req: AuthenticatedRequest, res: Response) => {
  const game = await prisma.game.findUnique({ where: { id: paramStr(req.params.gameId) } });
  if (!game || !game.isPublished) {
    res.status(404).json({ error: 'Game not found' });
    return;
  }

  const wishlist = await prisma.wishlist.upsert({
    where: { userId: req.user!.id },
    update: {},
    create: { userId: req.user!.id },
  });

  const item = await prisma.wishlistItem.upsert({
    where: { wishlistId_gameId: { wishlistId: wishlist.id, gameId: game.id } },
    update: {},
    create: { wishlistId: wishlist.id, gameId: game.id },
  });

  const count = await prisma.wishlistItem.count({ where: { wishlistId: wishlist.id } });
  res.status(201).json({ item, count });
});

wishlistRouter.delete('/:gameId', async (req: AuthenticatedRequest, res: Response) => {
  const wishlist = await prisma.wishlist.findUnique({ where: { userId: req.user!.id } });
  if (wishlist) {
    await prisma.wishlistItem.deleteMany({
      where: { wishlistId: wishlist.id, gameId: paramStr(req.params.gameId) },
    });
  }
  const count = wishlist
    ? await prisma.wishlistItem.count({ where: { wishlistId: wishlist.id } })
    : 0;
  res.json({ ok: true, count });
});
