const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');
const { db, BUILDS_DIR } = require('./db');
const {
    hashPassword,
    verifyPassword,
    generateToken,
    signWebhookPayload,
    verifyWebhookSignature,
    sha256Buffer,
    sanitizeText,
    isValidEmail,
    checkRateLimit
} = require('./security');

const PORT = parseInt(process.env.PORT || '3000', 10);
const ROOT_DIR = path.resolve(__dirname, '..');

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon',
    '.mp4': 'video/mp4',
    '.webm': 'video/webm',
    '.txt': 'text/plain; charset=utf-8',
    '.xml': 'application/xml; charset=utf-8'
};

function sendJson(res, status, data, extraHeaders = {}) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
        ...extraHeaders
    });
    res.end(body);
}

function parseCookies(req) {
    const header = req.headers.cookie || '';
    const cookies = {};
    header.split(';').forEach(part => {
        const idx = part.indexOf('=');
        if (idx > -1) {
            const k = part.slice(0, idx).trim();
            const v = part.slice(idx + 1).trim();
            cookies[k] = decodeURIComponent(v);
        }
    });
    return cookies;
}

function readBody(req, maxBytes = 2 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
        let size = 0;
        const chunks = [];
        req.on('data', chunk => {
            size += chunk.length;
            if (size > maxBytes) {
                reject(new Error('Payload too large'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            if (!raw) return resolve({});
            try {
                resolve(JSON.parse(raw));
            } catch (e) {
                reject(new Error('Invalid JSON payload'));
            }
        });
        req.on('error', reject);
    });
}

function getClientIp(req) {
    return (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1').split(',')[0].trim();
}

function getAuthUser(req) {
    const cookies = parseCookies(req);
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const token = cookies.elyndor_session || bearer;
    if (!token) return null;

    const session = db.prepare(`
        SELECT s.token, s.csrf_token, s.expires_at, u.*
        FROM sessions s
        JOIN users u ON u.id = s.user_id
        WHERE s.token = ? AND datetime(s.expires_at) > datetime('now')
    `).get(token);

    if (!session || session.status !== 'active') return null;
    return session;
}

function createSession(userId) {
    const token = generateToken(32);
    const csrfToken = generateToken(16);
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().replace('T', ' ').slice(0, 19);
    db.prepare('INSERT INTO sessions (token, user_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)').run(token, userId, csrfToken, expiresAt);
    return { token, csrfToken, expiresAt };
}

function logAudit(actorId, action, targetType, targetId, details, ip) {
    try {
        db.prepare(`
            INSERT INTO audit_logs (actor_id, action, target_type, target_id, details_json, ip_address)
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(actorId || null, action, targetType || '', String(targetId || ''), JSON.stringify(details || {}), ip || '');
    } catch (e) {}
}

function notifyUser(userId, type, title, message, link = '') {
    db.prepare('INSERT INTO notifications (user_id, type, title, message, link) VALUES (?, ?, ?, ?, ?)').run(
        userId, type, title, message, link
    );
}

function grantXpAndCheckAchievements(userId, xpGain = 0) {
    if (xpGain > 0) {
        const user = db.prepare('SELECT xp, level FROM users WHERE id = ?').get(userId);
        if (user) {
            const newXp = user.xp + xpGain;
            const newLevel = Math.max(1, Math.floor(newXp / 250) + 1);
            db.prepare('UPDATE users SET xp = ?, level = ?, updated_at = datetime(\'now\') WHERE id = ?').run(newXp, newLevel, userId);
        }
    }

    const libCount = db.prepare('SELECT COUNT(*) as c FROM library_items WHERE user_id = ?').get(userId).c;
    const revCount = db.prepare('SELECT COUNT(*) as c FROM reviews WHERE user_id = ?').get(userId).c;
    const postCount = db.prepare('SELECT COUNT(*) as c FROM community_posts WHERE user_id = ?').get(userId).c;
    const wishCount = db.prepare(`
        SELECT COUNT(*) as c FROM wishlist_items wi
        JOIN wishlists w ON w.id = wi.wishlist_id
        WHERE w.user_id = ?
    `).get(userId).c;

    const allAchievements = db.prepare('SELECT * FROM achievements').all();
    for (const ach of allAchievements) {
        const hasIt = db.prepare('SELECT 1 FROM user_achievements WHERE user_id = ? AND achievement_id = ?').get(userId, ach.id);
        if (hasIt) continue;

        let met = false;
        if (ach.condition_type === 'library_count' && libCount >= ach.condition_value) met = true;
        if (ach.condition_type === 'review_count' && revCount >= ach.condition_value) met = true;
        if (ach.condition_type === 'post_count' && postCount >= ach.condition_value) met = true;
        if (ach.condition_type === 'wishlist_count' && wishCount >= ach.condition_value) met = true;

        if (met) {
            db.prepare('INSERT INTO user_achievements (user_id, achievement_id) VALUES (?, ?)').run(userId, ach.id);
            db.prepare('UPDATE users SET xp = xp + ? WHERE id = ?').run(ach.xp_reward, userId);
            notifyUser(userId, 'achievement', `Achievement Unlocked: ${ach.title}`, `${ach.description} (+${ach.xp_reward} XP)`, '#dashboard');
        }
    }
}

function formatProduct(p) {
    if (!p) return null;
    return {
        ...p,
        features: JSON.parse(p.features_json || '[]'),
        specs: JSON.parse(p.specs_json || '{}'),
        tags: JSON.parse(p.tags_json || '[]'),
        platforms: JSON.parse(p.platforms_json || '[]'),
        gallery: JSON.parse(p.gallery_json || '[]')
    };
}

function sanitizePublicUser(u) {
    if (!u) return null;
    return {
        id: u.id,
        username: u.username,
        email: u.email,
        role: u.role,
        display_name: u.display_name,
        avatar_url: u.avatar_url,
        bio: u.bio,
        location: u.location,
        email_verified: Boolean(u.email_verified),
        two_factor_enabled: Boolean(u.two_factor_enabled),
        privacy_profile: u.privacy_profile,
        status: u.status,
        xp: u.xp,
        level: u.level,
        streak_days: u.streak_days,
        created_at: u.created_at
    };
}

function serveStatic(req, res, pathname) {
    let relPath = pathname === '/' ? '/index.html' : pathname;
    const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(ROOT_DIR, safePath);

    if (!fullPath.startsWith(ROOT_DIR) || fullPath.includes(`${path.sep}server${path.sep}`)) {
        res.writeHead(403);
        return res.end('Forbidden');
    }

    fs.stat(fullPath, (err, stats) => {
        if (err || !stats.isFile()) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            return res.end('Not Found');
        }
        const ext = path.extname(fullPath).toLowerCase();
        res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': 'no-cache'
        });
        fs.createReadStream(fullPath).pipe(res);
    });
}

async function handleApi(req, res, parsedUrl) {
    const pathname = parsedUrl.pathname;
    const method = req.method;
    const ip = getClientIp(req);

    // Rate limiting
    if (!checkRateLimit(`${ip}:${pathname.split('/').slice(0, 4).join('/')}`, 180, 60000)) {
        return sendJson(res, 429, { error: 'Too many requests. Please slow down.' });
    }

    const user = getAuthUser(req);

    // ========================
    // 1. AUTHENTICATION & PROFILE
    // ========================
    if (pathname === '/api/auth/me' && method === 'GET') {
        if (!user) return sendJson(res, 200, { user: null });
        const seller = db.prepare('SELECT * FROM seller_profiles WHERE user_id = ?').get(user.id);
        return sendJson(res, 200, {
            user: sanitizePublicUser(user),
            csrfToken: user.csrf_token,
            sellerProfile: seller || null
        });
    }

    if (pathname === '/api/auth/register' && method === 'POST') {
        const body = await readBody(req);
        const username = sanitizeText(body.username, 32).toLowerCase().replace(/[^a-z0-9_]/g, '');
        const email = sanitizeText(body.email, 120).toLowerCase();
        const password = String(body.password || '');
        const displayName = sanitizeText(body.display_name || body.username, 60);

        if (!username || username.length < 3) return sendJson(res, 400, { error: 'Username must be at least 3 alphanumeric characters.' });
        if (!isValidEmail(email)) return sendJson(res, 400, { error: 'Valid email address is required.' });
        if (password.length < 6) return sendJson(res, 400, { error: 'Password must be at least 6 characters.' });

        const exists = db.prepare('SELECT id FROM users WHERE email = ? OR username = ?').get(email, username);
        if (exists) return sendJson(res, 409, { error: 'Email or username already registered.' });

        const { salt, hash } = hashPassword(password);
        const verToken = generateToken(16);
        const result = db.prepare(`
            INSERT INTO users (username, email, password_hash, password_salt, role, display_name, verification_token)
            VALUES (?, ?, ?, ?, 'customer', ?, ?)
        `).run(username, email, hash, salt, displayName, verToken);

        const newUserId = result.lastInsertRowid;
        db.prepare('INSERT INTO wishlists (user_id, name, is_public, share_slug) VALUES (?, ?, 1, ?)').run(
            newUserId, 'My Wishlist', `wl-${username}-${Date.now().toString(36)}`
        );
        notifyUser(newUserId, 'security', 'Verify Your Email', `Use verification code ${verToken.slice(0, 8)} to verify your account.`, '#dashboard');
        logAudit(newUserId, 'user_register', 'user', newUserId, { email }, ip);

        const session = createSession(newUserId);
        const newUser = db.prepare('SELECT * FROM users WHERE id = ?').get(newUserId);
        return sendJson(res, 201, {
            user: sanitizePublicUser(newUser),
            csrfToken: session.csrfToken,
            verificationPreviewCode: verToken.slice(0, 8)
        }, {
            'Set-Cookie': `elyndor_session=${encodeURIComponent(session.token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 86400}`
        });
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
        const body = await readBody(req);
        const identifier = sanitizeText(body.identifier || body.email, 120).toLowerCase();
        const password = String(body.password || '');

        const found = db.prepare('SELECT * FROM users WHERE lower(email) = ? OR lower(username) = ?').get(identifier, identifier);
        if (!found || !verifyPassword(password, found.password_salt, found.password_hash)) {
            return sendJson(res, 401, { error: 'Invalid email/username or password.' });
        }
        if (found.status === 'suspended') {
            return sendJson(res, 403, { error: 'Your account has been suspended by an administrator.' });
        }

        const session = createSession(found.id);
        logAudit(found.id, 'user_login', 'user', found.id, {}, ip);
        const seller = db.prepare('SELECT * FROM seller_profiles WHERE user_id = ?').get(found.id);
        return sendJson(res, 200, {
            user: sanitizePublicUser(found),
            csrfToken: session.csrfToken,
            sellerProfile: seller || null
        }, {
            'Set-Cookie': `elyndor_session=${encodeURIComponent(session.token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 86400}`
        });
    }

    if (pathname === '/api/auth/google' && method === 'POST') {
        const body = await readBody(req);
        const email = sanitizeText(body.email || 'google.player@elyndorinteractive.in', 120).toLowerCase();
        const displayName = sanitizeText(body.display_name || 'Google Player', 60);
        if (!isValidEmail(email)) return sendJson(res, 400, { error: 'Invalid Google account email.' });

        let found = db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email);
        if (!found) {
            const baseUser = email.split('@')[0].replace(/[^a-z0-9_]/g, '').slice(0, 20) || 'gplayer';
            const uname = `${baseUser}_${Math.floor(100 + Math.random() * 900)}`;
            const pwd = hashPassword(generateToken(24));
            const resUser = db.prepare(`
                INSERT INTO users (username, email, password_hash, password_salt, role, display_name, email_verified, google_id)
                VALUES (?, ?, ?, ?, 'customer', ?, 1, ?)
            `).run(uname, email, pwd.hash, pwd.salt, displayName, `google_${generateToken(8)}`);
            const uid = resUser.lastInsertRowid;
            db.prepare('INSERT INTO wishlists (user_id, name, is_public, share_slug) VALUES (?, ?, 1, ?)').run(
                uid, 'My Wishlist', `wl-${uname}`
            );
            found = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
        }
        if (found.status === 'suspended') return sendJson(res, 403, { error: 'Account suspended.' });

        const session = createSession(found.id);
        logAudit(found.id, 'user_google_login', 'user', found.id, { email }, ip);
        return sendJson(res, 200, {
            user: sanitizePublicUser(found),
            csrfToken: session.csrfToken
        }, {
            'Set-Cookie': `elyndor_session=${encodeURIComponent(session.token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${7 * 86400}`
        });
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
        const cookies = parseCookies(req);
        if (cookies.elyndor_session) {
            db.prepare('DELETE FROM sessions WHERE token = ?').run(cookies.elyndor_session);
        }
        return sendJson(res, 200, { ok: true }, {
            'Set-Cookie': 'elyndor_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'
        });
    }

    if (pathname === '/api/auth/verify-email' && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required.' });
        db.prepare('UPDATE users SET email_verified = 1, verification_token = \'\' WHERE id = ?').run(user.id);
        notifyUser(user.id, 'security', 'Email Verified', 'Your email address has been verified.', '#dashboard');
        return sendJson(res, 200, { ok: true, email_verified: true });
    }

    if (pathname === '/api/auth/forgot-password' && method === 'POST') {
        const body = await readBody(req);
        const email = sanitizeText(body.email, 120).toLowerCase();
        const found = db.prepare('SELECT id FROM users WHERE lower(email) = ?').get(email);
        if (found) {
            const resetTok = generateToken(16);
            const exp = new Date(Date.now() + 3600 * 1000).toISOString().replace('T', ' ').slice(0, 19);
            db.prepare('INSERT INTO password_resets (token, user_id, expires_at) VALUES (?, ?, ?)').run(resetTok, found.id, exp);
            return sendJson(res, 200, { ok: true, message: 'Password reset token generated.', resetTokenPreview: resetTok });
        }
        return sendJson(res, 200, { ok: true, message: 'If that email exists, a reset link has been sent.' });
    }

    if (pathname === '/api/auth/reset-password' && method === 'POST') {
        const body = await readBody(req);
        const token = sanitizeText(body.token, 128);
        const newPassword = String(body.new_password || '');
        if (newPassword.length < 6) return sendJson(res, 400, { error: 'New password must be at least 6 characters.' });
        const row = db.prepare('SELECT * FROM password_resets WHERE token = ? AND used = 0 AND datetime(expires_at) > datetime(\'now\')').get(token);
        if (!row) return sendJson(res, 400, { error: 'Invalid or expired reset token.' });
        const { salt, hash } = hashPassword(newPassword);
        db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(hash, salt, row.user_id);
        db.prepare('UPDATE password_resets SET used = 1 WHERE token = ?').run(token);
        return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/auth/2fa/toggle' && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Unauthorized' });
        const nextVal = user.two_factor_enabled ? 0 : 1;
        db.prepare('UPDATE users SET two_factor_enabled = ? WHERE id = ?').run(nextVal, user.id);
        notifyUser(user.id, 'security', `2FA ${nextVal ? 'Enabled' : 'Disabled'}`, `Two-factor authentication has been ${nextVal ? 'enabled' : 'disabled'} on your account.`, '#dashboard');
        return sendJson(res, 200, { two_factor_enabled: Boolean(nextVal) });
    }

    if (pathname === '/api/profile' && method === 'PUT') {
        if (!user) return sendJson(res, 401, { error: 'Unauthorized' });
        const body = await readBody(req);
        const displayName = sanitizeText(body.display_name || user.display_name, 60);
        const bio = sanitizeText(body.bio ?? user.bio, 400);
        const location = sanitizeText(body.location ?? user.location, 80);
        const avatarUrl = sanitizeText(body.avatar_url || user.avatar_url, 500);
        const privacy = ['public', 'private'].includes(body.privacy_profile) ? body.privacy_profile : user.privacy_profile;

        db.prepare(`
            UPDATE users SET display_name = ?, bio = ?, location = ?, avatar_url = ?, privacy_profile = ?, updated_at = datetime('now')
            WHERE id = ?
        `).run(displayName, bio, location, avatarUrl, privacy, user.id);

        const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
        return sendJson(res, 200, { user: sanitizePublicUser(updated) });
    }

    if (pathname === '/api/profile/password' && method === 'PUT') {
        if (!user) return sendJson(res, 401, { error: 'Unauthorized' });
        const body = await readBody(req);
        if (!verifyPassword(String(body.current_password || ''), user.password_salt, user.password_hash)) {
            return sendJson(res, 400, { error: 'Current password is incorrect.' });
        }
        const np = String(body.new_password || '');
        if (np.length < 6) return sendJson(res, 400, { error: 'New password must be at least 6 characters.' });
        const { salt, hash } = hashPassword(np);
        db.prepare('UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?').run(hash, salt, user.id);
        notifyUser(user.id, 'security', 'Password Changed', 'Your account password was updated.', '#dashboard');
        return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/profile' && method === 'DELETE') {
        if (!user) return sendJson(res, 401, { error: 'Unauthorized' });
        if (user.role === 'administrator') return sendJson(res, 400, { error: 'Primary administrator account cannot be deleted.' });
        db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
        return sendJson(res, 200, { ok: true }, {
            'Set-Cookie': 'elyndor_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0'
        });
    }

    // ========================
    // 2. CATALOGUE & PRODUCTS
    // ========================
    if (pathname === '/api/products' && method === 'GET') {
        const q = parsedUrl.query || {};
        const search = sanitizeText(q.q || '', 100).toLowerCase();
        const category = sanitizeText(q.category || '', 60);
        const type = sanitizeText(q.type || '', 30);
        const status = sanitizeText(q.status || '', 30);
        const sort = sanitizeText(q.sort || 'featured', 30);
        const maxPrice = q.maxPrice !== undefined && q.maxPrice !== '' ? Number(q.maxPrice) : null;
        const minRating = q.minRating !== undefined && q.minRating !== '' ? Number(q.minRating) : null;
        const discountedOnly = q.discounted === 'true';

        let sql = `SELECT * FROM products WHERE approval_status = 'approved'`;
        const params = [];

        if (search) {
            sql += ` AND (lower(title) LIKE ? OR lower(description) LIKE ? OR lower(developer) LIKE ? OR lower(tags_json) LIKE ? OR lower(category) LIKE ?)`;
            const like = `%${search}%`;
            params.push(like, like, like, like, like);
        }
        if (category && category !== 'all') {
            sql += ` AND category = ?`;
            params.push(category);
        }
        if (type && type !== 'all') {
            sql += ` AND product_type = ?`;
            params.push(type);
        }
        if (status && status !== 'all') {
            sql += ` AND availability_status = ?`;
            params.push(status);
        }
        if (maxPrice !== null && !isNaN(maxPrice)) {
            sql += ` AND final_price_inr <= ?`;
            params.push(maxPrice);
        }
        if (minRating !== null && !isNaN(minRating)) {
            sql += ` AND rating_avg >= ?`;
            params.push(minRating);
        }
        if (discountedOnly) {
            sql += ` AND discount_pct > 0`;
        }

        const orderMap = {
            featured: 'is_featured DESC, is_trending DESC, purchases_count DESC',
            trending: 'is_trending DESC, views_count DESC',
            popular: 'purchases_count DESC, views_count DESC',
            newest: 'created_at DESC',
            price_asc: 'final_price_inr ASC',
            price_desc: 'final_price_inr DESC',
            rating: 'rating_avg DESC, rating_count DESC'
        };
        sql += ` ORDER BY ${orderMap[sort] || orderMap.featured}`;

        const rows = db.prepare(sql).all(...params).map(formatProduct);
        const showPricesVal = db.prepare('SELECT value FROM platform_settings WHERE key = ?').get('show_prices')?.value;
        const showPrices = showPricesVal === 'true';
        return sendJson(res, 200, { products: rows, total: rows.length, showPrices });
    }

    if (pathname === '/api/marketplace-config' && method === 'GET') {
        const raw = db.prepare('SELECT value FROM platform_settings WHERE key = ?').get('marketplace_config')?.value;
        let config = null;
        try { if (raw) config = JSON.parse(raw); } catch (e) {}
        return sendJson(res, 200, { config });
    }

    if (pathname.startsWith('/api/products/') && method === 'GET') {
        const parts = pathname.split('/');
        const id = parts[3];
        if (parts.length === 4 && id) {
            const prod = db.prepare('SELECT * FROM products WHERE id = ? OR slug = ?').get(id, id);
            if (!prod) return sendJson(res, 404, { error: 'Product not found' });

            db.prepare('UPDATE products SET views_count = views_count + 1 WHERE id = ?').run(prod.id);
            const versions = db.prepare('SELECT * FROM product_versions WHERE product_id = ? ORDER BY created_at DESC').all(prod.id);
            const reviews = db.prepare(`
                SELECT r.*, u.username, u.display_name, u.avatar_url, u.level
                FROM reviews r
                JOIN users u ON u.id = r.user_id
                WHERE r.product_id = ? AND r.status != 'removed'
                ORDER BY r.helpful_count DESC, r.created_at DESC
            `).all(prod.id);
            const related = db.prepare(`
                SELECT * FROM products WHERE id != ? AND approval_status = 'approved'
                ORDER BY (CASE WHEN category = ? THEN 1 ELSE 0 END) DESC, is_featured DESC LIMIT 4
            `).all(prod.id, prod.category).map(formatProduct);

            const owned = user ? Boolean(db.prepare('SELECT 1 FROM library_items WHERE user_id = ? AND product_id = ?').get(user.id, prod.id)) : false;

            return sendJson(res, 200, {
                product: formatProduct(prod),
                versions,
                reviews,
                related,
                owned
            });
        }
    }

    // ========================
    // 3. WISHLISTS
    // ========================
    if (pathname === '/api/wishlists' && method === 'GET') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const lists = db.prepare('SELECT * FROM wishlists WHERE user_id = ? ORDER BY created_at ASC').all(user.id);
        for (const wl of lists) {
            wl.items = db.prepare(`
                SELECT wi.*, p.title, p.subtitle, p.cover_image, p.price_inr, p.discount_pct, p.final_price_inr, p.availability_status, p.category
                FROM wishlist_items wi
                JOIN products p ON p.id = wi.product_id
                WHERE wi.wishlist_id = ?
                ORDER BY wi.created_at DESC
            `).all(wl.id);
        }
        return sendJson(res, 200, { wishlists: lists });
    }

    if (pathname === '/api/wishlists' && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const body = await readBody(req);
        const name = sanitizeText(body.name, 60) || 'New Wishlist';
        const isPublic = body.is_public === false ? 0 : 1;
        const slug = `wl-${user.username}-${Date.now().toString(36)}`;
        const info = db.prepare('INSERT INTO wishlists (user_id, name, is_public, share_slug) VALUES (?, ?, ?, ?)').run(user.id, name, isPublic, slug);
        return sendJson(res, 201, { id: info.lastInsertRowid, name, share_slug: slug });
    }

    if (pathname === '/api/wishlists/items' && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const body = await readBody(req);
        const productId = sanitizeText(body.product_id, 64);
        const prod = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
        if (!prod) return sendJson(res, 404, { error: 'Product not found' });

        let wlId = body.wishlist_id ? Number(body.wishlist_id) : null;
        if (!wlId) {
            let wl = db.prepare('SELECT id FROM wishlists WHERE user_id = ? ORDER BY id ASC LIMIT 1').get(user.id);
            if (!wl) {
                const info = db.prepare('INSERT INTO wishlists (user_id, name, is_public, share_slug) VALUES (?, ?, 1, ?)').run(
                    user.id, 'My Wishlist', `wl-${user.username}-${Date.now().toString(36)}`
                );
                wl = { id: info.lastInsertRowid };
            }
            wlId = wl.id;
        }
        const ownerCheck = db.prepare('SELECT id FROM wishlists WHERE id = ? AND user_id = ?').get(wlId, user.id);
        if (!ownerCheck) return sendJson(res, 403, { error: 'Forbidden' });

        db.prepare('INSERT OR IGNORE INTO wishlist_items (wishlist_id, product_id, added_price_inr) VALUES (?, ?, ?)').run(
            wlId, productId, prod.final_price_inr
        );
        grantXpAndCheckAchievements(user.id, 10);
        return sendJson(res, 200, { ok: true });
    }

    if (pathname.startsWith('/api/wishlists/items/') && method === 'DELETE') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const productId = pathname.split('/')[4];
        db.prepare(`
            DELETE FROM wishlist_items WHERE product_id = ? AND wishlist_id IN (SELECT id FROM wishlists WHERE user_id = ?)
        `).run(productId, user.id);
        return sendJson(res, 200, { ok: true });
    }

    if (pathname.startsWith('/api/wishlists/shared/') && method === 'GET') {
        const slug = pathname.split('/')[4];
        const wl = db.prepare(`
            SELECT w.*, u.username, u.display_name FROM wishlists w
            JOIN users u ON u.id = w.user_id
            WHERE w.share_slug = ? AND w.is_public = 1
        `).get(slug);
        if (!wl) return sendJson(res, 404, { error: 'Shared wishlist not found or private' });
        wl.items = db.prepare(`
            SELECT wi.*, p.title, p.cover_image, p.final_price_inr, p.discount_pct, p.availability_status
            FROM wishlist_items wi JOIN products p ON p.id = wi.product_id WHERE wi.wishlist_id = ?
        `).all(wl.id);
        return sendJson(res, 200, { wishlist: wl });
    }

    // ========================
    // 4. CART & CHECKOUT
    // ========================
    if (pathname === '/api/cart' && method === 'GET') {
        if (!user) return sendJson(res, 200, { items: [], subtotal: 0, tax: 0, total: 0 });
        const items = db.prepare(`
            SELECT ci.product_id, ci.quantity, p.title, p.subtitle, p.cover_image, p.price_inr, p.discount_pct, p.final_price_inr, p.product_type, p.availability_status
            FROM cart_items ci
            JOIN products p ON p.id = ci.product_id
            WHERE ci.user_id = ?
        `).all(user.id);
        const subtotal = items.reduce((sum, i) => sum + (i.final_price_inr * i.quantity), 0);
        const taxRate = Number(db.prepare('SELECT value FROM platform_settings WHERE key = ?').get('tax_rate_pct')?.value || 18);
        const tax = Math.round(subtotal * (taxRate / 100));
        return sendJson(res, 200, { items, subtotal, taxRate, tax, total: subtotal + tax });
    }

    if (pathname === '/api/cart' && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Please sign in to add items to your cart.' });
        const body = await readBody(req);
        const productId = sanitizeText(body.product_id, 64);
        const prod = db.prepare('SELECT * FROM products WHERE id = ? AND approval_status = \'approved\'').get(productId);
        if (!prod) return sendJson(res, 404, { error: 'Product not found' });

        const alreadyOwned = db.prepare('SELECT 1 FROM library_items WHERE user_id = ? AND product_id = ?').get(user.id, productId);
        if (alreadyOwned) return sendJson(res, 400, { error: 'You already own this product in your Library.' });

        db.prepare('INSERT OR REPLACE INTO cart_items (user_id, product_id, quantity) VALUES (?, ?, 1)').run(user.id, productId);
        return sendJson(res, 200, { ok: true });
    }

    if (pathname.startsWith('/api/cart/') && method === 'DELETE') {
        if (!user) return sendJson(res, 401, { error: 'Unauthorized' });
        const productId = pathname.split('/')[3];
        db.prepare('DELETE FROM cart_items WHERE user_id = ? AND product_id = ?').run(user.id, productId);
        return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/coupons/validate' && method === 'POST') {
        const body = await readBody(req);
        const code = sanitizeText(body.code, 40).toUpperCase();
        const coupon = db.prepare('SELECT * FROM coupons WHERE code = ? AND active = 1 AND used_count < max_uses').get(code);
        if (!coupon) return sendJson(res, 404, { error: 'Invalid or expired coupon code.' });
        return sendJson(res, 200, { code: coupon.code, discount_pct: coupon.discount_pct });
    }

    if (pathname === '/api/checkout/create-order' && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const body = await readBody(req);
        const couponCode = sanitizeText(body.coupon_code || '', 40).toUpperCase();
        const provider = ['razorpay', 'stripe'].includes(body.provider) ? body.provider : 'razorpay';

        const cartItems = db.prepare(`
            SELECT ci.product_id, ci.quantity, p.title, p.final_price_inr, p.seller_id
            FROM cart_items ci JOIN products p ON p.id = ci.product_id
            WHERE ci.user_id = ?
        `).all(user.id);

        if (cartItems.length === 0) return sendJson(res, 400, { error: 'Your cart is empty.' });

        const subtotal = cartItems.reduce((s, i) => s + i.final_price_inr * i.quantity, 0);
        let discountPct = 0;
        if (couponCode) {
            const coupon = db.prepare('SELECT * FROM coupons WHERE code = ? AND active = 1 AND used_count < max_uses').get(couponCode);
            if (coupon) discountPct = coupon.discount_pct;
        }
        const discountInr = Math.round(subtotal * (discountPct / 100));
        const afterDiscount = Math.max(0, subtotal - discountInr);
        const taxRate = Number(db.prepare('SELECT value FROM platform_settings WHERE key = ?').get('tax_rate_pct')?.value || 18);
        const taxInr = Math.round(afterDiscount * (taxRate / 100));
        const totalInr = afterDiscount + taxInr;

        const orderNumber = `ELY-${Date.now().toString(36).toUpperCase()}-${Math.floor(1000 + Math.random() * 9000)}`;
        const providerOrderId = `${provider}_ord_${generateToken(8)}`;

        const orderInfo = db.prepare(`
            INSERT INTO orders (order_number, user_id, subtotal_inr, discount_inr, tax_inr, total_inr, coupon_code, payment_provider, payment_status, provider_order_id)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
        `).run(orderNumber, user.id, subtotal, discountInr, taxInr, totalInr, couponCode, provider, providerOrderId);

        const orderId = orderInfo.lastInsertRowid;
        const defaultComm = Number(db.prepare('SELECT value FROM platform_settings WHERE key = ?').get('default_commission_pct')?.value || 15);

        for (const item of cartItems) {
            const sellerProf = db.prepare('SELECT commission_pct FROM seller_profiles WHERE user_id = ?').get(item.seller_id);
            const commPct = sellerProf ? sellerProf.commission_pct : defaultComm;
            const paid = Math.round(item.final_price_inr * (1 - discountPct / 100));
            const commInr = Math.round(paid * (commPct / 100));
            const netInr = Math.max(0, paid - commInr);
            db.prepare(`
                INSERT INTO order_items (order_id, product_id, seller_id, price_paid_inr, commission_pct, commission_inr, seller_net_inr)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            `).run(orderId, item.product_id, item.seller_id, paid, commPct, commInr, netInr);
        }

        // Server generates signed webhook payload for simulated gateway verification
        const webhookPayload = { order_number: orderNumber, provider_order_id: providerOrderId, amount: totalInr };
        const serverSignature = signWebhookPayload(webhookPayload);

        return sendJson(res, 201, {
            order: {
                id: orderId,
                order_number: orderNumber,
                subtotal_inr: subtotal,
                discount_inr: discountInr,
                tax_inr: taxInr,
                total_inr: totalInr,
                provider,
                provider_order_id: providerOrderId
            },
            webhookPayload,
            gatewaySignature: serverSignature
        });
    }

    if (pathname === '/api/checkout/verify-payment' && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const body = await readBody(req);
        const orderNumber = sanitizeText(body.order_number, 64);
        const providerPaymentId = sanitizeText(body.provider_payment_id || `pay_${generateToken(8)}`, 64);
        const signature = sanitizeText(body.signature, 128);

        const order = db.prepare('SELECT * FROM orders WHERE order_number = ? AND user_id = ?').get(orderNumber, user.id);
        if (!order) return sendJson(res, 404, { error: 'Order not found' });
        if (order.payment_status === 'paid') {
            return sendJson(res, 409, { error: 'Duplicate transaction prevented: order is already paid.' });
        }

        const expectedPayload = { order_number: order.order_number, provider_order_id: order.provider_order_id, amount: order.total_inr };
        if (!verifyWebhookSignature(expectedPayload, signature)) {
            db.prepare('UPDATE orders SET payment_status = \'failed\' WHERE id = ?').run(order.id);
            return sendJson(res, 400, { error: 'Payment signature verification failed.' });
        }

        db.prepare(`
            UPDATE orders SET payment_status = 'paid', provider_payment_id = ?, webhook_verified = 1 WHERE id = ?
        `).run(providerPaymentId, order.id);

        if (order.coupon_code) {
            db.prepare('UPDATE coupons SET used_count = used_count + 1 WHERE code = ?').run(order.coupon_code);
        }

        const items = db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(order.id);
        for (const item of items) {
            const licKey = `ELY-${item.product_id.toUpperCase()}-${generateToken(4).toUpperCase()}`;
            db.prepare(`
                INSERT OR IGNORE INTO library_items (user_id, product_id, order_id, license_key)
                VALUES (?, ?, ?, ?)
            `).run(user.id, item.product_id, order.id, licKey);
            db.prepare('UPDATE products SET purchases_count = purchases_count + 1 WHERE id = ?').run(item.product_id);
        }

        db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
        notifyUser(user.id, 'purchase', `Order Confirmed (${order.order_number})`, `Thank you! ${items.length} item(s) added to your Personal Library.`, '#library');
        grantXpAndCheckAchievements(user.id, 50 * items.length);
        logAudit(user.id, 'order_paid', 'order', order.order_number, { total_inr: order.total_inr }, ip);

        return sendJson(res, 200, { ok: true, order_number: order.order_number, unlocked_count: items.length });
    }

    // ========================
    // 5. LIBRARY & AUTHORIZED DOWNLOADS
    // ========================
    if (pathname === '/api/library' && method === 'GET') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const items = db.prepare(`
            SELECT li.*, p.title, p.subtitle, p.cover_image, p.category, p.product_type, p.version, p.download_size, p.platforms_json, p.developer, p.external_url
            FROM library_items li
            JOIN products p ON p.id = li.product_id
            WHERE li.user_id = ?
            ORDER BY li.purchased_at DESC
        `).all(user.id).map(i => ({ ...i, platforms: JSON.parse(i.platforms_json || '[]') }));

        const downloads = db.prepare(`
            SELECT d.*, p.title FROM downloads d JOIN products p ON p.id = d.product_id
            WHERE d.user_id = ? ORDER BY d.downloaded_at DESC LIMIT 20
        `).all(user.id);

        return sendJson(res, 200, { items, downloads });
    }

    if (pathname.startsWith('/api/library/') && method === 'PATCH') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const productId = pathname.split('/')[3];
        const body = await readBody(req);
        const existing = db.prepare('SELECT * FROM library_items WHERE user_id = ? AND product_id = ?').get(user.id, productId);
        if (!existing) return sendJson(res, 404, { error: 'Item not in library' });

        if (body.is_favorite !== undefined) {
            db.prepare('UPDATE library_items SET is_favorite = ? WHERE id = ?').run(body.is_favorite ? 1 : 0, existing.id);
        }
        if (body.collection_name !== undefined) {
            db.prepare('UPDATE library_items SET collection_name = ? WHERE id = ?').run(sanitizeText(body.collection_name, 40) || 'All Products', existing.id);
        }
        if (body.record_access) {
            db.prepare('UPDATE library_items SET last_accessed_at = datetime(\'now\'), access_count = access_count + 1 WHERE id = ?').run(existing.id);
        }
        return sendJson(res, 200, { ok: true });
    }

    if (pathname.startsWith('/api/downloads/') && method === 'GET') {
        if (!user) return sendJson(res, 401, { error: 'Authentication required for downloads.' });
        const productId = pathname.split('/')[3];
        const owned = db.prepare('SELECT * FROM library_items WHERE user_id = ? AND product_id = ?').get(user.id, productId);
        if (!owned && user.role !== 'administrator') {
            return sendJson(res, 403, { error: 'Access denied: you do not own a valid license for this product.' });
        }

        const ver = db.prepare('SELECT * FROM product_versions WHERE product_id = ? ORDER BY id DESC LIMIT 1').get(productId);
        if (!ver) return sendJson(res, 404, { error: 'No downloadable package available for this item.' });

        const filePath = path.join(BUILDS_DIR, ver.file_name);
        if (!fs.existsSync(filePath)) return sendJson(res, 404, { error: 'Build file missing on storage.' });

        db.prepare('INSERT INTO downloads (user_id, product_id, version, ip_address) VALUES (?, ?, ?, ?)').run(user.id, productId, ver.version, ip);
        db.prepare('UPDATE library_items SET last_accessed_at = datetime(\'now\'), access_count = access_count + 1 WHERE user_id = ? AND product_id = ?').run(user.id, productId);

        const buf = fs.readFileSync(filePath);
        res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': `attachment; filename="${ver.file_name}"`,
            'X-File-SHA256': ver.sha256_hash,
            'Content-Length': buf.length
        });
        return res.end(buf);
    }

    // ========================
    // 6. REVIEWS & RATINGS
    // ========================
    if (pathname.match(/^\/api\/products\/[^/]+\/reviews$/) && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required to submit a review.' });
        const productId = pathname.split('/')[3];
        const body = await readBody(req);
        const rating = Math.min(5, Math.max(1, parseInt(body.rating, 10) || 5));
        const title = sanitizeText(body.title, 100);
        const text = sanitizeText(body.body, 1500);
        const imageUrl = sanitizeText(body.image_url || '', 400);

        if (!title || !text) return sendJson(res, 400, { error: 'Review title and body are required.' });
        const owned = db.prepare('SELECT 1 FROM library_items WHERE user_id = ? AND product_id = ?').get(user.id, productId);

        db.prepare(`
            INSERT OR REPLACE INTO reviews (product_id, user_id, rating, title, body, image_url, is_verified_purchase, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))
        `).run(productId, user.id, rating, title, text, imageUrl, owned ? 1 : 0);

        const stats = db.prepare('SELECT AVG(rating) as avg_r, COUNT(*) as cnt FROM reviews WHERE product_id = ? AND status != \'removed\'').get(productId);
        db.prepare('UPDATE products SET rating_avg = ?, rating_count = ? WHERE id = ?').run(
            Math.round((stats.avg_r || 0) * 10) / 10, stats.cnt || 0, productId
        );
        grantXpAndCheckAchievements(user.id, 25);
        return sendJson(res, 201, { ok: true, rating_avg: Math.round((stats.avg_r || 0) * 10) / 10, rating_count: stats.cnt });
    }

    if (pathname.match(/^\/api\/reviews\/\d+\/helpful$/) && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const revId = Number(pathname.split('/')[3]);
        const voted = db.prepare('SELECT 1 FROM review_votes WHERE review_id = ? AND user_id = ? AND vote_type = \'helpful\'').get(revId, user.id);
        if (!voted) {
            db.prepare('INSERT INTO review_votes (review_id, user_id, vote_type) VALUES (?, ?, \'helpful\')').run(revId, user.id);
            db.prepare('UPDATE reviews SET helpful_count = helpful_count + 1 WHERE id = ?').run(revId);
        }
        return sendJson(res, 200, { ok: true });
    }

    if (pathname.match(/^\/api\/reviews\/\d+\/report$/) && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const revId = Number(pathname.split('/')[3]);
        db.prepare('INSERT OR IGNORE INTO review_votes (review_id, user_id, vote_type) VALUES (?, ?, \'report\')').run(revId, user.id);
        db.prepare('UPDATE reviews SET reported_count = reported_count + 1, status = CASE WHEN reported_count + 1 >= 2 THEN \'flagged\' ELSE status END WHERE id = ?').run(revId);
        return sendJson(res, 200, { ok: true });
    }

    if (pathname.match(/^\/api\/reviews\/\d+$/) && method === 'DELETE') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const revId = Number(pathname.split('/')[3]);
        const rev = db.prepare('SELECT * FROM reviews WHERE id = ?').get(revId);
        if (!rev) return sendJson(res, 404, { error: 'Not found' });
        if (rev.user_id !== user.id && !['moderator', 'administrator'].includes(user.role)) {
            return sendJson(res, 403, { error: 'Forbidden' });
        }
        db.prepare('DELETE FROM reviews WHERE id = ?').run(revId);
        return sendJson(res, 200, { ok: true });
    }

    // ========================
    // 7. COMMUNITY & SOCIAL
    // ========================
    if (pathname === '/api/community' && method === 'GET') {
        const groups = db.prepare('SELECT * FROM community_groups ORDER BY member_count DESC').all();
        const posts = db.prepare(`
            SELECT cp.*, u.username, u.display_name, u.avatar_url, u.level, cg.name as group_name
            FROM community_posts cp
            JOIN users u ON u.id = cp.user_id
            LEFT JOIN community_groups cg ON cg.id = cp.group_id
            WHERE cp.status = 'active'
            ORDER BY cp.created_at DESC LIMIT 30
        `).all();
        for (const post of posts) {
            post.comments = db.prepare(`
                SELECT cc.*, u.username, u.display_name FROM community_comments cc
                JOIN users u ON u.id = cc.user_id WHERE cc.post_id = ? ORDER BY cc.created_at ASC
            `).all(post.id);
        }
        return sendJson(res, 200, { groups, posts });
    }

    if (pathname === '/api/community/groups' && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const body = await readBody(req);
        const name = sanitizeText(body.name, 60);
        const desc = sanitizeText(body.description, 300);
        const category = sanitizeText(body.category || 'General', 40);
        if (!name) return sendJson(res, 400, { error: 'Group name required' });
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '-' + Date.now().toString(36);
        const info = db.prepare('INSERT INTO community_groups (name, slug, description, category, owner_id) VALUES (?, ?, ?, ?, ?)').run(
            name, slug, desc, category, user.id
        );
        db.prepare('INSERT INTO community_members (group_id, user_id) VALUES (?, ?)').run(info.lastInsertRowid, user.id);
        return sendJson(res, 201, { id: info.lastInsertRowid, name, slug });
    }

    if (pathname.match(/^\/api\/community\/groups\/\d+\/join$/) && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const gid = Number(pathname.split('/')[4]);
        const exists = db.prepare('SELECT 1 FROM community_members WHERE group_id = ? AND user_id = ?').get(gid, user.id);
        if (!exists) {
            db.prepare('INSERT INTO community_members (group_id, user_id) VALUES (?, ?)').run(gid, user.id);
            db.prepare('UPDATE community_groups SET member_count = member_count + 1 WHERE id = ?').run(gid);
        }
        return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/community/posts' && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const body = await readBody(req);
        const title = sanitizeText(body.title, 120);
        const text = sanitizeText(body.body, 2000);
        const groupId = body.group_id ? Number(body.group_id) : null;
        const productId = sanitizeText(body.product_id || '', 64);
        if (!title || !text) return sendJson(res, 400, { error: 'Title and content required.' });

        const info = db.prepare('INSERT INTO community_posts (group_id, product_id, user_id, title, body) VALUES (?, ?, ?, ?, ?)').run(
            groupId, productId, user.id, title, text
        );
        grantXpAndCheckAchievements(user.id, 20);
        return sendJson(res, 201, { id: info.lastInsertRowid });
    }

    if (pathname.match(/^\/api\/community\/posts\/\d+\/comments$/) && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const postId = Number(pathname.split('/')[4]);
        const body = await readBody(req);
        const text = sanitizeText(body.body, 1000);
        if (!text) return sendJson(res, 400, { error: 'Comment text required' });
        db.prepare('INSERT INTO community_comments (post_id, user_id, body) VALUES (?, ?, ?)').run(postId, user.id, text);
        const post = db.prepare('SELECT user_id, title FROM community_posts WHERE id = ?').get(postId);
        if (post && post.user_id !== user.id) {
            notifyUser(post.user_id, 'community', 'New Reply', `${user.display_name} replied to "${post.title}"`, '#community');
        }
        return sendJson(res, 201, { ok: true });
    }

    if (pathname.match(/^\/api\/community\/posts\/\d+\/like$/) && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const postId = Number(pathname.split('/')[4]);
        db.prepare('UPDATE community_posts SET likes_count = likes_count + 1 WHERE id = ?').run(postId);
        return sendJson(res, 200, { ok: true });
    }

    if (pathname.match(/^\/api\/users\/[^/]+$/) && method === 'GET') {
        const uname = pathname.split('/')[3];
        const target = db.prepare('SELECT * FROM users WHERE username = ?').get(uname);
        if (!target) return sendJson(res, 404, { error: 'User not found' });
        const achievements = db.prepare(`
            SELECT a.*, ua.unlocked_at FROM user_achievements ua
            JOIN achievements a ON a.id = ua.achievement_id WHERE ua.user_id = ?
        `).all(target.id);
        const followers = db.prepare('SELECT COUNT(*) as c FROM user_follows WHERE following_id = ?').get(target.id).c;
        const ownedCount = db.prepare('SELECT COUNT(*) as c FROM library_items WHERE user_id = ?').get(target.id).c;
        const isFollowing = user ? Boolean(db.prepare('SELECT 1 FROM user_follows WHERE follower_id = ? AND following_id = ?').get(user.id, target.id)) : false;
        return sendJson(res, 200, {
            profile: sanitizePublicUser(target),
            achievements,
            followers,
            ownedCount,
            isFollowing
        });
    }

    if (pathname.match(/^\/api\/users\/\d+\/follow$/) && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const targetId = Number(pathname.split('/')[3]);
        if (targetId === user.id) return sendJson(res, 400, { error: 'Cannot follow yourself' });
        const exists = db.prepare('SELECT 1 FROM user_follows WHERE follower_id = ? AND following_id = ?').get(user.id, targetId);
        if (exists) {
            db.prepare('DELETE FROM user_follows WHERE follower_id = ? AND following_id = ?').run(user.id, targetId);
            return sendJson(res, 200, { following: false });
        } else {
            db.prepare('INSERT INTO user_follows (follower_id, following_id) VALUES (?, ?)').run(user.id, targetId);
            notifyUser(targetId, 'social', 'New Follower', `${user.display_name} started following you.`, '#community');
            return sendJson(res, 200, { following: true });
        }
    }

    // ========================
    // 8. ACHIEVEMENTS, LEADERBOARD & DASHBOARD
    // ========================
    if (pathname === '/api/achievements' && method === 'GET') {
        const all = db.prepare('SELECT * FROM achievements ORDER BY xp_reward ASC').all();
        const unlockedIds = user ? db.prepare('SELECT achievement_id, unlocked_at FROM user_achievements WHERE user_id = ?').all(user.id) : [];
        const leaderboard = db.prepare('SELECT username, display_name, level, xp, streak_days FROM users WHERE status = \'active\' ORDER BY xp DESC LIMIT 10').all();
        return sendJson(res, 200, { achievements: all, unlocked: unlockedIds, leaderboard });
    }

    if (pathname === '/api/dashboard' && method === 'GET') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const orders = db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 15').all(user.id);
        const libraryCount = db.prepare('SELECT COUNT(*) as c FROM library_items WHERE user_id = ?').get(user.id).c;
        const wishlistCount = db.prepare('SELECT COUNT(*) as c FROM wishlist_items wi JOIN wishlists w ON w.id = wi.wishlist_id WHERE w.user_id = ?').get(user.id).c;
        const recentLibrary = db.prepare(`
            SELECT li.*, p.title, p.cover_image, p.category FROM library_items li
            JOIN products p ON p.id = li.product_id WHERE li.user_id = ? ORDER BY li.purchased_at DESC LIMIT 4
        `).all(user.id);
        const achievements = db.prepare(`
            SELECT a.*, ua.unlocked_at FROM user_achievements ua
            JOIN achievements a ON a.id = ua.achievement_id WHERE ua.user_id = ?
        `).all(user.id);
        return sendJson(res, 200, { orders, libraryCount, wishlistCount, recentLibrary, achievements });
    }

    // ========================
    // 9. NOTIFICATIONS
    // ========================
    if (pathname === '/api/notifications' && method === 'GET') {
        if (!user) return sendJson(res, 200, { notifications: [], unread: 0 });
        const notifications = db.prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT 30').all(user.id);
        const unread = notifications.filter(n => !n.is_read).length;
        return sendJson(res, 200, { notifications, unread });
    }

    if (pathname === '/api/notifications/read-all' && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Unauthorized' });
        db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(user.id);
        return sendJson(res, 200, { ok: true });
    }

    // ========================
    // 10. SELLER & DEVELOPER PORTAL
    // ========================
    if (pathname === '/api/seller/register' && method === 'POST') {
        if (!user) return sendJson(res, 401, { error: 'Sign in required' });
        const body = await readBody(req);
        const studioName = sanitizeText(body.studio_name, 80);
        const bio = sanitizeText(body.bio, 400);
        const website = sanitizeText(body.website, 200);
        if (!studioName) return sendJson(res, 400, { error: 'Studio / Seller name required' });

        db.prepare('INSERT OR REPLACE INTO seller_profiles (user_id, studio_name, bio, website) VALUES (?, ?, ?, ?)').run(
            user.id, studioName, bio, website
        );
        if (user.role === 'customer') {
            db.prepare('UPDATE users SET role = \'seller\' WHERE id = ?').run(user.id);
        }
        logAudit(user.id, 'seller_registered', 'seller', user.id, { studioName }, ip);
        return sendJson(res, 201, { ok: true, role: user.role === 'customer' ? 'seller' : user.role });
    }

    if (pathname === '/api/seller/dashboard' && method === 'GET') {
        if (!user || !['seller', 'administrator'].includes(user.role)) {
            return sendJson(res, 403, { error: 'Seller or Administrator access required.' });
        }
        const listings = db.prepare('SELECT * FROM products WHERE seller_id = ? ORDER BY created_at DESC').all(user.id).map(formatProduct);
        const sales = db.prepare(`
            SELECT oi.*, o.order_number, o.created_at, p.title
            FROM order_items oi
            JOIN orders o ON o.id = oi.order_id
            JOIN products p ON p.id = oi.product_id
            WHERE oi.seller_id = ? AND o.payment_status = 'paid'
            ORDER BY o.created_at DESC
        `).all(user.id);
        const grossRevenue = sales.reduce((s, r) => s + r.price_paid_inr, 0);
        const netRevenue = sales.reduce((s, r) => s + r.seller_net_inr, 0);
        const totalViews = listings.reduce((s, p) => s + p.views_count, 0);
        return sendJson(res, 200, { listings, sales, stats: { grossRevenue, netRevenue, totalViews, totalSales: sales.length } });
    }

    if (pathname === '/api/seller/products' && method === 'POST') {
        if (!user || !['seller', 'administrator'].includes(user.role)) {
            return sendJson(res, 403, { error: 'Seller access required' });
        }
        const body = await readBody(req);
        const title = sanitizeText(body.title, 100);
        const subtitle = sanitizeText(body.subtitle || '', 120);
        const description = sanitizeText(body.description, 2000);
        if (!title || !description) return sendJson(res, 400, { error: 'Title and description are required.' });

        const id = `prod-${Date.now().toString(36)}`;
        const slug = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36)}`;
        const priceInr = Math.max(0, Number(body.price_inr) || 0);
        const discountPct = Math.min(90, Math.max(0, parseInt(body.discount_pct, 10) || 0));
        const finalPrice = Math.max(0, Math.round(priceInr * (1 - discountPct / 100)));
        const approvalStatus = user.role === 'administrator' ? 'approved' : 'pending';
        const availability = ['available', 'upcoming', 'pre_register', 'in_development'].includes(body.availability_status) ? body.availability_status : 'upcoming';
        const prodType = ['game', 'software', 'asset', 'digital'].includes(body.product_type) ? body.product_type : 'game';
        const version = sanitizeText(body.version || '1.0.0', 20);
        const cover = sanitizeText(body.cover_image || 'assets/logo.png', 500);
        const tags = Array.isArray(body.tags) ? body.tags : String(body.tags || '').split(',').map(t => t.trim()).filter(Boolean);

        db.prepare(`
            INSERT INTO products (
                id, slug, title, subtitle, description, category, product_type, developer, publisher, seller_id,
                price_inr, discount_pct, final_price_inr, tags_json, version, availability_status, approval_status, cover_image, gallery_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            id, slug, title, subtitle, description,
            sanitizeText(body.category || 'Upcoming Games', 50),
            prodType,
            sanitizeText(body.developer || user.display_name, 80),
            sanitizeText(body.publisher || 'Elyndor Marketplace', 80),
            user.id, priceInr, discountPct, finalPrice, JSON.stringify(tags), version, availability, approvalStatus, cover, JSON.stringify([cover])
        );

        const pkgName = `${slug}-v${version}.txt`;
        const pkgContent = `Authorized Marketplace Package\nTitle: ${title}\nVersion: ${version}\nSeller: ${user.display_name}\n`;
        fs.writeFileSync(path.join(BUILDS_DIR, pkgName), pkgContent, 'utf8');
        db.prepare('INSERT INTO product_versions (product_id, version, changelog, file_name, file_size, sha256_hash) VALUES (?, ?, ?, ?, ?, ?)').run(
            id, version, 'Initial submission', pkgName, `${Buffer.byteLength(pkgContent)} B`, sha256Buffer(Buffer.from(pkgContent))
        );

        logAudit(user.id, 'product_submitted', 'product', id, { title, approvalStatus }, ip);
        return sendJson(res, 201, { ok: true, id, approval_status: approvalStatus });
    }

    if (pathname.match(/^\/api\/seller\/products\/[^/]+\/versions$/) && method === 'POST') {
        if (!user || !['seller', 'administrator'].includes(user.role)) return sendJson(res, 403, { error: 'Forbidden' });
        const productId = pathname.split('/')[4];
        const prod = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
        if (!prod) return sendJson(res, 404, { error: 'Not found' });
        if (prod.seller_id !== user.id && user.role !== 'administrator') return sendJson(res, 403, { error: 'Forbidden' });

        const body = await readBody(req);
        const version = sanitizeText(body.version, 24);
        const changelog = sanitizeText(body.changelog || 'Bug fixes and improvements', 500);
        if (!version) return sendJson(res, 400, { error: 'Version number required' });

        const pkgName = `${prod.slug}-v${version}.txt`;
        const pkgContent = `Authorized Update Package\nTitle: ${prod.title}\nVersion: ${version}\nChangelog: ${changelog}\n`;
        fs.writeFileSync(path.join(BUILDS_DIR, pkgName), pkgContent, 'utf8');
        db.prepare('INSERT INTO product_versions (product_id, version, changelog, file_name, file_size, sha256_hash) VALUES (?, ?, ?, ?, ?, ?)').run(
            productId, version, changelog, pkgName, `${Buffer.byteLength(pkgContent)} B`, sha256Buffer(Buffer.from(pkgContent))
        );
        db.prepare('UPDATE products SET version = ?, updated_at = datetime(\'now\') WHERE id = ?').run(version, productId);
        return sendJson(res, 201, { ok: true, version });
    }

    // ========================
    // 11. ADMINISTRATION & MODERATION
    // ========================
    if (pathname.startsWith('/api/admin/')) {
        if (!user || !['administrator', 'moderator'].includes(user.role)) {
            return sendJson(res, 403, { error: 'Administrator or Moderator privileges required.' });
        }

        if (pathname === '/api/admin/overview' && method === 'GET') {
            const totalUsers = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
            const totalProducts = db.prepare('SELECT COUNT(*) as c FROM products').get().c;
            const paidOrders = db.prepare('SELECT * FROM orders WHERE payment_status = \'paid\'').all();
            const grossRevenue = paidOrders.reduce((s, o) => s + o.total_inr, 0);
            const totalCommission = db.prepare('SELECT COALESCE(SUM(oi.commission_inr), 0) as c FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.payment_status = \'paid\'').get().c;
            const pendingProducts = db.prepare('SELECT * FROM products WHERE approval_status = \'pending\'').all().map(formatProduct);
            const allProducts = db.prepare('SELECT * FROM products ORDER BY created_at DESC').all().map(formatProduct);
            const users = db.prepare('SELECT id, username, email, role, display_name, status, xp, level, created_at FROM users ORDER BY created_at DESC').all();
            const flaggedReviews = db.prepare(`
                SELECT r.*, u.username, p.title as product_title FROM reviews r
                JOIN users u ON u.id = r.user_id JOIN products p ON p.id = r.product_id
                WHERE r.status = 'flagged' OR r.reported_count > 0 ORDER BY r.reported_count DESC
            `).all();
            const recentOrders = db.prepare(`
                SELECT o.*, u.username FROM orders o JOIN users u ON u.id = o.user_id ORDER BY o.created_at DESC LIMIT 20
            `).all();
            const coupons = db.prepare('SELECT * FROM coupons').all();
            const auditLogs = db.prepare(`
                SELECT al.*, u.username FROM audit_logs al LEFT JOIN users u ON u.id = al.actor_id ORDER BY al.created_at DESC LIMIT 30
            `).all();
            const settings = db.prepare('SELECT * FROM platform_settings').all();
            const categoryStats = db.prepare('SELECT category, COUNT(*) as count, SUM(views_count) as views FROM products GROUP BY category').all();

            return sendJson(res, 200, {
                metrics: { totalUsers, totalProducts, totalSales: paidOrders.length, grossRevenue, totalCommission },
                pendingProducts, allProducts, users, flaggedReviews, recentOrders, coupons, auditLogs, settings, categoryStats
            });
        }

        if (user.role !== 'administrator') {
            // Moderators can moderate reviews; other admin routes require full administrator
            if (!pathname.match(/^\/api\/admin\/reviews\/\d+\/moderate$/)) {
                return sendJson(res, 403, { error: 'Full Administrator privileges required.' });
            }
        }

        if (pathname.match(/^\/api\/admin\/users\/\d+$/) && method === 'PATCH') {
            const targetId = Number(pathname.split('/')[4]);
            const body = await readBody(req);
            if (body.role && ['customer', 'seller', 'moderator', 'administrator'].includes(body.role)) {
                db.prepare('UPDATE users SET role = ? WHERE id = ?').run(body.role, targetId);
            }
            if (body.status && ['active', 'suspended'].includes(body.status)) {
                db.prepare('UPDATE users SET status = ? WHERE id = ?').run(body.status, targetId);
            }
            logAudit(user.id, 'admin_user_update', 'user', targetId, body, ip);
            return sendJson(res, 200, { ok: true });
        }

        if (pathname.match(/^\/api\/admin\/products\/[^/]+\/approve$/) && method === 'PATCH') {
            const prodId = pathname.split('/')[4];
            const body = await readBody(req);
            const status = ['approved', 'rejected', 'pending'].includes(body.approval_status) ? body.approval_status : 'approved';
            db.prepare('UPDATE products SET approval_status = ? WHERE id = ?').run(status, prodId);
            logAudit(user.id, 'admin_product_approval', 'product', prodId, { status }, ip);
            return sendJson(res, 200, { ok: true, approval_status: status });
        }

        if (pathname.match(/^\/api\/admin\/products\/[^/]+$/) && method === 'PUT') {
            const prodId = pathname.split('/')[4];
            const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(prodId);
            if (!existing) return sendJson(res, 404, { error: 'Product not found' });
            const body = await readBody(req);
            const title = sanitizeText(body.title ?? existing.title, 100);
            const subtitle = sanitizeText(body.subtitle ?? existing.subtitle, 120);
            const description = sanitizeText(body.description ?? existing.description, 2000);
            const category = sanitizeText(body.category ?? existing.category, 60);
            const prodType = ['game', 'software', 'asset', 'digital'].includes(body.product_type) ? body.product_type : existing.product_type;
            const availability = ['available', 'upcoming', 'pre_register', 'in_development', 'archived'].includes(body.availability_status) ? body.availability_status : existing.availability_status;
            const priceInr = body.price_inr !== undefined ? Math.max(0, Number(body.price_inr) || 0) : existing.price_inr;
            const discountPct = body.discount_pct !== undefined ? Math.min(95, Math.max(0, parseInt(body.discount_pct, 10) || 0)) : existing.discount_pct;
            const finalPrice = Math.max(0, Math.round(priceInr * (1 - discountPct / 100)));
            const cover = sanitizeText(body.cover_image ?? existing.cover_image, 500);
            const developer = sanitizeText(body.developer ?? existing.developer, 80);
            const version = sanitizeText(body.version ?? existing.version, 24);
            const isFeatured = body.is_featured !== undefined ? (body.is_featured ? 1 : 0) : existing.is_featured;
            const isTrending = body.is_trending !== undefined ? (body.is_trending ? 1 : 0) : existing.is_trending;

            db.prepare(`
                UPDATE products SET
                    title = ?, subtitle = ?, description = ?, category = ?, product_type = ?,
                    availability_status = ?, price_inr = ?, discount_pct = ?, final_price_inr = ?,
                    cover_image = ?, developer = ?, version = ?, is_featured = ?, is_trending = ?,
                    updated_at = datetime('now')
                WHERE id = ?
            `).run(title, subtitle, description, category, prodType, availability, priceInr, discountPct, finalPrice, cover, developer, version, isFeatured, isTrending, prodId);

            logAudit(user.id, 'admin_product_edit', 'product', prodId, { title, priceInr, discountPct, availability }, ip);
            return sendJson(res, 200, { ok: true });
        }

        if (pathname.match(/^\/api\/admin\/products\/[^/]+$/) && method === 'DELETE') {
            const prodId = pathname.split('/')[4];
            db.prepare('DELETE FROM products WHERE id = ?').run(prodId);
            logAudit(user.id, 'admin_product_delete', 'product', prodId, {}, ip);
            return sendJson(res, 200, { ok: true });
        }

        if (pathname === '/api/admin/marketplace-config' && method === 'PUT') {
            const body = await readBody(req);
            db.prepare('INSERT OR REPLACE INTO platform_settings (key, value) VALUES (\'marketplace_config\', ?)').run(JSON.stringify(body));
            logAudit(user.id, 'admin_marketplace_config', 'settings', 'marketplace_config', body, ip);
            return sendJson(res, 200, { ok: true });
        }

        if (pathname.match(/^\/api\/admin\/reviews\/\d+\/moderate$/) && method === 'PATCH') {
            const revId = Number(pathname.split('/')[4]);
            const body = await readBody(req);
            const status = ['published', 'removed'].includes(body.status) ? body.status : 'removed';
            db.prepare('UPDATE reviews SET status = ? WHERE id = ?').run(status, revId);
            logAudit(user.id, 'moderate_review', 'review', revId, { status }, ip);
            return sendJson(res, 200, { ok: true });
        }

        if (pathname === '/api/admin/coupons' && method === 'POST') {
            const body = await readBody(req);
            const code = sanitizeText(body.code, 30).toUpperCase();
            const discountPct = Math.min(95, Math.max(1, parseInt(body.discount_pct, 10) || 10));
            const maxUses = Math.max(1, parseInt(body.max_uses, 10) || 100);
            if (!code) return sendJson(res, 400, { error: 'Coupon code required' });
            db.prepare('INSERT OR REPLACE INTO coupons (code, discount_pct, max_uses, active) VALUES (?, ?, ?, 1)').run(code, discountPct, maxUses);
            logAudit(user.id, 'admin_create_coupon', 'coupon', code, { discountPct, maxUses }, ip);
            return sendJson(res, 201, { ok: true });
        }

        if (pathname === '/api/admin/achievements' && method === 'POST') {
            const body = await readBody(req);
            const code = sanitizeText(body.code, 40).toUpperCase().replace(/[^A-Z0-9_]/g, '');
            const title = sanitizeText(body.title, 80);
            const description = sanitizeText(body.description, 200);
            const xpReward = Math.max(10, parseInt(body.xp_reward, 10) || 50);
            if (!code || !title) return sendJson(res, 400, { error: 'Code and title required' });
            db.prepare('INSERT OR REPLACE INTO achievements (code, title, description, xp_reward, condition_type, condition_value) VALUES (?, ?, ?, ?, ?, ?)').run(
                code, title, description, xpReward, sanitizeText(body.condition_type || 'library_count', 40), parseInt(body.condition_value, 10) || 1
            );
            return sendJson(res, 201, { ok: true });
        }

        if (pathname === '/api/admin/settings' && method === 'PATCH') {
            const body = await readBody(req);
            if (body.default_commission_pct !== undefined) {
                db.prepare('INSERT OR REPLACE INTO platform_settings (key, value) VALUES (\'default_commission_pct\', ?)').run(String(Number(body.default_commission_pct)));
            }
            if (body.tax_rate_pct !== undefined) {
                db.prepare('INSERT OR REPLACE INTO platform_settings (key, value) VALUES (\'tax_rate_pct\', ?)').run(String(Number(body.tax_rate_pct)));
            }
            if (body.show_prices !== undefined) {
                db.prepare('INSERT OR REPLACE INTO platform_settings (key, value) VALUES (\'show_prices\', ?)').run(body.show_prices ? 'true' : 'false');
            }
            logAudit(user.id, 'admin_update_settings', 'settings', 'platform', body, ip);
            return sendJson(res, 200, { ok: true });
        }

        if (pathname.match(/^\/api\/admin\/orders\/\d+\/refund$/) && method === 'POST') {
            const orderId = Number(pathname.split('/')[4]);
            const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
            if (!order) return sendJson(res, 404, { error: 'Order not found' });
            db.prepare('UPDATE orders SET payment_status = \'refunded\' WHERE id = ?').run(orderId);
            db.prepare('DELETE FROM library_items WHERE order_id = ?').run(orderId);
            notifyUser(order.user_id, 'payment', `Order Refunded (${order.order_number})`, 'Your order has been refunded and access has been revoked.', '#dashboard');
            logAudit(user.id, 'admin_refund_order', 'order', order.order_number, { total_inr: order.total_inr }, ip);
            return sendJson(res, 200, { ok: true });
        }
    }

    return sendJson(res, 404, { error: 'API endpoint not found' });
}

const server = http.createServer(async (req, res) => {
    const parsedUrl = url.parse(req.url, true);
    if (parsedUrl.pathname.startsWith('/api/')) {
        try {
            await handleApi(req, res, parsedUrl);
        } catch (err) {
            console.error('API Error:', err);
            sendJson(res, 500, { error: err.message || 'Internal server error' });
        }
        return;
    }
    serveStatic(req, res, parsedUrl.pathname);
});

server.listen(PORT, () => {
    console.log(`Elyndor Marketplace Server running at http://localhost:${PORT}/marketplace.html`);
});

