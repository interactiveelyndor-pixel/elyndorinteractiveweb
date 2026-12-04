import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';

const app = createApp();

describe('Elyndor Store API Security & Routing', () => {
  it('responds healthy on GET /api/health', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
  });

  it('blocks unauthenticated access to protected routes', async () => {
    const endpoints = [
      { method: 'get', path: '/api/wishlist' },
      { method: 'get', path: '/api/cart' },
      { method: 'get', path: '/api/library' },
      { method: 'get', path: '/api/admin/analytics' },
      { method: 'post', path: '/api/checkout/create-order' },
    ] as const;

    for (const ep of endpoints) {
      const res = await (request(app) as any)[ep.method](ep.path);
      expect(res.status).toBe(401);
    }
  });

  it('rejects Razorpay webhooks with missing or invalid signature', async () => {
    const res = await request(app)
      .post('/api/checkout/webhook')
      .set('x-razorpay-signature', 'bad_signature')
      .send({ event: 'payment.captured' });
    expect(res.status).toBe(400);
  });

  it('validates registration payload before touching DB', async () => {
    const res = await request(app).post('/api/auth/register').send({
      email: 'not-an-email',
      password: '123',
      displayName: 'A',
    });
    expect(res.status).toBe(400);
  });
});
