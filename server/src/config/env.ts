import dotenv from 'dotenv';

dotenv.config();

export const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '4000', 10),
  frontendUrl: process.env.FRONTEND_URL || 'https://elyndorinteractive.in',
  corsOrigins: (process.env.CORS_ORIGINS || 'https://elyndorinteractive.in,http://localhost:5500,http://127.0.0.1:5500,http://localhost:3000').split(',').map((s) => s.trim()),
  jwtSecret: process.env.JWT_SECRET || 'dev-only-change-in-production-min-32-chars',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  cookieDomain: process.env.COOKIE_DOMAIN || undefined,

  databaseUrl: process.env.DATABASE_URL || '',

  razorpayKeyId: process.env.RAZORPAY_KEY_ID || '',
  razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET || '',
  razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',

  storageProvider: (process.env.STORAGE_PROVIDER || 'local') as 's3' | 'r2' | 'local',
  s3Bucket: process.env.S3_BUCKET || '',
  s3Region: process.env.S3_REGION || 'auto',
  s3Endpoint: process.env.S3_ENDPOINT || undefined,
  s3AccessKeyId: process.env.S3_ACCESS_KEY_ID || '',
  s3SecretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
  localBuildsDir: process.env.LOCAL_BUILDS_DIR || './private_builds',
  downloadUrlTtlSeconds: parseInt(process.env.DOWNLOAD_URL_TTL_SECONDS || '300', 10),

  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
  emailFrom: process.env.EMAIL_FROM || 'no-reply@elyndorinteractive.in',
};
