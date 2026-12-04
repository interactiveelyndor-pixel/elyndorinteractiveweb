import { Router, type Response } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { paramStr } from '../lib/http.js';
import { aggregateOrderTotals, calculateLineItemPricing } from '../lib/tax.js';
import { type AuthenticatedRequest, requireAuth } from '../middleware/auth.js';

export const cartRouter = Router();

cartRouter.use(requireAuth);

export async function buildCartSummary(userId: string, promoCode?: string) {
  const cart = await prisma.shoppingCart.upsert({
    where: { userId },
    update: {},
    create: { userId },
    include: {
      items: {
        orderBy: { addedAt: 'asc' },
        include: {
          game: {
            include: { discounts: { where: { isActive: true } } },
          },
        },
      },
    },
  });

  const now = new Date();
  let promoDiscount: any = null;
  if (promoCode) {
    const foundPromo = await prisma.discount.findUnique({ where: { code: promoCode.trim().toUpperCase() } });
    if (
      foundPromo &&
      foundPromo.isActive &&
      foundPromo.startsAt <= now &&
      foundPromo.endsAt >= now &&
      (!foundPromo.maxUses || foundPromo.usedCount < foundPromo.maxUses)
    ) {
      promoDiscount = foundPromo;
    }
  }

  const lineItems = cart.items.map((item) => {
    const gameSale = item.game.discounts.find(
      (d) => d.isActive && !d.code && d.startsAt <= now && d.endsAt >= now,
    );
    const applicableDiscount =
      promoDiscount && (!promoDiscount.gameId || promoDiscount.gameId === item.gameId)
        ? promoDiscount
        : gameSale;

    const pricing = calculateLineItemPricing({
      listedPricePaise: item.game.pricePaise,
      quantity: item.game.allowMultipleKeys ? item.quantity : 1,
      taxMode: item.game.taxMode,
      gstRateBps: item.game.gstRateBps,
      discount: applicableDiscount
        ? { type: applicableDiscount.type, value: applicableDiscount.value }
        : null,
    });

    return {
      id: item.id,
      gameId: item.gameId,
      slug: item.game.slug,
      title: item.game.title,
      coverImageUrl: item.game.coverImageUrl,
      allowMultipleKeys: item.game.allowMultipleKeys,
      availability: item.game.availability,
      preorderEnabled: item.game.preorderEnabled,
      ...pricing,
    };
  });

  const totals = aggregateOrderTotals(lineItems);

  return {
    cartId: cart.id,
    items: lineItems,
    count: lineItems.length,
    appliedPromoCode: promoDiscount?.code ?? null,
    totals,
  };
}

cartRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  const promoCode = typeof req.query.promo === 'string' ? req.query.promo : undefined;
  const summary = await buildCartSummary(req.user!.id, promoCode);
  res.json(summary);
});

cartRouter.post('/items', async (req: AuthenticatedRequest, res: Response) => {
  const schema = z.object({
    gameId: z.string().min(1),
    quantity: z.number().int().min(1).max(10).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid cart item payload' });
    return;
  }

  const game = await prisma.game.findUnique({ where: { id: parsed.data.gameId } });
  if (!game || !game.isPublished) {
    res.status(404).json({ error: 'Game not found' });
    return;
  }

  const isPurchasable =
    game.availability === 'AVAILABLE' || (game.availability === 'UPCOMING' && game.preorderEnabled);
  if (!isPurchasable) {
    res.status(400).json({ error: 'This game is not currently available for purchase' });
    return;
  }

  if (!game.allowMultipleKeys) {
    const existingOwnership = await prisma.gameEntitlement.findUnique({
      where: { userId_gameId: { userId: req.user!.id, gameId: game.id } },
    });
    if (existingOwnership && !existingOwnership.isRevoked) {
      res.status(409).json({ error: 'You already own this game in your library' });
      return;
    }
  }

  const cart = await prisma.shoppingCart.upsert({
    where: { userId: req.user!.id },
    update: {},
    create: { userId: req.user!.id },
  });

  const quantity = game.allowMultipleKeys ? parsed.data.quantity || 1 : 1;

  await prisma.cartItem.upsert({
    where: { cartId_gameId: { cartId: cart.id, gameId: game.id } },
    update: { quantity },
    create: { cartId: cart.id, gameId: game.id, quantity },
  });

  const summary = await buildCartSummary(req.user!.id);
  res.status(201).json(summary);
});

cartRouter.patch('/items/:gameId', async (req: AuthenticatedRequest, res: Response) => {
  const schema = z.object({ quantity: z.number().int().min(1).max(10) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid quantity' });
    return;
  }

  const game = await prisma.game.findUnique({ where: { id: paramStr(req.params.gameId) } });
  if (!game) {
    res.status(404).json({ error: 'Game not found' });
    return;
  }
  if (!game.allowMultipleKeys && parsed.data.quantity > 1) {
    res.status(400).json({ error: 'Digital games are limited to 1 copy per account' });
    return;
  }

  const cart = await prisma.shoppingCart.findUnique({ where: { userId: req.user!.id } });
  if (cart) {
    await prisma.cartItem.updateMany({
      where: { cartId: cart.id, gameId: game.id },
      data: { quantity: parsed.data.quantity },
    });
  }

  const summary = await buildCartSummary(req.user!.id);
  res.json(summary);
});

cartRouter.delete('/items/:gameId', async (req: AuthenticatedRequest, res: Response) => {
  const cart = await prisma.shoppingCart.findUnique({ where: { userId: req.user!.id } });
  if (cart) {
    await prisma.cartItem.deleteMany({
      where: { cartId: cart.id, gameId: paramStr(req.params.gameId) },
    });
  }
  const summary = await buildCartSummary(req.user!.id);
  res.json(summary);
});
