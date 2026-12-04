/**
 * Elyndor Store Client SDK
 * Handles API communication, HttpOnly session auth, pending wishlist intent preservation,
 * INR/paise formatting, and graceful static fallback when API is offline.
 */
(function (global) {
    'use strict';

    const DEFAULT_API_BASE =
        window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1'
            ? 'http://localhost:4000/api'
            : 'https://api.elyndorinteractive.in/api';

    const API_BASE = localStorage.getItem('elyndor_store_api_base') || DEFAULT_API_BASE;
    const PENDING_WISHLIST_KEY = 'elyndor_pending_wishlist_game';

    function formatInr(paise) {
        if (!paise || paise <= 0) return 'Free';
        const rupees = paise / 100;
        return '₹' + rupees.toLocaleString('en-IN', {
            minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
            maximumFractionDigits: 2,
        });
    }

    function escapeHtml(str) {
        if (!str) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function showToast(message) {
        const existing = document.getElementById('elyndor-store-toast');
        if (existing) existing.remove();
        const el = document.createElement('div');
        el.id = 'elyndor-store-toast';
        el.className = 'store-toast';
        el.textContent = message;
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 3500);
    }

    async function apiFetch(path, options = {}) {
        const headers = Object.assign({}, options.headers || {});
        if (!(options.body instanceof FormData) && !headers['Content-Type']) {
            headers['Content-Type'] = 'application/json';
        }
        const res = await fetch(API_BASE + path, {
            ...options,
            headers,
            credentials: 'include',
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
            const err = new Error(data.error || `Request failed (${res.status})`);
            err.status = res.status;
            err.data = data;
            throw err;
        }
        return data;
    }

    async function getSessionUser() {
        try {
            const res = await apiFetch('/auth/me');
            return res.user;
        } catch {
            return null;
        }
    }

    function setPendingWishlist(gameId) {
        sessionStorage.setItem(PENDING_WISHLIST_KEY, gameId);
    }

    async function flushPendingWishlist() {
        const gameId = sessionStorage.getItem(PENDING_WISHLIST_KEY);
        if (!gameId) return false;
        try {
            await apiFetch(`/wishlist/${encodeURIComponent(gameId)}`, { method: 'POST' });
            sessionStorage.removeItem(PENDING_WISHLIST_KEY);
            showToast('Saved your wishlisted game to your account.');
            return true;
        } catch {
            return false;
        }
    }

    async function syncUtilityCounters() {
        const user = await getSessionUser();
        const wishEl = document.getElementById('store-nav-wishlist-count');
        const cartEl = document.getElementById('store-nav-cart-count');
        const accEl = document.getElementById('store-nav-account-label');

        if (user) {
            if (wishEl) wishEl.textContent = String(user.wishlistCount ?? 0);
            if (cartEl) cartEl.textContent = String(user.cartCount ?? 0);
            if (accEl) accEl.textContent = user.displayName || 'Account';
        } else {
            if (wishEl) wishEl.textContent = '0';
            if (cartEl) cartEl.textContent = '0';
            if (accEl) accEl.textContent = 'Sign In';
        }
        return user;
    }

    async function toggleWishlist(gameId, btnEl) {
        const user = await getSessionUser();
        if (!user) {
            setPendingWishlist(gameId);
            const returnUrl = encodeURIComponent(window.location.href);
            window.location.href = `account.html?redirect=${returnUrl}`;
            return;
        }
        const isWishlisted = btnEl?.classList.contains('wishlisted');
        try {
            const res = await apiFetch(`/wishlist/${encodeURIComponent(gameId)}`, {
                method: isWishlisted ? 'DELETE' : 'POST',
            });
            if (btnEl) {
                btnEl.classList.toggle('wishlisted', !isWishlisted);
                btnEl.textContent = !isWishlisted ? '♥ Wishlisted' : '♡ Wishlist';
            }
            const wishEl = document.getElementById('store-nav-wishlist-count');
            if (wishEl && typeof res.count === 'number') wishEl.textContent = String(res.count);
            showToast(!isWishlisted ? 'Added to your wishlist.' : 'Removed from wishlist.');
        } catch (err) {
            showToast(err.message);
        }
    }

    async function addToCart(gameId) {
        const user = await getSessionUser();
        if (!user) {
            const returnUrl = encodeURIComponent(window.location.href);
            window.location.href = `account.html?redirect=${returnUrl}`;
            return;
        }
        try {
            const res = await apiFetch('/cart/items', {
                method: 'POST',
                body: JSON.stringify({ gameId, quantity: 1 }),
            });
            const cartEl = document.getElementById('store-nav-cart-count');
            if (cartEl && typeof res.count === 'number') cartEl.textContent = String(res.count);
            showToast('Added to cart.');
        } catch (err) {
            showToast(err.message);
        }
    }

    // Marketplace-only fallback catalog when backend API is offline (excludes games.html titles)
    async function loadFallbackCatalog() {
        return [
            {
                id: 'mkt-streetplay',
                slug: 'streetplay',
                title: 'STREETPLAY',
                subtitle: 'Move. Capture. Belong.',
                shortDescription: 'Turn your city into a real-world playground. Explore neighborhoods, capture GPS territories on foot, and outpace rival runner squads.',
                longDescription: 'Turn your city into a real-world playground. Explore neighborhoods, capture GPS territories on foot, outpace rival runner squads, and forge health into unforgettable civic adventure.',
                developerName: 'Elyndor Interactive',
                publisherName: 'Elyndor Interactive',
                isOriginal: true,
                isFeatured: true,
                isPopular: true,
                availability: 'UPCOMING',
                preorderEnabled: false,
                platforms: ['Android', 'iOS'],
                coverImageUrl: 'assets/streetplay_mockup.png',
                heroBannerUrl: 'assets/streetplay_mockup.png',
                images: [
                    { url: 'assets/streetplay_screen1.png', altText: 'STREETPLAY Onboarding' },
                    { url: 'assets/streetplay_screen2.png', altText: 'STREETPLAY Dashboard' },
                    { url: 'assets/streetplay_screen3.png', altText: 'STREETPLAY Capture Run' },
                    { url: 'assets/streetplay_screen4.png', altText: 'STREETPLAY Territory Wars' },
                ],
                externalStoreUrl: 'apps.html',
                categories: [{ slug: 'civic-gps', name: 'Civic & Geolocation' }],
                tags: [],
                pricing: {
                    currency: 'INR',
                    listedPricePaise: 0,
                    finalPricePaise: 0,
                    discountPaise: 0,
                    taxMode: 'INCLUSIVE',
                    gstRateBps: 1800,
                    activeSaleName: null,
                },
            },
        ];
    }

    global.ElyndorStore = {
        API_BASE,
        formatInr,
        escapeHtml,
        showToast,
        apiFetch,
        getSessionUser,
        flushPendingWishlist,
        syncUtilityCounters,
        toggleWishlist,
        addToCart,
        loadFallbackCatalog,
    };

    document.addEventListener('DOMContentLoaded', () => {
        syncUtilityCounters();
    });
})(window);
