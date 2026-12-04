import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { S3Client, PutObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '../config/env.js';

let s3Client: S3Client | null = null;

function getS3Client(): S3Client {
  if (!s3Client) {
    s3Client = new S3Client({
      region: env.s3Region,
      endpoint: env.s3Endpoint,
      credentials: {
        accessKeyId: env.s3AccessKeyId,
        secretAccessKey: env.s3SecretAccessKey,
      },
    });
  }
  return s3Client;
}

export async function uploadPrivateBuild(params: {
  storageKey: string;
  buffer: Buffer;
  contentType?: string;
}): Promise<{ sha256: string; sizeBytes: number }> {
  const sha256 = crypto.createHash('sha256').update(params.buffer).digest('hex');
  const sizeBytes = params.buffer.byteLength;

  if (env.storageProvider === 'local') {
    const absDir = path.resolve(env.localBuildsDir);
    const targetPath = path.resolve(absDir, params.storageKey);
    if (!targetPath.startsWith(absDir)) {
      throw new Error('Invalid storage key path traversal attempt');
    }
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, params.buffer);
    return { sha256, sizeBytes };
  }

  const client = getS3Client();
  await client.send(
    new PutObjectCommand({
      Bucket: env.s3Bucket,
      Key: params.storageKey,
      Body: params.buffer,
      ContentType: params.contentType || 'application/octet-stream',
      ACL: 'private',
    }),
  );

  return { sha256, sizeBytes };
}

export async function generateExpiringDownloadUrl(params: {
  storageKey: string;
  fileName: string;
  userId: string;
  buildId: string;
}): Promise<{ url: string; expiresAt: Date }> {
  const ttl = env.downloadUrlTtlSeconds;
  const expiresAt = new Date(Date.now() + ttl * 1000);

  if (env.storageProvider === 'local') {
    const exp = Math.floor(expiresAt.getTime() / 1000);
    const payload = `${params.buildId}:${params.userId}:${exp}`;
    const sig = crypto.createHmac('sha256', env.jwtSecret).update(payload).digest('hex');
    const url = `/api/library/downloads/stream?buildId=${encodeURIComponent(params.buildId)}&exp=${exp}&sig=${sig}`;
    return { url, expiresAt };
  }

  const client = getS3Client();
  const cmd = new GetObjectCommand({
    Bucket: env.s3Bucket,
    Key: params.storageKey,
    ResponseContentDisposition: `attachment; filename="${params.fileName.replace(/"/g, '')}"`,
  });
  const url = await getSignedUrl(client, cmd, { expiresIn: ttl });
  return { url, expiresAt };
}

export function verifyLocalDownloadSignature(params: {
  buildId: string;
  userId: string;
  exp: number;
  sig: string;
}): boolean {
  if (!params.exp || Date.now() > params.exp * 1000) return false;
  const payload = `${params.buildId}:${params.userId}:${params.exp}`;
  const expected = crypto.createHmac('sha256', env.jwtSecret).update(payload).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(params.sig || '', 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
