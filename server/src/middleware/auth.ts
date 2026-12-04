import type { Request, Response, NextFunction } from 'express';
import { verifyAccessToken } from '../lib/crypto.js';
import { prisma } from '../lib/prisma.js';

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
    emailVerified: boolean;
    adminRole?: string | null;
  };
}

function extractToken(req: Request): string | null {
  const cookieToken = req.cookies?.elyndor_token;
  if (cookieToken && typeof cookieToken === 'string') return cookieToken;
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  return null;
}

export async function optionalAuth(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction,
): Promise<void> {
  const token = extractToken(req);
  if (!token) {
    next();
    return;
  }

  const payload = verifyAccessToken(token);
  if (!payload) {
    next();
    return;
  }

  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    include: { adminRole: true },
  });

  if (user && user.status === 'ACTIVE') {
    req.user = {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
      adminRole: user.adminRole?.role ?? null,
    };
  }
  next();
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  await optionalAuth(req, res, () => {
    if (!req.user) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    next();
  });
}

export function requireAdmin(allowedRoles?: string[]) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    await requireAuth(req, res, () => {
      if (!req.user?.adminRole) {
        res.status(403).json({ error: 'Administrator privileges required' });
        return;
      }
      if (allowedRoles && allowedRoles.length > 0 && !allowedRoles.includes(req.user.adminRole)) {
        res.status(403).json({ error: 'Insufficient administrator role' });
        return;
      }
      next();
    });
  };
}
