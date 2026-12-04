import { Router, type Request, type Response } from 'express';
import Razorpay from 'razorpay';
import { z } from 'zod';
import { env } from '../config/env.js';
import { writeAuditLog } from '../lib/audit.js';
import {
  generateOpaqueToken,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from '../lib/crypto.js';
import { prisma } from '../lib/prisma.js';
import { paramStr } from '../lib/http.js';
import { type AuthenticatedRequest, requireAuth } from '../middleware/auth.js';
import { buildCartSummary } from './cart.js';

export const checkoutRouter = Router();

function getRazorpayClient(): Razorpay | null {
  if (!env.razorpayKeyId || !env.razorpayKeySecret) return null;
  return new Razorpay({
    key_id: env.razorpayKeyId,
    key_secret: env.razorpayKeySecret,
  });
}

/**
 * Idempotently marks an order as PAID, creates GameEntitlements, clears cart, and sends receipt notification.
 * Never creates duplicate entitlements even if called by both /verify and /webhook.
 */
async function fulfillPaidOrder(params: {
  orderId: string;
  providerPaymentId: string;
  providerSignature?: string;
  method?: string;
  gatewayFeePaise?: number;
  rawPayload?: unknown;
}) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({
      where: { id: params.orderId },
      include: { items: true },
    });
    if (!order) throw new Error('Order not found');

    // Update payment record idempotently
    await tx.payment.updateMany({
      where: { orderId: order.id },
      data: {
        providerPaymentId: params.providerPaymentId,
        providerSignature: params.providerSignature,
        status: 'CAPTURED',
        method: params.method ?? undefined,
        gatewayFeePaise: params.gatewayFeePaise ?? 0,
        rawPayload: (params.rawPayload as any) ?? undefined,
      },
    });

    if (order.status === 'PAID') {
      return order;
    }

    const updatedOrder = await tx.order.update({
      where: { id: order.id },
      data: {
        status: 'PAID',
        paidAt: new Date(),
        gatewayFeePaise: params.gatewayFeePaise ?? 0,
      },
      include: { items: true },
    });

    // Grant one entitlement per purchased game
    for (const item of order.items) {
      await tx.gameEntitlement.upsert({
        where: { userId_gameId: { userId: order.userId, gameId: item.gameId } },
        update: { isRevoked: false, orderId: order.id },
        create: {
          userId: order.userId,
          gameId: item.gameId,
          orderId: order.id,
          grantedBy: 'PURCHASE',
        },
      });
    }

    // Clear user's cart
    const cart = await tx.shoppingCart.findUnique({ where: { userId: order.userId } });
    if (cart) {
      await tx.cartItem.deleteMany({
        where: {
          cartId: cart.id,
          gameId: { in: order.items.map((i) => i.gameId) },
        },
      });
    }

    await tx.notification.create({
      data: {
        userId: order.userId,
        type: 'ORDER_RECEIPT',
        title: `Order ${order.orderNumber} Confirmed`,
        message: `Your purchase of ${order.items.map((i) => i.gameTitle).join(', ')} is complete and ready in My Library.`,
        linkUrl: '/library.html',
      },
    });

    return updatedOrder;
  });
}

checkoutRouter.post('/create-order', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const schema = z.object({
    promoCode: z.string().max(40).optional(),
    idempotencyKey: z.string().min(8).max(100).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid checkout request' });
    return;
  }

  if (parsed.data.idempotencyKey) {
    const existing = await prisma.order.findUnique({
      where: { idempotencyKey: parsed.data.idempotencyKey },
      include: { payments: true, items: true },
    });
    if (existing && existing.userId === req.user!.id) {
      res.json({
        order: existing,
        razorpayKeyId: env.razorpayKeyId || null,
        providerOrderId: existing.payments[0]?.providerOrderId ?? null,
      });
      return;
    }
  }

  const cartSummary = await buildCartSummary(req.user!.id, parsed.data.promoCode);
  if (cartSummary.items.length === 0) {
    res.status(400).json({ error: 'Your cart is empty' });
    return;
  }

  // Re-verify availability & duplicate ownership
  for (const item of cartSummary.items) {
    const purchasable =
      item.availability === 'AVAILABLE' || (item.availability === 'UPCOMING' && item.preorderEnabled);
    if (!purchasable) {
      res.status(400).json({ error: `"${item.title}" is not available for purchase` });
      return;
    }
    if (!item.allowMultipleKeys) {
      const owned = await prisma.gameEntitlement.findUnique({
        where: { userId_gameId: { userId: req.user!.id, gameId: item.gameId } },
      });
      if (owned && !owned.isRevoked) {
        res.status(409).json({ error: `You already own "${item.title}"` });
        return;
      }
    }
  }

  const orderNumber = `ELY-${Date.now().toString(36).toUpperCase()}-${generateOpaqueToken(3).toUpperCase()}`;

  // Free claim path (Rs. 0)
  if (cartSummary.totals.totalPaise === 0) {
    const freeOrder = await prisma.order.create({
      data: {
        orderNumber,
        userId: req.user!.id,
        status: 'PENDING',
        currency: 'INR',
        subtotalPaise: cartSummary.totals.subtotalPaise,
        discountPaise: cartSummary.totals.discountPaise,
        taxableValuePaise: 0,
        gstPaise: 0,
        totalPaise: 0,
        promoCode: cartSummary.appliedPromoCode,
        idempotencyKey: parsed.data.idempotencyKey,
        items: {
          create: cartSummary.items.map((i) => ({
            gameId: i.gameId,
            gameTitle: i.title,
            quantity: i.quantity,
            listedPricePaise: i.listedPricePaise,
            discountPaise: i.discountPaise,
            taxMode: i.taxMode,
            gstRateBps: i.gstRateBps,
            taxableValuePaise: 0,
            gstPaise: 0,
            finalTotalPaise: 0,
          })),
        },
      },
    });

    const paid = await fulfillPaidOrder({
      orderId: freeOrder.id,
      providerPaymentId: `free_${freeOrder.orderNumber}`,
      method: 'free_claim',
    });

    res.status(201).json({ order: paid, freeClaim: true });
    return;
  }

  const razorpay = getRazorpayClient();
  if (!razorpay) {
    res.status(503).json({
      error: 'Payment gateway is not configured yet. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.',
    });
    return;
  }

  const rpOrder = await razorpay.orders.create({
    amount: cartSummary.totals.totalPaise,
    currency: 'INR',
    receipt: orderNumber,
    notes: {
      userId: req.user!.id,
      orderNumber,
    },
  });

  const order = await prisma.order.create({
    data: {
      orderNumber,
      userId: req.user!.id,
      status: 'PENDING',
      currency: 'INR',
      subtotalPaise: cartSummary.totals.subtotalPaise,
      discountPaise: cartSummary.totals.discountPaise,
      taxableValuePaise: cartSummary.totals.taxableValuePaise,
      gstPaise: cartSummary.totals.gstPaise,
      totalPaise: cartSummary.totals.totalPaise,
      promoCode: cartSummary.appliedPromoCode,
      idempotencyKey: parsed.data.idempotencyKey,
      items: {
        create: cartSummary.items.map((i) => ({
          gameId: i.gameId,
          gameTitle: i.title,
          quantity: i.quantity,
          listedPricePaise: i.listedPricePaise,
          discountPaise: i.discountPaise,
          taxMode: i.taxMode,
          gstRateBps: i.gstRateBps,
          taxableValuePaise: i.taxableValuePaise,
          gstPaise: i.gstPaise,
          finalTotalPaise: i.finalTotalPaise,
        })),
      },
      payments: {
        create: {
          provider: 'RAZORPAY',
          providerOrderId: rpOrder.id,
          status: 'CREATED',
          amountPaise: cartSummary.totals.totalPaise,
          currency: 'INR',
        },
      },
    },
    include: { items: true, payments: true },
  });

  res.status(201).json({
    order,
    razorpayKeyId: env.razorpayKeyId,
    providerOrderId: rpOrder.id,
  });
});

checkoutRouter.post('/verify', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const schema = z.object({
    razorpayOrderId: z.string().min(1),
    razorpayPaymentId: z.string().min(1),
    razorpaySignature: z.string().min(1),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Missing Razorpay verification fields' });
    return;
  }

  const payment = await prisma.payment.findUnique({
    where: { providerOrderId: parsed.data.razorpayOrderId },
    include: { order: true },
  });

  if (!payment || payment.order.userId !== req.user!.id) {
    res.status(404).json({ error: 'Payment order not found' });
    return;
  }

  const isValid = verifyRazorpayPaymentSignature({
    razorpayOrderId: parsed.data.razorpayOrderId,
    razorpayPaymentId: parsed.data.razorpayPaymentId,
    razorpaySignature: parsed.data.razorpaySignature,
  });

  if (!isValid) {
    await prisma.payment.update({
      where: { id: payment.id },
      data: { status: 'FAILED', failureReason: 'Invalid HMAC signature' },
    });
    res.status(400).json({ error: 'Payment signature verification failed' });
    return;
  }

  const order = await fulfillPaidOrder({
    orderId: payment.orderId,
    providerPaymentId: parsed.data.razorpayPaymentId,
    providerSignature: parsed.data.razorpaySignature,
  });

  await writeAuditLog({
    actorUserId: req.user!.id,
    action: 'PAYMENT_VERIFIED',
    entityType: 'Order',
    entityId: order.id,
    ipAddress: req.ip,
  });

  res.json({ ok: true, order });
});

checkoutRouter.post('/webhook', async (req: Request, res: Response) => {
  const signatureHeader = String(req.headers['x-razorpay-signature'] || '');
  const rawBody = (req as any).rawBody as Buffer | string | undefined;

  if (!rawBody || !verifyRazorpayWebhookSignature({ rawBody, signatureHeader })) {
    res.status(400).json({ error: 'Invalid webhook signature' });
    return;
  }

  const event = typeof rawBody === 'string' ? JSON.parse(rawBody) : JSON.parse(rawBody.toString('utf8'));
  const eventType = event?.event as string;
  const paymentEntity = event?.payload?.payment?.entity;

  if (eventType === 'payment.captured' && paymentEntity?.order_id) {
    const payment = await prisma.payment.findUnique({
      where: { providerOrderId: paymentEntity.order_id },
    });
    if (payment) {
      await fulfillPaidOrder({
        orderId: payment.orderId,
        providerPaymentId: paymentEntity.id,
        method: paymentEntity.method,
        gatewayFeePaise: paymentEntity.fee || 0,
        rawPayload: event,
      });
    }
  } else if (eventType === 'payment.failed' && paymentEntity?.order_id) {
    const payment = await prisma.payment.findUnique({
      where: { providerOrderId: paymentEntity.order_id },
    });
    if (payment) {
      await prisma.$transaction([
        prisma.payment.update({
          where: { id: payment.id },
          data: {
            providerPaymentId: paymentEntity.id,
            status: 'FAILED',
            failureReason: paymentEntity.error_description || 'Payment failed',
            rawPayload: event,
          },
        }),
        prisma.order.updateMany({
          where: { id: payment.orderId, status: 'PENDING' },
          data: { status: 'FAILED' },
        }),
      ]);
    }
  }

  res.json({ received: true });
});

checkoutRouter.get('/orders', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const orders = await prisma.order.findMany({
    where: { userId: req.user!.id },
    include: { items: true, payments: { select: { status: true, method: true, providerPaymentId: true } } },
    orderBy: { createdAt: 'desc' },
  });
  res.json({ orders });
});

checkoutRouter.get('/orders/:orderNumber', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
  const order = await prisma.order.findUnique({
    where: { orderNumber: paramStr(req.params.orderNumber) },
    include: { items: true, payments: true },
  });
  if (!order || order.userId !== req.user!.id) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }
  res.json({ order });
});
