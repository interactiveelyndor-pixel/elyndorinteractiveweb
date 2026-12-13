const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');
const { hashPassword, sha256Buffer } = require('./security');

const DATA_DIR = path.join(__dirname, 'storage');
const BUILDS_DIR = path.join(DATA_DIR, 'builds');
const DB_PATH = path.join(DATA_DIR, 'elyndor_marketplace.db');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(BUILDS_DIR)) fs.mkdirSync(BUILDS_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');

function initSchema() {
    db.exec(`
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            username TEXT UNIQUE NOT NULL,
            email TEXT UNIQUE NOT NULL,
            password_hash TEXT NOT NULL,
            password_salt TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'customer' CHECK(role IN ('guest','customer','seller','moderator','administrator')),
            display_name TEXT NOT NULL,
            avatar_url TEXT DEFAULT 'assets/logo.png',
            bio TEXT DEFAULT '',
            location TEXT DEFAULT '',
            email_verified INTEGER NOT NULL DEFAULT 0,
            verification_token TEXT DEFAULT '',
            two_factor_enabled INTEGER NOT NULL DEFAULT 0,
            privacy_profile TEXT NOT NULL DEFAULT 'public',
            status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended')),
            xp INTEGER NOT NULL DEFAULT 0,
            level INTEGER NOT NULL DEFAULT 1,
            streak_days INTEGER NOT NULL DEFAULT 1,
            google_id TEXT DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS sessions (
            token TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL,
            csrf_token TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS password_resets (
            token TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL,
            expires_at TEXT NOT NULL,
            used INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS seller_profiles (
            user_id INTEGER PRIMARY KEY,
            studio_name TEXT NOT NULL,
            bio TEXT DEFAULT '',
            website TEXT DEFAULT '',
            payout_info TEXT DEFAULT '',
            verified INTEGER NOT NULL DEFAULT 0,
            commission_pct REAL NOT NULL DEFAULT 15.0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS products (
            id TEXT PRIMARY KEY,
            slug TEXT UNIQUE NOT NULL,
            title TEXT NOT NULL,
            subtitle TEXT DEFAULT '',
            description TEXT NOT NULL,
            features_json TEXT DEFAULT '[]',
            specs_json TEXT DEFAULT '{}',
            category TEXT NOT NULL DEFAULT 'Games',
            subcategory TEXT DEFAULT 'Indie',
            product_type TEXT NOT NULL DEFAULT 'game' CHECK(product_type IN ('game','software','asset','digital')),
            developer TEXT NOT NULL DEFAULT 'Elyndor Interactive',
            publisher TEXT NOT NULL DEFAULT 'Elyndor Interactive',
            seller_id INTEGER NOT NULL,
            release_date TEXT DEFAULT '2026',
            price_inr REAL NOT NULL DEFAULT 0,
            discount_pct INTEGER NOT NULL DEFAULT 0,
            final_price_inr REAL NOT NULL DEFAULT 0,
            tags_json TEXT DEFAULT '[]',
            version TEXT NOT NULL DEFAULT '1.0.0',
            download_size TEXT DEFAULT '120 MB',
            platforms_json TEXT DEFAULT '["Windows","Android"]',
            availability_status TEXT NOT NULL DEFAULT 'available' CHECK(availability_status IN ('available','upcoming','pre_register','in_development','archived')),
            approval_status TEXT NOT NULL DEFAULT 'approved' CHECK(approval_status IN ('pending','approved','rejected')),
            cover_image TEXT NOT NULL DEFAULT 'assets/logo.png',
            gallery_json TEXT DEFAULT '[]',
            trailer_url TEXT DEFAULT '',
            external_url TEXT DEFAULT '',
            is_featured INTEGER NOT NULL DEFAULT 0,
            is_trending INTEGER NOT NULL DEFAULT 0,
            views_count INTEGER NOT NULL DEFAULT 0,
            purchases_count INTEGER NOT NULL DEFAULT 0,
            rating_avg REAL NOT NULL DEFAULT 0,
            rating_count INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (seller_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS product_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            product_id TEXT NOT NULL,
            version TEXT NOT NULL,
            changelog TEXT DEFAULT '',
            file_name TEXT NOT NULL,
            file_size TEXT DEFAULT '1.2 MB',
            sha256_hash TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS wishlists (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            name TEXT NOT NULL DEFAULT 'My Wishlist',
            is_public INTEGER NOT NULL DEFAULT 1,
            share_slug TEXT UNIQUE NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS wishlist_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            wishlist_id INTEGER NOT NULL,
            product_id TEXT NOT NULL,
            added_price_inr REAL NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(wishlist_id, product_id),
            FOREIGN KEY (wishlist_id) REFERENCES wishlists(id) ON DELETE CASCADE,
            FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS cart_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            product_id TEXT NOT NULL,
            quantity INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(user_id, product_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS coupons (
            code TEXT PRIMARY KEY,
            discount_pct INTEGER NOT NULL,
            max_uses INTEGER NOT NULL DEFAULT 100,
            used_count INTEGER NOT NULL DEFAULT 0,
            active INTEGER NOT NULL DEFAULT 1,
            expires_at TEXT DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_number TEXT UNIQUE NOT NULL,
            user_id INTEGER NOT NULL,
            subtotal_inr REAL NOT NULL DEFAULT 0,
            discount_inr REAL NOT NULL DEFAULT 0,
            tax_inr REAL NOT NULL DEFAULT 0,
            total_inr REAL NOT NULL DEFAULT 0,
            coupon_code TEXT DEFAULT '',
            payment_provider TEXT NOT NULL DEFAULT 'razorpay',
            payment_status TEXT NOT NULL DEFAULT 'pending' CHECK(payment_status IN ('pending','paid','failed','refunded')),
            provider_order_id TEXT DEFAULT '',
            provider_payment_id TEXT DEFAULT '',
            webhook_verified INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (user_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS order_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_id INTEGER NOT NULL,
            product_id TEXT NOT NULL,
            seller_id INTEGER NOT NULL,
            price_paid_inr REAL NOT NULL DEFAULT 0,
            commission_pct REAL NOT NULL DEFAULT 15.0,
            commission_inr REAL NOT NULL DEFAULT 0,
            seller_net_inr REAL NOT NULL DEFAULT 0,
            FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
            FOREIGN KEY (product_id) REFERENCES products(id)
        );

        CREATE TABLE IF NOT EXISTS library_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            product_id TEXT NOT NULL,
            order_id INTEGER,
            license_key TEXT NOT NULL,
            collection_name TEXT NOT NULL DEFAULT 'All Products',
            is_favorite INTEGER NOT NULL DEFAULT 0,
            last_accessed_at TEXT DEFAULT '',
            access_count INTEGER NOT NULL DEFAULT 0,
            purchased_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(user_id, product_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS downloads (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            product_id TEXT NOT NULL,
            version TEXT NOT NULL,
            ip_address TEXT DEFAULT '',
            downloaded_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS reviews (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            product_id TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            rating INTEGER NOT NULL CHECK(rating >= 1 AND rating <= 5),
            title TEXT NOT NULL,
            body TEXT NOT NULL,
            image_url TEXT DEFAULT '',
            is_verified_purchase INTEGER NOT NULL DEFAULT 0,
            helpful_count INTEGER NOT NULL DEFAULT 0,
            reported_count INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('published','flagged','removed')),
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(product_id, user_id),
            FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS review_votes (
            review_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            vote_type TEXT NOT NULL CHECK(vote_type IN ('helpful','report')),
            PRIMARY KEY (review_id, user_id, vote_type),
            FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS community_groups (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            slug TEXT UNIQUE NOT NULL,
            description TEXT DEFAULT '',
            category TEXT DEFAULT 'General',
            owner_id INTEGER NOT NULL,
            member_count INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (owner_id) REFERENCES users(id)
        );

        CREATE TABLE IF NOT EXISTS community_members (
            group_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            joined_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (group_id, user_id),
            FOREIGN KEY (group_id) REFERENCES community_groups(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS community_posts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            group_id INTEGER,
            product_id TEXT DEFAULT '',
            user_id INTEGER NOT NULL,
            title TEXT NOT NULL,
            body TEXT NOT NULL,
            post_type TEXT NOT NULL DEFAULT 'discussion',
            likes_count INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','removed')),
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS community_comments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            post_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            body TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (post_id) REFERENCES community_posts(id) ON DELETE CASCADE,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS user_follows (
            follower_id INTEGER NOT NULL,
            following_id INTEGER NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (follower_id, following_id),
            FOREIGN KEY (follower_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (following_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS achievements (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT UNIQUE NOT NULL,
            title TEXT NOT NULL,
            description TEXT NOT NULL,
            xp_reward INTEGER NOT NULL DEFAULT 50,
            condition_type TEXT NOT NULL,
            condition_value INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS user_achievements (
            user_id INTEGER NOT NULL,
            achievement_id INTEGER NOT NULL,
            unlocked_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (user_id, achievement_id),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
            FOREIGN KEY (achievement_id) REFERENCES achievements(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS notifications (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            type TEXT NOT NULL DEFAULT 'info',
            title TEXT NOT NULL,
            message TEXT NOT NULL,
            link TEXT DEFAULT '',
            is_read INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now')),
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS platform_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            actor_id INTEGER,
            action TEXT NOT NULL,
            target_type TEXT DEFAULT '',
            target_id TEXT DEFAULT '',
            details_json TEXT DEFAULT '{}',
            ip_address TEXT DEFAULT '',
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE INDEX IF NOT EXISTS idx_products_category ON products(category);
        CREATE INDEX IF NOT EXISTS idx_products_status ON products(availability_status, approval_status);
        CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(user_id);
        CREATE INDEX IF NOT EXISTS idx_reviews_product ON reviews(product_id);
        CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);
    `);
}

function seedDatabase() {
    const existingUsers = db.prepare('SELECT COUNT(*) as c FROM users').get().c;
    if (existingUsers > 0) return;

    // 1. Seed initial accounts (Studio Admin, Demo Seller, Demo Moderator, Demo Customer)
    const adminPwd = hashPassword('interactiveelyndor07');
    const demoPwd = hashPassword('ElyndorDemo2026!');

    const insertUser = db.prepare(`
        INSERT INTO users (username, email, password_hash, password_salt, role, display_name, bio, location, email_verified, xp, level)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
    `);

    const adminId = insertUser.run('elyndor_admin', 'admin@elyndorinteractive.in', adminPwd.hash, adminPwd.salt, 'administrator', 'Elyndor Studio Admin', 'Official Elyndor Interactive Studio & Marketplace Administrator.', 'Nashik, India', 1200, 6).lastInsertRowid;
    const sellerId = insertUser.run('indie_forge', 'seller@elyndorinteractive.in', demoPwd.hash, demoPwd.salt, 'seller', 'IndieForge Studio (Demo)', 'Demo verified indie studio & asset creator.', 'Pune, India', 450, 3).lastInsertRowid;
    const modId = insertUser.run('elyndor_mod', 'mod@elyndorinteractive.in', demoPwd.hash, demoPwd.salt, 'moderator', 'Community Moderator (Demo)', 'Marketplace review & community moderator.', 'Nashik, India', 320, 2).lastInsertRowid;
    const customerId = insertUser.run('player_one', 'player@elyndorinteractive.in', demoPwd.hash, demoPwd.salt, 'customer', 'Aarav (Demo Player)', 'Indie game enthusiast & tactical chess player.', 'Mumbai, India', 150, 2).lastInsertRowid;

    // Create default wishlists for seeded users
    const insertWishlist = db.prepare('INSERT INTO wishlists (user_id, name, is_public, share_slug) VALUES (?, ?, 1, ?)');
    insertWishlist.run(adminId, 'Studio Favorites', 'wl-admin-' + Date.now());
    insertWishlist.run(sellerId, 'My Wishlist', 'wl-seller-' + Date.now());
    insertWishlist.run(modId, 'My Wishlist', 'wl-mod-' + Date.now());
    insertWishlist.run(customerId, 'Upcoming Must-Plays', 'wl-player-one');

    // Seller profiles
    db.prepare('INSERT INTO seller_profiles (user_id, studio_name, bio, website, verified, commission_pct) VALUES (?, ?, ?, ?, 1, 0.0)').run(
        adminId, 'Elyndor Interactive', 'Official Indie Game Studio based in Nashik, India.', 'https://elyndorinteractive.in'
    );
    db.prepare('INSERT INTO seller_profiles (user_id, studio_name, bio, website, verified, commission_pct) VALUES (?, ?, ?, ?, 1, 15.0)').run(
        sellerId, 'IndieForge Studio (Demo)', 'Demo partner studio creating tactical assets and tools.', 'https://elyndorinteractive.in'
    );

    // 2. Platform settings
    db.prepare('INSERT OR IGNORE INTO platform_settings (key, value) VALUES (?, ?)').run('default_commission_pct', '15');
    db.prepare('INSERT OR IGNORE INTO platform_settings (key, value) VALUES (?, ?)').run('tax_rate_pct', '18');
    db.prepare('INSERT OR IGNORE INTO platform_settings (key, value) VALUES (?, ?)').run('show_prices', 'false');

    // 3. Coupons
    db.prepare('INSERT OR IGNORE INTO coupons (code, discount_pct, max_uses, active) VALUES (?, ?, ?, 1)').run('ELYNDOR10', 10, 500);
    db.prepare('INSERT OR IGNORE INTO coupons (code, discount_pct, max_uses, active) VALUES (?, ?, ?, 1)').run('FOUNDER25', 25, 100);

    // 4. Achievements
    const insertAch = db.prepare('INSERT INTO achievements (code, title, description, xp_reward, condition_type, condition_value) VALUES (?, ?, ?, ?, ?, ?)');
    insertAch.run('FIRST_CLAIM', 'First Discovery', 'Claim or purchase your first product on Elyndor Marketplace.', 100, 'library_count', 1);
    insertAch.run('COLLECTOR_3', 'Vault Curator', 'Own 3 or more products in your personal library.', 250, 'library_count', 3);
    insertAch.run('CRITIC', 'Voice of the Arena', 'Publish your first verified product review.', 75, 'review_count', 1);
    insertAch.run('COMMUNITY_VOICE', 'Town Crier', 'Start a discussion in the Elyndor Community.', 60, 'post_count', 1);
    insertAch.run('WISHLIST_SCOUT', 'Scout Ahead', 'Add an upcoming title to your wishlist.', 40, 'wishlist_count', 1);

    // 5. Seed real Elyndor Interactive titles from data/content.json + clearly labelled demo digital asset
    const products = [
        {
            id: 'up-1',
            slug: 'turning-tides-broken-rules',
            title: 'Turning Tides: Broken Rules',
            subtitle: '2.5D Tabletop Puzzle Adventure',
            description: 'When the board breaks its own rules, will you outsmart the twist? Guide a plucky hooded pawn across an ancient tabletop diorama where physics and reality rewire with every step. Pre-register or claim early access passes.',
            features: ['Dynamic rule-bending puzzle mechanics', 'Handcrafted 2.5D tabletop dioramas', 'Original orchestral & ambient score', 'Cross-platform progression'],
            specs: { OS: 'Android 10+ / Windows 10', Storage: '450 MB', RAM: '4 GB' },
            category: 'Upcoming Games',
            subcategory: 'Puzzle Strategy',
            product_type: 'game',
            developer: 'Elyndor Interactive',
            publisher: 'Elyndor Interactive',
            seller_id: adminId,
            release_date: '2026 Q4',
            price_inr: 0,
            discount_pct: 0,
            tags: ['Pre-Register', '2.5D Puzzle', 'Tabletop', 'Indie'],
            version: '0.9.2-beta',
            download_size: '420 MB',
            platforms: ['Android', 'Windows'],
            availability_status: 'pre_register',
            cover_image: 'assets/turning_tides_1.jpg',
            gallery: ['assets/turning_tides_1.jpg', 'assets/turning_tides_2.jpg', 'assets/turning_tides_bg.jpg'],
            trailer_url: '',
            external_url: 'https://play.google.com/store/apps/details?id=com.turningtides.plottwist&pcampaignid=web_share',
            is_featured: 1,
            is_trending: 1
        },
        {
            id: 'up-2',
            slug: 'can-you-escape-my-brain',
            title: 'Can you escape my brain?',
            subtitle: 'Surreal Psychological Puzzle',
            description: 'A surreal psychological puzzle adventure navigating the labyrinthine corridors and hidden mysteries of the human subconscious.',
            features: ['Mind-bending spatial puzzles', 'Atmospheric dark surrealist art', 'Branching narrative memories'],
            specs: { OS: 'Windows 10 / 11', Storage: '1.2 GB', RAM: '8 GB' },
            category: 'Upcoming Games',
            subcategory: 'Psychological Puzzle',
            product_type: 'game',
            developer: 'Elyndor Interactive',
            publisher: 'Elyndor Interactive',
            seller_id: adminId,
            release_date: '2027 TBA',
            price_inr: 299,
            discount_pct: 20,
            tags: ['Psychological', 'Puzzle', 'In Development'],
            version: '0.4.0-alpha',
            download_size: '1.1 GB',
            platforms: ['Windows', 'Linux'],
            availability_status: 'in_development',
            cover_image: 'assets/escape_my_brain.png',
            gallery: ['assets/escape_my_brain.png'],
            trailer_url: '',
            external_url: '',
            is_featured: 1,
            is_trending: 0
        },
        {
            id: 'up-3',
            slug: 'project-origin',
            title: 'Project Origin',
            subtitle: 'Flagship Action-Adventure Set in Modern India',
            description: 'A narrative-driven atmospheric action-adventure game set in Modern India. Experience the protagonist\'s journey through grief, vengeance, and redemption.',
            features: ['Cinematic Indian narrative setting', 'Fluid melee & tactical combat', 'Full voice acting & original score'],
            specs: { OS: 'Windows 10/11 64-bit', Processor: 'Ryzen 5 / i5', RAM: '16 GB', GPU: 'RTX 2060+' },
            category: 'Upcoming Games',
            subcategory: 'Action-Adventure',
            product_type: 'game',
            developer: 'Elyndor Interactive',
            publisher: 'Elyndor Interactive',
            seller_id: adminId,
            release_date: '2027 TBA',
            price_inr: 799,
            discount_pct: 15,
            tags: ['Flagship', 'Action-Adventure', 'Modern India', 'Story Rich'],
            version: '0.5.1-preview',
            download_size: '4.8 GB',
            platforms: ['Windows'],
            availability_status: 'upcoming',
            cover_image: 'assets/turning_tides_bg.jpg',
            gallery: ['assets/turning_tides_bg.jpg'],
            trailer_url: '',
            external_url: 'originals.html',
            is_featured: 1,
            is_trending: 1
        },
        {
            id: 'up-4',
            slug: 'project-homies',
            title: 'Project Homies',
            subtitle: 'Multiplayer Social Street Adventure',
            description: 'An upcoming multiplayer social adventure exploring camaraderie, cityscapes, street culture, and shared journeys.',
            features: ['Co-op street exploration', 'Customizable squads & hangouts', 'Dynamic urban events'],
            specs: { OS: 'Windows 10 / Android', Storage: '2.0 GB', RAM: '8 GB' },
            category: 'Upcoming Games',
            subcategory: 'Multiplayer Social',
            product_type: 'game',
            developer: 'Elyndor Interactive',
            publisher: 'Elyndor Interactive',
            seller_id: adminId,
            release_date: '2027 TBA',
            price_inr: 399,
            discount_pct: 0,
            tags: ['Multiplayer', 'Co-op', 'Street Culture', 'In Development'],
            version: '0.3.0-proto',
            download_size: '850 MB',
            platforms: ['Windows', 'Android'],
            availability_status: 'in_development',
            cover_image: 'assets/project_homies.png',
            gallery: ['assets/project_homies.png'],
            trailer_url: '',
            external_url: '',
            is_featured: 0,
            is_trending: 1
        },
        {
            id: 'sp-1',
            slug: 'streetplay-early-access',
            title: 'STREETPLAY (Founder Beta Pass)',
            subtitle: 'Real-World GPS Territory & Fitness App',
            description: 'Turn your city into a real-world playground. Explore neighborhoods, capture GPS territories on foot, outpace rival runner squads, and forge health into unforgettable civic adventure.',
            features: ['Live GPS Polygon Capture', 'Runner Squad Territory Wars', 'Citywide Leaderboards', 'Local Partner Perks'],
            specs: { OS: 'iOS 15+ / Android 10+', GPS: 'Required', Storage: '180 MB' },
            category: 'Apps & Civic Tech',
            subcategory: 'Geo-Social Fitness',
            product_type: 'software',
            developer: 'Elyndor Interactive',
            publisher: 'Elyndor Interactive',
            seller_id: adminId,
            release_date: '2026 Beta',
            price_inr: 0,
            discount_pct: 0,
            tags: ['STREETPLAY', 'GPS', 'Fitness', 'Beta'],
            version: '1.0.0-beta',
            download_size: '165 MB',
            platforms: ['Android', 'iOS'],
            availability_status: 'pre_register',
            cover_image: 'assets/streetplay_mockup.png',
            gallery: ['assets/streetplay_mockup.png', 'assets/streetplay_screen1.png', 'assets/streetplay_screen2.png', 'assets/streetplay_screen3.png', 'assets/streetplay_screen4.png'],
            trailer_url: '',
            external_url: '#streetplay',
            is_featured: 1,
            is_trending: 1
        },
        {
            id: 'live-1',
            slug: 'spook-a-chess',
            title: 'Spook-A-Chess: Tactical Edition',
            subtitle: 'Dark Fantasy Tactical Chess Battler',
            description: 'A dark fantasy tactical chess battler blending classic strategy with arcane spellcasting, gothic isometric battlegrounds, and daily challenges.',
            features: ['Arcane spellcasting on classic chessboards', 'Gothic isometric arenas', 'Daily tactical challenges'],
            specs: { OS: 'Android 9+ / Windows', Storage: '240 MB', RAM: '3 GB' },
            category: 'Live Games',
            subcategory: 'Tactical Strategy',
            product_type: 'game',
            developer: 'Elyndor Interactive',
            publisher: 'Elyndor Interactive',
            seller_id: adminId,
            release_date: '2025',
            price_inr: 0,
            discount_pct: 0,
            tags: ['Chess', 'Tactical', 'Dark Fantasy', 'Free to Play'],
            version: '2.1.0',
            download_size: '240 MB',
            platforms: ['Android', 'Windows'],
            availability_status: 'available',
            cover_image: 'assets/spook_a_chess.png',
            gallery: ['assets/spook_a_chess.png'],
            trailer_url: 'assets/spook_a_chess.mp4',
            external_url: 'https://play.google.com/store/apps/details?id=com.spookachess.game',
            is_featured: 1,
            is_trending: 1
        },
        {
            id: 'demo-asset-1',
            slug: 'elyndor-dark-fantasy-ui-pack-demo',
            title: 'Dark Fantasy UI Kit (Demo Pack)',
            subtitle: 'Demo Creative Asset Pack for Testing Checkout & Downloads',
            description: 'Clearly labelled demo digital asset pack included to test paid cart checkout, coupon codes (try ELYNDOR10), license keys, and SHA-256 verified file downloads.',
            features: ['Gold & Obsidian UI frames', 'Demo license manifest included', 'Instant verified download'],
            specs: { Format: 'JSON + SVG Manifest', License: 'Demo Commercial' },
            category: 'Creative Assets',
            subcategory: 'UI & HUD Kits',
            product_type: 'asset',
            developer: 'IndieForge Studio (Demo)',
            publisher: 'Elyndor Marketplace',
            seller_id: sellerId,
            release_date: '2026',
            price_inr: 199,
            discount_pct: 25,
            tags: ['Demo Listing', 'UI Kit', 'Assets', 'Paid Test'],
            version: '1.0.0',
            download_size: '12 KB',
            platforms: ['Windows', 'macOS', 'Linux'],
            availability_status: 'available',
            cover_image: 'assets/background.png',
            gallery: ['assets/background.png'],
            trailer_url: '',
            external_url: '',
            is_featured: 0,
            is_trending: 1
        }
    ];

    const insertProduct = db.prepare(`
        INSERT INTO products (
            id, slug, title, subtitle, description, features_json, specs_json,
            category, subcategory, product_type, developer, publisher, seller_id,
            release_date, price_inr, discount_pct, final_price_inr, tags_json,
            version, download_size, platforms_json, availability_status, approval_status,
            cover_image, gallery_json, trailer_url, external_url, is_featured, is_trending
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?)
    `);

    const insertVersion = db.prepare(`
        INSERT INTO product_versions (product_id, version, changelog, file_name, file_size, sha256_hash)
        VALUES (?, ?, ?, ?, ?, ?)
    `);

    for (const p of products) {
        const finalPrice = Math.max(0, Math.round(p.price_inr * (1 - p.discount_pct / 100)));
        insertProduct.run(
            p.id, p.slug, p.title, p.subtitle, p.description,
            JSON.stringify(p.features), JSON.stringify(p.specs),
            p.category, p.subcategory, p.product_type, p.developer, p.publisher, p.seller_id,
            p.release_date, p.price_inr, p.discount_pct, finalPrice, JSON.stringify(p.tags),
            p.version, p.download_size, JSON.stringify(p.platforms), p.availability_status,
            p.cover_image, JSON.stringify(p.gallery), p.trailer_url, p.external_url,
            p.is_featured, p.is_trending
        );

        // Create a real downloadable build manifest file for authorized download verification
        const safeFileName = `${p.slug}-v${p.version}.txt`;
        const filePath = path.join(BUILDS_DIR, safeFileName);
        const content = [
            `ELYNDOR INTERACTIVE MARKETPLACE - AUTHORIZED DISTRIBUTION PACKAGE`,
            `================================================================`,
            `Product: ${p.title} (${p.id})`,
            `Version: ${p.version}`,
            `Developer: ${p.developer}`,
            `Platforms: ${p.platforms.join(', ')}`,
            `Release: ${p.release_date}`,
            `Status: ${p.availability_status}`,
            ``,
            `Description:`,
            p.description,
            ``,
            `Note: This is an authorized studio package/manifest delivered via Elyndor Marketplace.`
        ].join('\n');
        fs.writeFileSync(filePath, content, 'utf8');
        const hash = sha256Buffer(Buffer.from(content, 'utf8'));
        insertVersion.run(p.id, p.version, 'Initial marketplace release', safeFileName, `${Buffer.byteLength(content)} B`, hash);
    }

    // 6. Seed Community Groups & Starter Discussion
    const g1 = db.prepare('INSERT INTO community_groups (name, slug, description, category, owner_id, member_count) VALUES (?, ?, ?, ?, ?, 12)').run(
        'Tactical Strategists', 'tactical-strategists', 'Discuss Spook-A-Chess openings, Turning Tides board twists, and indie strategy.', 'Strategy', adminId
    ).lastInsertRowid;
    const g2 = db.prepare('INSERT INTO community_groups (name, slug, description, category, owner_id, member_count) VALUES (?, ?, ?, ?, ?, 8)').run(
        'STREETPLAY Runners Club', 'streetplay-runners', 'Share GPS turf captures, neighborhood routes, and squad challenges.', 'Fitness & GPS', adminId
    ).lastInsertRowid;

    db.prepare('INSERT INTO community_members (group_id, user_id) VALUES (?, ?)').run(g1, adminId);
    db.prepare('INSERT INTO community_members (group_id, user_id) VALUES (?, ?)').run(g2, adminId);

    const postId = db.prepare(`
        INSERT INTO community_posts (group_id, product_id, user_id, title, body, post_type, likes_count)
        VALUES (?, 'up-1', ?, ?, ?, 'announcement', 5)
    `).run(
        g1, adminId,
        'Welcome to the Elyndor Interactive Marketplace & Community!',
        'Explore our upcoming releases, pre-register for Turning Tides: Broken Rules & STREETPLAY, write reviews, earn XP, and manage your personal game library.'
    ).lastInsertRowid;

    db.prepare('INSERT INTO community_comments (post_id, user_id, body) VALUES (?, ?, ?)').run(
        postId, customerId, 'Excited for Turning Tides and Project Origin! Glad to be part of the community.'
    );

    // 7. Seed welcome notification for admin & demo customer
    db.prepare('INSERT INTO notifications (user_id, type, title, message, link) VALUES (?, ?, ?, ?, ?)').run(
        customerId, 'achievement', 'Welcome to Elyndor Marketplace', 'Browse upcoming games, claim free builds, or test checkout with coupon ELYNDOR10.', '#storefront'
    );
}

initSchema();
seedDatabase();

module.exports = {
    db,
    BUILDS_DIR
};

