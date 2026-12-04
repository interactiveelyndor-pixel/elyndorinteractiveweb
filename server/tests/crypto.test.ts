import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  hashPassword,
  signAccessToken,
  verifyAccessToken,
  verifyPassword,
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
} from '../src/lib/crypto.js';
import { generateExpiringDownloadUrl, verifyLocalDownloadSignature } from '../src/lib/storage.js';

describe('Auth, Payment & Download Security Primitives', () => {
  it('hashes and verifies passwords safely', async () => {
    const hash = await hashPassword('ElyndorStrongPass!2026');
    expect(hash).not.toBe('ElyndorStrongPass!2026');
    expect(await verifyPassword('ElyndorStrongPass!2026', hash)).toBe(true);
    expect(await verifyPassword('wrong-pass', hash)).toBe(false);
  });

  it('signs and verifies JWT access tokens', () => {
    const token = signAccessToken('user_123', 'player@elyndorinteractive.in');
    const decoded = verifyAccessToken(token);
    expect(decoded?.sub).toBe('user_123');
    expect(decoded?.email).toBe('player@elyndorinteractive.in');
    expect(verifyAccessToken(token + 'tampered')).toBeNull();
  });

  it('verifies Razorpay payment HMAC-SHA256 signatures and rejects tampering', () => {
    const secret = 'rzp_test_secret_12345';
    const orderId = 'order_ABC123';
    const paymentId = 'pay_XYZ789';
    const validSig = crypto.createHmac('sha256', secret).update(`${orderId}|${paymentId}`).digest('hex');

    expect(
      verifyRazorpayPaymentSignature({
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: validSig,
        secret,
      }),
    ).toBe(true);

    expect(
      verifyRazorpayPaymentSignature({
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: '0'.repeat(64),
        secret,
      }),
    ).toBe(false);
  });

  it('verifies Razorpay webhook HMAC-SHA256 signatures', () => {
    const secret = 'whsec_test_999';
    const rawBody = JSON.stringify({ event: 'payment.captured' });
    const sig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

    expect(verifyRazorpayWebhookSignature({ rawBody, signatureHeader: sig, secret })).toBe(true);
    expect(verifyRazorpayWebhookSignature({ rawBody, signatureHeader: 'invalid', secret })).toBe(false);
  });

  it('generates and validates time-limited private download signatures', async () => {
    const signed = await generateExpiringDownloadUrl({
      storageKey: 'games/g1/1.0.0/Windows/game.zip',
      fileName: 'game.zip',
      userId: 'user_1',
      buildId: 'build_1',
    });
    const url = new URL('http://localhost:4000' + signed.url);
    const exp = parseInt(url.searchParams.get('exp') || '0', 10);
    const sig = url.searchParams.get('sig') || '';

    expect(verifyLocalDownloadSignature({ buildId: 'build_1', userId: 'user_1', exp, sig })).toBe(true);
    expect(verifyLocalDownloadSignature({ buildId: 'build_1', userId: 'other_user', exp, sig })).toBe(false);
    expect(verifyLocalDownloadSignature({ buildId: 'build_1', userId: 'user_1', exp: 1000, sig })).toBe(false);
  });
});
