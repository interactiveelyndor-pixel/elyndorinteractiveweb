import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

export interface AuthJwtPayload {
  sub: string;
  email: string;
  type: 'access';
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 12);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export function generateOpaqueToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('hex');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function signAccessToken(userId: string, email: string): string {
  return jwt.sign({ sub: userId, email, type: 'access' } satisfies AuthJwtPayload, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'],
  });
}

export function verifyAccessToken(token: string): AuthJwtPayload | null {
  try {
    const decoded = jwt.verify(token, env.jwtSecret) as AuthJwtPayload;
    if (decoded.type !== 'access' || !decoded.sub) return null;
    return decoded;
  } catch {
    return null;
  }
}

export function verifyRazorpayPaymentSignature(params: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
  secret?: string;
}): boolean {
  const secret = params.secret ?? env.razorpayKeySecret;
  if (!secret) return false;
  const payload = `${params.razorpayOrderId}|${params.razorpayPaymentId}`;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return timingSafeHexEqual(expected, params.razorpaySignature);
}

export function verifyRazorpayWebhookSignature(params: {
  rawBody: string | Buffer;
  signatureHeader: string;
  secret?: string;
}): boolean {
  const secret = params.secret ?? env.razorpayWebhookSecret;
  if (!secret || !params.signatureHeader) return false;
  const expected = crypto.createHmac('sha256', secret).update(params.rawBody).digest('hex');
  return timingSafeHexEqual(expected, params.signatureHeader);
}

function timingSafeHexEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
