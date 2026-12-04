import fs from 'node:fs';
import path from 'node:path';
import { Router, type Response } from 'express';
import { env } from '../config/env.js';
import { prisma } from '../lib/prisma.js';
import { paramStr } from '../lib/http.js';
import { generateExpiringDownloadUrl, verifyLocalDownloadSignature } from '../lib/storage.js';
import { type AuthenticatedRequest, requireAuth } from '../middleware/auth.js';

export const libraryRouter = Router();

libraryRouter.use(requireAuth);

libraryRouter.get('/', async (req: AuthenticatedRequest, res: Response) => {
  const entitlements = await prisma.gameEntitlement.findMany({
    where: { userId: req.user!.id, isRevoked: false },
    orderBy: { grantedAt: 'desc' },
    include: {
      game: {
        include: {
          builds: {
            where: { isActive: true },
            orderBy: { createdAt: 'desc' },
          },
        },
      },
    },
  });

  const library = entitlements.map((ent) => ({
    entitlementId: ent.id,
    grantedAt: ent.grantedAt,
    grantedBy: ent.grantedBy,
    game: {
      id: ent.game.id,
      slug: ent.game.slug,
      title: ent.game.title,
      coverImageUrl: ent.game.coverImageUrl,
      currentVersion: ent.game.currentVersion,
      platforms: ent.game.platforms,
      externalStoreUrl: ent.game.externalStoreUrl,
      builds: ent.game.builds.map((b) => ({
        id: b.id,
        version: b.version,
        platform: b.platform,
        fileName: b.fileName,
        fileSizeBytes: Number(b.fileSizeBytes),
        sha256: b.sha256,
        changelog: b.changelog,
        createdAt: b.createdAt,
      })),
    },
  }));

  res.json({ library });
});

libraryRouter.post('/:gameId/download', async (req: AuthenticatedRequest, res: Response) => {
  const gameId = paramStr(req.params.gameId);
  const entitlement = await prisma.gameEntitlement.findUnique({
    where: { userId_gameId: { userId: req.user!.id, gameId } },
  });

  if (!entitlement || entitlement.isRevoked) {
    res.status(403).json({ error: 'You do not own a valid license for this game' });
    return;
  }

  const buildId = typeof req.body?.buildId === 'string' ? req.body.buildId : undefined;
  const build = buildId
    ? await prisma.gameBuild.findFirst({
        where: { id: buildId, gameId, isActive: true },
      })
    : await prisma.gameBuild.findFirst({
        where: { gameId, isActive: true },
        orderBy: { createdAt: 'desc' },
      });

  if (!build) {
    res.status(404).json({ error: 'No active downloadable build available for this game' });
    return;
  }

  const signed = await generateExpiringDownloadUrl({
    storageKey: build.storageKey,
    fileName: build.fileName,
    userId: req.user!.id,
    buildId: build.id,
  });

  await prisma.download.create({
    data: {
      userId: req.user!.id,
      gameId,
      buildId: build.id,
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'] || null,
    },
  });

  res.json({
    downloadUrl: signed.url,
    expiresAt: signed.expiresAt,
    fileName: build.fileName,
    version: build.version,
    sha256: build.sha256,
  });
});

libraryRouter.get('/downloads/stream', async (req: AuthenticatedRequest, res: Response) => {
  const buildId = String(req.query.buildId || '');
  const exp = parseInt(String(req.query.exp || '0'), 10);
  const sig = String(req.query.sig || '');

  if (!verifyLocalDownloadSignature({ buildId, userId: req.user!.id, exp, sig })) {
    res.status(403).json({ error: 'Download link expired or invalid' });
    return;
  }

  const build = await prisma.gameBuild.findUnique({ where: { id: buildId } });
  if (!build || !build.isActive) {
    res.status(404).json({ error: 'Build not found' });
    return;
  }

  const entitlement = await prisma.gameEntitlement.findUnique({
    where: { userId_gameId: { userId: req.user!.id, gameId: build.gameId } },
  });
  if (!entitlement || entitlement.isRevoked) {
    res.status(403).json({ error: 'Ownership verification failed' });
    return;
  }

  const absDir = path.resolve(env.localBuildsDir);
  const filePath = path.resolve(absDir, build.storageKey);
  if (!filePath.startsWith(absDir) || !fs.existsSync(filePath)) {
    res.status(404).json({ error: 'Build file missing on storage' });
    return;
  }

  res.download(filePath, build.fileName);
});
