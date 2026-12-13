const crypto = require('crypto');

const SESSION_SECRET = process.env.ELYNDOR_SESSION_SECRET || crypto.createHash('sha256').update('elyndor-marketplace-dev-secret-2026').digest('hex');
const WEBHOOK_SECRET = process.env.ELYNDOR_WEBHOOK_SECRET || 'elyndor_whsec_live_2026_9f8a7b6c5d4e';

function hashPassword(password, salt = null) {
    const useSalt = salt || crypto.randomBytes(16).toString('hex');
    const hash = crypto.pbkdf2Sync(String(password), useSalt, 100000, 64, 'sha512').toString('hex');
    return { salt: useSalt, hash };
}

function verifyPassword(password, salt, expectedHash) {
    if (!password || !salt || !expectedHash) return false;
    const { hash } = hashPassword(password, salt);
    const a = Buffer.from(hash, 'hex');
    const b = Buffer.from(expectedHash, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function generateToken(bytes = 32) {
    return crypto.randomBytes(bytes).toString('hex');
}

function signWebhookPayload(payloadObj) {
    const raw = typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj);
    return crypto.createHmac('sha256', WEBHOOK_SECRET).update(raw).digest('hex');
}

function verifyWebhookSignature(payloadObj, signature) {
    if (!signature) return false;
    const expected = signWebhookPayload(payloadObj);
    const a = Buffer.from(String(signature), 'hex');
    const b = Buffer.from(expected, 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

function sha256Buffer(buf) {
    return crypto.createHash('sha256').update(buf).digest('hex');
}

function sanitizeText(str, maxLen = 2000) {
    if (str === null || str === undefined) return '';
    return String(str).trim().slice(0, maxLen);
}

function isValidEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim());
}

// Simple sliding-window rate limiter
const rateBuckets = new Map();
function checkRateLimit(key, maxRequests = 120, windowMs = 60000) {
    const now = Date.now();
    let entry = rateBuckets.get(key);
    if (!entry || now > entry.resetAt) {
        entry = { count: 1, resetAt: now + windowMs };
        rateBuckets.set(key, entry);
        return true;
    }
    entry.count += 1;
    return entry.count <= maxRequests;
}

module.exports = {
    SESSION_SECRET,
    WEBHOOK_SECRET,
    hashPassword,
    verifyPassword,
    generateToken,
    signWebhookPayload,
    verifyWebhookSignature,
    sha256Buffer,
    sanitizeText,
    isValidEmail,
    checkRateLimit
};

