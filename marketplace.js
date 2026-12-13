/**
 * Elyndor Interactive - Digital Marketplace Controller
 * Connects Storefront, Product Details, Auth, Dashboard, Library, Wishlist,
 * Cart/Checkout, Reviews, Community, Achievements, Seller Portal & Admin Panel.
 */
(function () {
    'use strict';

    const state = {
        user: null,
        csrfToken: '',
        sellerProfile: null,
        products: [],
        showPrices: false,
        marketplaceConfig: null,
        cart: { items: [], subtotal: 0, taxRate: 18, tax: 0, total: 0 },
        wishlists: [],
        notifications: [],
        unreadCount: 0,
        carouselIndex: 0,
        libraryViewMode: 'grid',
        recentlyViewed: JSON.parse(localStorage.getItem('elyndor_mp_recent') || '[]'),
        searchHistory: JSON.parse(localStorage.getItem('elyndor_mp_searches') || '[]'),
        appliedCoupon: null
    };

    function esc(str) {
        if (str === null || str === undefined) return '';
        return String(str)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatPrice(inr) {
        const n = Number(inr) || 0;
        return n === 0 ? 'Free' : `₹${n.toLocaleString('en-IN')}`;
    }

    function toast(msg) {
        const stack = document.getElementById('mp-toast-stack');
        if (!stack) return;
        const el = document.createElement('div');
        el.className = 'mp-toast';
        el.textContent = msg;
        stack.appendChild(el);
        setTimeout(() => {
            el.style.opacity = '0';
            setTimeout(() => el.remove(), 250);
        }, 3200);
    }

    async function api(url, options = {}) {
        const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
        if (state.csrfToken) headers['X-CSRF-Token'] = state.csrfToken;
        const res = await fetch(url, { credentials: 'same-origin', ...options, headers });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
        return data;
    }

    // ========================
    // INITIALIZATION & NAVIGATION
    // ========================
    async function init() {
        bindEvents();
        await Promise.all([refreshSession(), loadProducts(), loadMarketplaceConfig()]);
        renderCarousel();
        renderRecentlyViewed();
        if (state.user) {
            await Promise.all([loadCart(), loadWishlists(), loadNotifications()]);
        }
        setInterval(() => {
            const slides = document.querySelectorAll('.mp-carousel-slide');
            if (slides.length > 1) {
                state.carouselIndex = (state.carouselIndex + 1) % slides.length;
                updateCarouselActive();
            }
        }, 6500);
    }

    async function loadMarketplaceConfig() {
        try {
            const res = await api('/api/marketplace-config');
            if (res && res.config) {
                state.marketplaceConfig = res.config;
                const c = res.config;
                const setTxt = (id, v) => { const el = document.getElementById(id); if (el && v) el.textContent = v; };
                setTxt('mp-hero-badge', c.badge);
                setTxt('mp-hero-title', c.title);
                setTxt('mp-hero-subtitle', c.subtitle);
                setTxt('mp-sp-eyebrow-text', c.streetplayEyebrow);
                setTxt('mp-sp-title', c.streetplayTitle);
                setTxt('mp-sp-desc', c.streetplayDesc);
                setTxt('mp-sp-cta', c.streetplayCta);
                setTxt('mp-sp-waitlist-title', c.streetplayWaitlistTitle);
                setTxt('mp-sp-waitlist-desc', c.streetplayWaitlistDesc);
            }
        } catch (e) {}
    }

    async function refreshSession() {
        try {
            const data = await api('/api/auth/me');
            state.user = data.user;
            state.csrfToken = data.csrfToken || '';
            state.sellerProfile = data.sellerProfile || null;
            updateAuthUI();
        } catch (e) {
            state.user = null;
            updateAuthUI();
        }
    }

    function updateAuthUI() {
        const accountBtn = document.getElementById('mp-account-btn');
        const sellerTab = document.querySelector('.mp-tab-btn[data-view="seller"]');
        const adminTab = document.querySelector('.mp-tab-btn[data-view="admin"]');
        const notifWrap = document.getElementById('mp-notif-wrap');

        if (state.user) {
            accountBtn.innerHTML = `
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>
                <span>${esc(state.user.display_name)}</span>
                <span class="mp-badge-count">Lv.${state.user.level}</span>
            `;
            if (notifWrap) notifWrap.style.display = 'inline-block';
            if (sellerTab) sellerTab.style.display = 'none';
            if (adminTab) adminTab.style.display = ['administrator', 'moderator'].includes(state.user.role) ? 'inline-flex' : 'none';
        } else {
            accountBtn.innerHTML = `
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><polyline points="10 17 15 12 10 7"/><line x1="15" y1="12" x2="3" y2="12"/></svg>
                <span>Sign In</span>
            `;
            if (notifWrap) notifWrap.style.display = 'none';
            if (adminTab) adminTab.style.display = 'none';
        }
    }

    function switchView(viewName) {
        document.querySelectorAll('.mp-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.view === viewName));
        document.querySelectorAll('.mp-view').forEach(v => v.classList.toggle('active', v.id === `view-${viewName}`));

        if (viewName === 'library') loadLibrary();
        if (viewName === 'wishlist') loadWishlistView();
        if (viewName === 'community') loadCommunity();
        if (viewName === 'dashboard') loadDashboard();
        if (viewName === 'seller') loadSellerPortal();
        if (viewName === 'admin') loadAdminPanel();
    }

    // ========================
    // STOREFRONT & CATALOGUE
    // ========================
    async function loadProducts() {
        const grid = document.getElementById('mp-catalog-grid');
        if (grid) {
            grid.innerHTML = '<div class="mp-panel" style="grid-column:1/-1; text-align:center; color:var(--mp-muted);">Loading marketplace catalog...</div>';
        }

        const q = document.getElementById('mp-search-input')?.value.trim() || '';
        const category = document.getElementById('mp-filter-category')?.value || 'all';
        const type = document.getElementById('mp-filter-type')?.value || 'all';
        const status = document.getElementById('mp-filter-status')?.value || 'all';
        const sort = document.getElementById('mp-filter-sort')?.value || 'featured';
        const discounted = document.getElementById('mp-filter-discount')?.checked ? 'true' : '';

        const params = new URLSearchParams({ q, category, type, status, sort, discounted });
        try {
            const data = await api(`/api/products?${params.toString()}`);
            state.products = data.products || [];
            state.showPrices = Boolean(data.showPrices);
            const dealsSec = document.getElementById('mp-deals-section');
            const discFilterLbl = document.getElementById('mp-discount-filter-label');
            if (dealsSec) dealsSec.style.display = state.showPrices ? 'block' : 'none';
            if (discFilterLbl) discFilterLbl.style.display = state.showPrices ? 'inline-flex' : 'none';
            renderCatalog();
            renderShelves();
        } catch (err) {
            if (grid) grid.innerHTML = `<div class="mp-panel" style="grid-column:1/-1; color:#ff8a7d;">Failed to load catalog: ${esc(err.message)}</div>`;
        }
    }

    function productCardHtml(p) {
        const statusLabels = {
            available: { text: 'Available', cls: 'mp-pill-emerald' },
            upcoming: { text: 'Upcoming', cls: 'mp-pill-gold' },
            pre_register: { text: 'Pre-Register', cls: 'mp-pill-gold' },
            in_development: { text: 'In Development', cls: 'mp-pill-dark' }
        };
        const st = statusLabels[p.availability_status] || statusLabels.available;
        const discountBadge = (state.showPrices && p.discount_pct > 0) ? `<span class="mp-pill mp-pill-crimson">-${p.discount_pct}%</span>` : '';
        const oldPrice = (state.showPrices && p.discount_pct > 0) ? `<span class="mp-price-old">${formatPrice(p.price_inr)}</span>` : '';
        const stars = p.rating_count > 0 ? `★ ${p.rating_avg} (${p.rating_count})` : 'New';
        const priceBlock = state.showPrices
            ? `<div class="mp-price-box">${oldPrice}<span class="mp-price-final">${formatPrice(p.final_price_inr)}</span></div>`
            : `<span style="font-size:0.78rem; color:var(--mp-muted);">${esc(p.platforms.slice(0, 2).join(' • '))}</span>`;
        const actionLabel = state.showPrices
            ? (p.final_price_inr === 0 ? 'Claim' : 'Add')
            : (p.availability_status === 'pre_register' ? 'Pre-Register' : 'Get');

        return `
            <article class="mp-card">
                <div class="mp-card-thumb" style="background-image: url('${esc(p.cover_image)}')" onclick="window.mpOpenProduct('${esc(p.id)}')">
                    <div class="mp-card-badges">
                        <span class="mp-pill ${st.cls}">${st.text}</span>
                        ${discountBadge}
                    </div>
                </div>
                <div class="mp-card-body">
                    <div class="mp-card-meta">
                        <span>${esc(p.category)} • ${esc(p.product_type)}</span>
                        <span style="color:var(--mp-gold);">${stars}</span>
                    </div>
                    <h3 class="mp-card-title" onclick="window.mpOpenProduct('${esc(p.id)}')">${esc(p.title)}</h3>
                    <p class="mp-card-desc">${esc(p.description)}</p>
                    <div class="mp-card-footer">
                        ${priceBlock}
                        <div style="display:flex; gap:0.35rem;">
                            <button type="button" class="mp-btn mp-btn-ghost" title="Add to Wishlist" onclick="window.mpAddWishlist('${esc(p.id)}')">♡</button>
                            <button type="button" class="mp-btn mp-btn-gold" onclick="window.mpAddToCart('${esc(p.id)}')">
                                ${actionLabel}
                            </button>
                        </div>
                    </div>
                </div>
            </article>
        `;
    }

    function renderCatalog() {
        const grid = document.getElementById('mp-catalog-grid');
        const countEl = document.getElementById('mp-catalog-count');
        if (!grid) return;
        if (countEl) countEl.textContent = `${state.products.length} item(s)`;
        if (state.products.length === 0) {
            grid.innerHTML = `<div class="mp-panel" style="grid-column:1/-1; text-align:center; color:var(--mp-muted);">No matching products found. Try clearing your filters.</div>`;
            return;
        }
        grid.innerHTML = state.products.map(productCardHtml).join('');
    }

    function renderShelves() {
        const dealsEl = document.getElementById('mp-deals-grid');
        if (dealsEl) {
            const deals = state.products.filter(p => p.discount_pct > 0);
            dealsEl.innerHTML = deals.length ? deals.slice(0, 4).map(productCardHtml).join('') : '<p style="color:var(--mp-muted);">No active discounts right now.</p>';
        }
        const upcomingEl = document.getElementById('mp-upcoming-shelf');
        if (upcomingEl) {
            const upcoming = state.products.filter(p => ['upcoming', 'pre_register', 'in_development'].includes(p.availability_status));
            upcomingEl.innerHTML = upcoming.length ? upcoming.map(productCardHtml).join('') : '<p style="color:var(--mp-muted);">No upcoming titles listed.</p>';
        }
    }

    function renderCarousel() {
        const container = document.getElementById('mp-featured-carousel');
        if (!container) return;
        const featured = state.products.filter(p => p.is_featured).slice(0, 4);
        if (featured.length === 0) {
            container.style.display = 'none';
            return;
        }
        container.style.display = 'block';
        container.innerHTML = featured.map((p, idx) => `
            <div class="mp-carousel-slide ${idx === 0 ? 'active' : ''}" data-cidx="${idx}">
                <div class="mp-carousel-media" style="background-image: url('${esc(p.cover_image)}')"></div>
                <div class="mp-carousel-info">
                    <span class="mp-eyebrow">Featured Spotlight • ${esc(p.category)}</span>
                    <h2 class="mp-carousel-title">${esc(p.title)}</h2>
                    <p class="mp-carousel-desc">${esc(p.description)}</p>
                    <div style="display:flex; align-items:center; gap:0.8rem; flex-wrap:wrap;">
                        ${state.showPrices ? `<span class="mp-price-final" style="font-size:1.25rem;">${formatPrice(p.final_price_inr)}</span>` : ''}
                        ${(state.showPrices && p.discount_pct > 0) ? `<span class="mp-pill mp-pill-crimson">Save ${p.discount_pct}%</span>` : ''}
                        <span style="color:var(--mp-muted); font-size:0.84rem;">${p.platforms.join(' • ')}</span>
                    </div>
                    <div style="display:flex; gap:0.7rem; margin-top:0.4rem; flex-wrap:wrap;">
                        <button type="button" class="mp-btn mp-btn-gold" onclick="window.mpOpenProduct('${esc(p.id)}')">View Details</button>
                        <button type="button" class="mp-btn mp-btn-outline" onclick="window.mpAddToCart('${esc(p.id)}')">${state.showPrices ? (p.final_price_inr === 0 ? 'Claim Free' : 'Add to Cart') : 'Get / Claim'}</button>
                        <button type="button" class="mp-btn mp-btn-ghost" onclick="window.mpAddWishlist('${esc(p.id)}')">♡ Wishlist</button>
                    </div>
                </div>
            </div>
        `).join('') + `
            <div class="mp-carousel-controls">
                ${featured.map((_, idx) => `<button type="button" class="mp-carousel-dot ${idx === 0 ? 'active' : ''}" onclick="window.mpSetCarousel(${idx})"></button>`).join('')}
            </div>
        `;
    }

    function updateCarouselActive() {
        document.querySelectorAll('.mp-carousel-slide').forEach((s, i) => s.classList.toggle('active', i === state.carouselIndex));
        document.querySelectorAll('.mp-carousel-dot').forEach((d, i) => d.classList.toggle('active', i === state.carouselIndex));
    }

    window.mpSetCarousel = function (idx) {
        state.carouselIndex = idx;
        updateCarouselActive();
    };

    function renderRecentlyViewed() {
        const el = document.getElementById('mp-recent-grid');
        if (!el) return;
        const items = state.recentlyViewed.map(id => state.products.find(p => p.id === id)).filter(Boolean).slice(0, 4);
        if (!items.length) {
            document.getElementById('mp-recent-section').style.display = 'none';
            return;
        }
        document.getElementById('mp-recent-section').style.display = 'block';
        el.innerHTML = items.map(productCardHtml).join('');
    }

    // ========================
    // PRODUCT DETAIL MODAL & REVIEWS
    // ========================
    window.mpOpenProduct = async function (productId) {
        const modal = document.getElementById('mp-product-modal');
        const body = document.getElementById('mp-product-modal-body');
        if (!modal || !body) return;
        modal.classList.add('open');
        body.innerHTML = '<p style="color:var(--mp-muted);">Loading product details...</p>';

        // Save recently viewed
        state.recentlyViewed = [productId, ...state.recentlyViewed.filter(x => x !== productId)].slice(0, 8);
        localStorage.setItem('elyndor_mp_recent', JSON.stringify(state.recentlyViewed));
        renderRecentlyViewed();

        try {
            const data = await api(`/api/products/${encodeURIComponent(productId)}`);
            const p = data.product;
            const gallery = p.gallery && p.gallery.length ? p.gallery : [p.cover_image];
            const specsHtml = Object.entries(p.specs || {}).map(([k, v]) => `<div><strong style="color:var(--mp-gold);">${esc(k)}:</strong> ${esc(v)}</div>`).join('');
            const featuresHtml = (p.features || []).map(f => `<li>${esc(f)}</li>`).join('');

            // Rating distribution
            const dist = [5, 4, 3, 2, 1].map(star => {
                const cnt = data.reviews.filter(r => r.rating === star).length;
                const pct = data.reviews.length ? Math.round((cnt / data.reviews.length) * 100) : 0;
                return `<div style="display:flex; align-items:center; gap:0.5rem; font-size:0.78rem;">
                    <span style="width:28px;">${star}★</span>
                    <div style="flex:1; height:6px; background:#1c1a17; border-radius:3px; overflow:hidden;">
                        <div style="width:${pct}%; height:100%; background:var(--mp-gold);"></div>
                    </div>
                    <span style="width:28px; text-align:right; color:var(--mp-muted);">${cnt}</span>
                </div>`;
            }).join('');

            body.innerHTML = `
                <div style="display:grid; grid-template-columns: 1.2fr 1fr; gap:1.6rem; align-items:start;">
                    <div>
                        <img id="mp-pd-main-img" src="${esc(gallery[0])}" alt="${esc(p.title)}" style="width:100%; height:290px; object-fit:cover; border-radius:8px; border:1px solid var(--mp-border); background:#050505;">
                        <div style="display:flex; gap:0.5rem; margin-top:0.6rem; flex-wrap:wrap;">
                            ${gallery.map(img => `<img src="${esc(img)}" onclick="document.getElementById('mp-pd-main-img').src='${esc(img)}'" style="width:68px; height:46px; object-fit:cover; border-radius:4px; cursor:pointer; border:1px solid var(--mp-border-subtle);">`).join('')}
                        </div>
                        ${p.trailer_url ? `<video src="${esc(p.trailer_url)}" controls muted style="width:100%; margin-top:0.8rem; border-radius:8px; max-height:220px;"></video>` : ''}
                    </div>
                    <div style="display:flex; flex-direction:column; gap:0.75rem;">
                        <span class="mp-eyebrow">${esc(p.category)} • ${esc(p.subcategory)}</span>
                        <h2 style="font-family:'Cinzel',serif; margin:0; font-size:1.65rem;">${esc(p.title)}</h2>
                        <p style="color:var(--mp-muted); font-size:0.84rem; margin:0;">Developer: <strong style="color:var(--mp-text);">${esc(p.developer)}</strong> • Version ${esc(p.version)} • ${esc(p.download_size)}</p>
                        <p style="color:var(--mp-body); font-size:0.92rem; line-height:1.6;">${esc(p.description)}</p>
                        <div style="display:flex; gap:0.4rem; flex-wrap:wrap;">
                            ${(p.tags || []).map(t => `<span class="mp-pill mp-pill-dark">${esc(t)}</span>`).join('')}
                        </div>
                        <div style="display:flex; align-items:center; gap:0.8rem; padding:0.75rem 0; border-top:1px solid var(--mp-border-subtle); border-bottom:1px solid var(--mp-border-subtle);">
                            ${(state.showPrices && p.discount_pct > 0) ? `<span class="mp-price-old">${formatPrice(p.price_inr)}</span>` : ''}
                            ${state.showPrices ? `<span class="mp-price-final" style="font-size:1.4rem;">${formatPrice(p.final_price_inr)}</span>` : ''}
                            <span style="color:var(--mp-muted); font-size:0.82rem;">Platforms: ${esc(p.platforms.join(', '))}</span>
                        </div>
                        <div style="display:flex; gap:0.6rem; flex-wrap:wrap;">
                            ${data.owned
                                ? `<button type="button" class="mp-btn mp-btn-gold" onclick="window.mpDownloadProduct('${esc(p.id)}')">⬇ Download Package</button>`
                                : `<button type="button" class="mp-btn mp-btn-gold" onclick="window.mpAddToCart('${esc(p.id)}')">${state.showPrices ? (p.final_price_inr === 0 ? 'Claim to Library' : 'Add to Cart') : 'Claim to Library'}</button>`
                            }
                            <button type="button" class="mp-btn mp-btn-outline" onclick="window.mpAddWishlist('${esc(p.id)}')">♡ Add to Wishlist</button>
                            <button type="button" class="mp-btn mp-btn-ghost" onclick="navigator.clipboard?.writeText(location.origin + '/marketplace.html?product=${esc(p.id)}'); alert('Product link copied!')">Share</button>
                            ${p.external_url ? `<a href="${esc(p.external_url)}" target="_blank" class="mp-btn mp-btn-ghost">External Link ↗</a>` : ''}
                        </div>
                    </div>
                </div>

                <div style="display:grid; grid-template-columns:1fr 1fr; gap:1.2rem; margin-top:1.5rem;">
                    <div class="mp-panel" style="margin:0;">
                        <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.5rem;">Key Features</h4>
                        <ul style="padding-left:1.2rem; color:var(--mp-body); font-size:0.86rem; line-height:1.7;">${featuresHtml || '<li>Official Elyndor Interactive release</li>'}</ul>
                    </div>
                    <div class="mp-panel" style="margin:0;">
                        <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.5rem;">Specifications &amp; Requirements</h4>
                        <div style="font-size:0.86rem; color:var(--mp-body); display:flex; flex-direction:column; gap:0.35rem;">${specsHtml || 'Digital distribution'}</div>
                    </div>
                </div>

                <div class="mp-panel" style="margin-top:1.4rem;">
                    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:1.5rem; flex-wrap:wrap;">
                        <div style="min-width:220px; flex:1;">
                            <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.4rem;">Customer Reviews (${data.reviews.length})</h4>
                            <div style="font-size:1.5rem; font-weight:700; color:var(--mp-text); margin-bottom:0.5rem;">★ ${p.rating_avg || '0.0'} <span style="font-size:0.82rem; color:var(--mp-muted);">/ 5.0</span></div>
                            ${dist}
                        </div>
                        <form id="mp-review-form" style="flex:1.6; min-width:260px; display:flex; flex-direction:column; gap:0.5rem;">
                            <strong style="font-size:0.88rem; color:var(--mp-text);">Write a Review</strong>
                            <div style="display:flex; gap:0.5rem;">
                                <select id="mp-rev-rating" class="mp-select">
                                    <option value="5">5 ★ Masterpiece</option>
                                    <option value="4">4 ★ Great</option>
                                    <option value="3">3 ★ Good</option>
                                    <option value="2">2 ★ Fair</option>
                                    <option value="1">1 ★ Poor</option>
                                </select>
                                <input type="text" id="mp-rev-title" class="mp-input" placeholder="Review headline" style="flex:1;" required>
                            </div>
                            <textarea id="mp-rev-body" class="mp-textarea" rows="2" placeholder="Share your thoughts on gameplay, visuals, or performance..." required></textarea>
                            <button type="submit" class="mp-btn mp-btn-gold" style="align-self:flex-start;">Submit Review</button>
                        </form>
                    </div>
                    <div style="margin-top:1rem; display:flex; flex-direction:column; gap:0.75rem;">
                        ${data.reviews.map(r => `
                            <div style="padding:0.8rem; background:#090808; border:1px solid var(--mp-border-subtle); border-radius:6px;">
                                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.4rem;">
                                    <div>
                                        <strong style="color:var(--mp-gold);">${'★'.repeat(r.rating)}</strong>
                                        <strong style="margin-left:0.4rem;">${esc(r.title)}</strong>
                                        ${r.is_verified_purchase ? '<span class="mp-pill mp-pill-emerald" style="margin-left:0.5rem;">Verified Owner</span>' : ''}
                                    </div>
                                    <span style="font-size:0.76rem; color:var(--mp-muted);">by ${esc(r.display_name)} (Lv.${r.level})</span>
                                </div>
                                <p style="font-size:0.86rem; color:var(--mp-body); margin:0.4rem 0;">${esc(r.body)}</p>
                                <div style="display:flex; gap:0.5rem;">
                                    <button type="button" class="mp-btn mp-btn-ghost" style="padding:0.25rem 0.6rem; font-size:0.75rem;" onclick="window.mpVoteReview(${r.id}, 'helpful', '${esc(p.id)}')">👍 Helpful (${r.helpful_count})</button>
                                    <button type="button" class="mp-btn mp-btn-ghost" style="padding:0.25rem 0.6rem; font-size:0.75rem;" onclick="window.mpVoteReview(${r.id}, 'report', '${esc(p.id)}')">⚑ Report</button>
                                </div>
                            </div>
                        `).join('') || '<p style="color:var(--mp-muted); font-size:0.85rem;">No reviews yet. Be the first!</p>'}
                    </div>
                </div>
            `;

            document.getElementById('mp-review-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                try {
                    await api(`/api/products/${encodeURIComponent(p.id)}/reviews`, {
                        method: 'POST',
                        body: JSON.stringify({
                            rating: document.getElementById('mp-rev-rating').value,
                            title: document.getElementById('mp-rev-title').value,
                            body: document.getElementById('mp-rev-body').value
                        })
                    });
                    toast('Review published!');
                    window.mpOpenProduct(p.id);
                    loadProducts();
                } catch (err) {
                    toast(err.message);
                }
            });
        } catch (err) {
            body.innerHTML = `<p style="color:#ff8a7d;">${esc(err.message)}</p>`;
        }
    };

    window.mpVoteReview = async function (revId, action, productId) {
        try {
            await api(`/api/reviews/${revId}/${action}`, { method: 'POST' });
            toast(action === 'helpful' ? 'Marked helpful!' : 'Review reported for moderation.');
            window.mpOpenProduct(productId);
        } catch (err) {
            toast(err.message);
        }
    };

    // ========================
    // CART, WISHLIST & CHECKOUT
    // ========================
    async function loadCart() {
        try {
            state.cart = await api('/api/cart');
            const badge = document.getElementById('mp-cart-count');
            if (badge) badge.textContent = state.cart.items.length;
        } catch (e) {}
    }

    window.mpAddToCart = async function (productId) {
        if (!state.user) {
            openAuthModal();
            toast('Please sign in to add items to your cart.');
            return;
        }
        try {
            await api('/api/cart', { method: 'POST', body: JSON.stringify({ product_id: productId }) });
            await loadCart();
            toast('Added to cart!');
        } catch (err) {
            toast(err.message);
        }
    };

    window.mpRemoveFromCart = async function (productId) {
        try {
            await api(`/api/cart/${encodeURIComponent(productId)}`, { method: 'DELETE' });
            await loadCart();
            renderCartModal();
        } catch (err) {
            toast(err.message);
        }
    };

    function renderCartModal() {
        const body = document.getElementById('mp-cart-modal-body');
        if (!body) return;
        const items = state.cart.items || [];
        if (items.length === 0) {
            body.innerHTML = '<p style="color:var(--mp-muted); text-align:center; padding:1.5rem 0;">Your shopping cart is empty.</p>';
            return;
        }
        const discountPct = state.appliedCoupon ? state.appliedCoupon.discount_pct : 0;
        const discountInr = Math.round(state.cart.subtotal * (discountPct / 100));
        const afterDisc = Math.max(0, state.cart.subtotal - discountInr);
        const taxInr = Math.round(afterDisc * ((state.cart.taxRate || 18) / 100));
        const totalInr = afterDisc + taxInr;

        body.innerHTML = `
            <div style="display:flex; flex-direction:column; gap:0.75rem;">
                ${items.map(i => `
                    <div class="mp-list-row">
                        <div style="display:flex; align-items:center; gap:0.8rem;">
                            <img src="${esc(i.cover_image)}" style="width:52px; height:52px; object-fit:cover; border-radius:4px;">
                            <div>
                                <strong>${esc(i.title)}</strong>
                                <div style="font-size:0.78rem; color:var(--mp-muted);">${esc(i.product_type)}</div>
                            </div>
                        </div>
                        <div style="display:flex; align-items:center; gap:0.8rem;">
                            <strong style="color:var(--mp-gold);">${formatPrice(i.final_price_inr)}</strong>
                            <button type="button" class="mp-btn mp-btn-danger" onclick="window.mpRemoveFromCart('${esc(i.product_id)}')">Remove</button>
                        </div>
                    </div>
                `).join('')}
            </div>

            <div style="display:flex; gap:0.5rem; margin-top:1rem;">
                <input type="text" id="mp-coupon-input" class="mp-input" placeholder="Coupon code (try ELYNDOR10)" value="${esc(state.appliedCoupon?.code || '')}" style="flex:1;">
                <button type="button" class="mp-btn mp-btn-outline" id="mp-apply-coupon-btn">Apply</button>
            </div>

            <div class="mp-panel" style="margin-top:1rem;">
                <div style="display:flex; justify-content:space-between; font-size:0.88rem; margin-bottom:0.35rem;"><span>Subtotal</span><span>${formatPrice(state.cart.subtotal)}</span></div>
                ${discountInr > 0 ? `<div style="display:flex; justify-content:space-between; font-size:0.88rem; color:#4caf50; margin-bottom:0.35rem;"><span>Coupon (${esc(state.appliedCoupon.code)} -${discountPct}%)</span><span>-${formatPrice(discountInr)}</span></div>` : ''}
                <div style="display:flex; justify-content:space-between; font-size:0.88rem; margin-bottom:0.35rem;"><span>Estimated Tax (GST ${state.cart.taxRate || 18}%)</span><span>${formatPrice(taxInr)}</span></div>
                <div style="display:flex; justify-content:space-between; font-size:1.15rem; font-weight:700; color:var(--mp-gold); border-top:1px solid var(--mp-border-subtle); padding-top:0.5rem; margin-top:0.5rem;">
                    <span>Total</span><span>${formatPrice(totalInr)}</span>
                </div>
                <div style="display:flex; gap:0.6rem; margin-top:1rem; align-items:center; flex-wrap:wrap;">
                    <select id="mp-pay-provider" class="mp-select">
                        <option value="razorpay">Razorpay (UPI / Cards / India)</option>
                        <option value="stripe">Stripe (Global Cards)</option>
                    </select>
                    <button type="button" id="mp-checkout-btn" class="mp-btn mp-btn-gold" style="flex:1;">Complete Secure Checkout</button>
                </div>
            </div>
        `;

        document.getElementById('mp-apply-coupon-btn').addEventListener('click', async () => {
            const code = document.getElementById('mp-coupon-input').value.trim();
            if (!code) return;
            try {
                const res = await api('/api/coupons/validate', { method: 'POST', body: JSON.stringify({ code }) });
                state.appliedCoupon = res;
                toast(`Coupon ${res.code} applied (-${res.discount_pct}%)`);
                renderCartModal();
            } catch (err) {
                toast(err.message);
            }
        });

        document.getElementById('mp-checkout-btn').addEventListener('click', async () => {
            try {
                const provider = document.getElementById('mp-pay-provider').value;
                const orderRes = await api('/api/checkout/create-order', {
                    method: 'POST',
                    body: JSON.stringify({ coupon_code: state.appliedCoupon?.code || '', provider })
                });
                const verifyRes = await api('/api/checkout/verify-payment', {
                    method: 'POST',
                    body: JSON.stringify({
                        order_number: orderRes.order.order_number,
                        signature: orderRes.gatewaySignature
                    })
                });
                state.appliedCoupon = null;
                await Promise.all([loadCart(), refreshSession(), loadNotifications()]);
                body.innerHTML = `
                    <div style="text-align:center; padding:1.5rem;">
                        <div style="font-size:2rem; color:#4caf50;">✓</div>
                        <h3 style="font-family:'Cinzel',serif; color:var(--mp-gold);">Order Confirmed!</h3>
                        <p style="color:var(--mp-body);">Order ID: <strong>${esc(verifyRes.order_number)}</strong></p>
                        <p style="color:var(--mp-muted); font-size:0.86rem;">${verifyRes.unlocked_count} item(s) have been unlocked in your Personal Library.</p>
                        <button type="button" class="mp-btn mp-btn-gold" onclick="document.getElementById('mp-cart-modal').classList.remove('open'); window.mpGoLibrary();">Open My Library</button>
                    </div>
                `;
                toast('Purchase complete! Items added to Library.');
            } catch (err) {
                toast(err.message);
            }
        });
    }

    window.mpGoLibrary = function () {
        switchView('library');
    };

    async function loadWishlists() {
        if (!state.user) return;
        try {
            const data = await api('/api/wishlists');
            state.wishlists = data.wishlists || [];
        } catch (e) {}
    }

    window.mpAddWishlist = async function (productId) {
        if (!state.user) {
            openAuthModal();
            toast('Please sign in to save items to your wishlist.');
            return;
        }
        try {
            await api('/api/wishlists/items', { method: 'POST', body: JSON.stringify({ product_id: productId }) });
            await loadWishlists();
            toast('Saved to Wishlist!');
        } catch (err) {
            toast(err.message);
        }
    };

    async function loadWishlistView() {
        const el = document.getElementById('mp-wishlist-content');
        if (!el) return;
        if (!state.user) {
            el.innerHTML = `<div class="mp-panel" style="text-align:center;">Please <button class="mp-btn mp-btn-gold" onclick="document.getElementById('mp-account-btn').click()">Sign In</button> to manage your wishlists.</div>`;
            return;
        }
        await loadWishlists();
        el.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1rem; flex-wrap:wrap; gap:0.75rem;">
                <h3 style="font-family:'Cinzel',serif; margin:0;">Your Wishlists (${state.wishlists.length})</h3>
                <div style="display:flex; gap:0.5rem;">
                    <input type="text" id="mp-new-wl-name" class="mp-input" placeholder="New wishlist name">
                    <button type="button" id="mp-create-wl-btn" class="mp-btn mp-btn-gold">Create List</button>
                </div>
            </div>
            ${state.wishlists.map(wl => `
                <div class="mp-panel">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.8rem; flex-wrap:wrap; gap:0.5rem;">
                        <strong>${esc(wl.name)} (${wl.items.length})</strong>
                        <span style="font-size:0.78rem; color:var(--mp-muted);">Share Slug: <code>${esc(wl.share_slug)}</code></span>
                    </div>
                    <div class="mp-grid" style="margin-bottom:0;">
                        ${wl.items.map(item => `
                            <div class="mp-card">
                                <div class="mp-card-thumb" style="height:130px; background-image:url('${esc(item.cover_image)}')" onclick="window.mpOpenProduct('${esc(item.product_id)}')"></div>
                                <div class="mp-card-body">
                                    <h4 class="mp-card-title" onclick="window.mpOpenProduct('${esc(item.product_id)}')">${esc(item.title)}</h4>
                                    <div class="mp-card-footer">
                                        ${state.showPrices ? `<span class="mp-price-final">${formatPrice(item.final_price_inr)}</span>` : `<span style="font-size:0.78rem; color:var(--mp-muted);">${esc(item.category)}</span>`}
                                        <div style="display:flex; gap:0.35rem;">
                                            <button class="mp-btn mp-btn-gold" onclick="window.mpAddToCart('${esc(item.product_id)}')">${state.showPrices ? 'Add to Cart' : 'Get'}</button>
                                            <button class="mp-btn mp-btn-danger" onclick="window.mpRemoveWishlist('${esc(item.product_id)}')">×</button>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        `).join('') || '<p style="color:var(--mp-muted); font-size:0.85rem;">No items in this wishlist yet.</p>'}
                    </div>
                </div>
            `).join('')}
        `;
        document.getElementById('mp-create-wl-btn')?.addEventListener('click', async () => {
            const name = document.getElementById('mp-new-wl-name').value.trim();
            if (!name) return;
            await api('/api/wishlists', { method: 'POST', body: JSON.stringify({ name }) });
            loadWishlistView();
        });
    }

    window.mpRemoveWishlist = async function (productId) {
        await api(`/api/wishlists/items/${encodeURIComponent(productId)}`, { method: 'DELETE' });
        loadWishlistView();
    };

    // ========================
    // PERSONAL LIBRARY & SECURE DOWNLOADS
    // ========================
    async function loadLibrary() {
        const el = document.getElementById('mp-library-content');
        if (!el) return;
        if (!state.user) {
            el.innerHTML = `<div class="mp-panel" style="text-align:center;">Please <button class="mp-btn mp-btn-gold" onclick="document.getElementById('mp-account-btn').click()">Sign In</button> to access your Personal Library.</div>`;
            return;
        }
        try {
            const data = await api('/api/library');
            const items = data.items || [];
            if (items.length === 0) {
                el.innerHTML = `<div class="mp-panel" style="text-align:center; color:var(--mp-muted);">Your library is empty. Claim a free title or purchase from the Storefront!</div>`;
                return;
            }
            el.innerHTML = `
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:1rem; flex-wrap:wrap; gap:0.5rem;">
                    <span style="color:var(--mp-muted); font-size:0.86rem;">Owned Licenses: <strong style="color:var(--mp-gold);">${items.length}</strong></span>
                    <div style="display:flex; gap:0.4rem;">
                        <button class="mp-btn ${state.libraryViewMode === 'grid' ? 'mp-btn-gold' : 'mp-btn-ghost'}" onclick="window.mpSetLibMode('grid')">Grid</button>
                        <button class="mp-btn ${state.libraryViewMode === 'list' ? 'mp-btn-gold' : 'mp-btn-ghost'}" onclick="window.mpSetLibMode('list')">List</button>
                    </div>
                </div>
                <div class="${state.libraryViewMode === 'grid' ? 'mp-grid' : 'mp-list'}">
                    ${items.map(i => `
                        <div class="${state.libraryViewMode === 'grid' ? 'mp-card' : 'mp-list-row'}">
                            ${state.libraryViewMode === 'grid' ? `<div class="mp-card-thumb" style="height:140px; background-image:url('${esc(i.cover_image)}')"></div>` : ''}
                            <div class="${state.libraryViewMode === 'grid' ? 'mp-card-body' : ''}" style="flex:1;">
                                <h4 class="mp-card-title" onclick="window.mpOpenProduct('${esc(i.product_id)}')">${i.is_favorite ? '★ ' : ''}${esc(i.title)}</h4>
                                <div style="font-size:0.76rem; color:var(--mp-muted);">v${esc(i.version)} • Collection: ${esc(i.collection_name)} • License: <code>${esc(i.license_key)}</code></div>
                            </div>
                            <div style="display:flex; gap:0.45rem; padding:${state.libraryViewMode === 'grid' ? '0 1.2rem 1rem' : '0'}; flex-wrap:wrap;">
                                <button class="mp-btn mp-btn-gold" onclick="window.mpDownloadProduct('${esc(i.product_id)}')">⬇ Download</button>
                                <button class="mp-btn mp-btn-ghost" onclick="window.mpToggleLibFav('${esc(i.product_id)}', ${i.is_favorite ? 'false' : 'true'})">${i.is_favorite ? 'Unfavorite' : '★ Fav'}</button>
                            </div>
                        </div>
                    `).join('')}
                </div>
                ${data.downloads.length ? `
                    <div class="mp-panel" style="margin-top:1.5rem;">
                        <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.5rem;">Recent Download History</h4>
                        <table class="mp-table">
                            <thead><tr><th>Product</th><th>Version</th><th>Downloaded At</th></tr></thead>
                            <tbody>${data.downloads.map(d => `<tr><td>${esc(d.title)}</td><td>v${esc(d.version)}</td><td>${esc(d.downloaded_at)}</td></tr>`).join('')}</tbody>
                        </table>
                    </div>
                ` : ''}
            `;
        } catch (err) {
            el.innerHTML = `<div class="mp-panel" style="color:#ff8a7d;">${esc(err.message)}</div>`;
        }
    }

    window.mpSetLibMode = function (mode) {
        state.libraryViewMode = mode;
        loadLibrary();
    };

    window.mpToggleLibFav = async function (productId, fav) {
        await api(`/api/library/${encodeURIComponent(productId)}`, { method: 'PATCH', body: JSON.stringify({ is_favorite: fav }) });
        loadLibrary();
    };

    window.mpDownloadProduct = function (productId) {
        toast('Verifying license & starting authorized download...');
        window.open(`/api/downloads/${encodeURIComponent(productId)}`, '_blank');
    };

    // ========================
    // COMMUNITY & ACHIEVEMENTS
    // ========================
    async function loadCommunity() {
        const el = document.getElementById('mp-community-content');
        if (!el) return;
        const [comm, ach] = await Promise.all([api('/api/community'), api('/api/achievements')]);
        el.innerHTML = `
            <div style="display:grid; grid-template-columns: 1.6fr 1fr; gap:1.5rem; align-items:start;">
                <div>
                    <div class="mp-panel">
                        <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.7rem;">Start a Community Discussion</h4>
                        <form id="mp-post-form" style="display:flex; flex-direction:column; gap:0.55rem;">
                            <input type="text" id="mp-post-title" class="mp-input" placeholder="Discussion topic title" required>
                            <textarea id="mp-post-body" class="mp-textarea" rows="2" placeholder="Share feedback, guides, or ideas with fellow players..." required></textarea>
                            <button type="submit" class="mp-btn mp-btn-gold" style="align-self:flex-start;">Publish Post</button>
                        </form>
                    </div>
                    ${comm.posts.map(post => `
                        <div class="mp-panel">
                            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.4rem;">
                                <strong style="font-size:1rem;">${esc(post.title)}</strong>
                                <span style="font-size:0.75rem; color:var(--mp-muted);">by ${esc(post.display_name)} (Lv.${post.level})</span>
                            </div>
                            <p style="font-size:0.88rem; color:var(--mp-body); margin-bottom:0.7rem;">${esc(post.body)}</p>
                            <div style="display:flex; gap:0.5rem; margin-bottom:0.6rem;">
                                <button class="mp-btn mp-btn-ghost" onclick="window.mpLikePost(${post.id})">♥ Like (${post.likes_count})</button>
                            </div>
                            <div style="border-top:1px solid var(--mp-border-subtle); padding-top:0.5rem; display:flex; flex-direction:column; gap:0.35rem;">
                                ${post.comments.map(c => `<div style="font-size:0.8rem; color:var(--mp-body);"><strong style="color:var(--mp-gold);">${esc(c.display_name)}:</strong> ${esc(c.body)}</div>`).join('')}
                                <div style="display:flex; gap:0.4rem; margin-top:0.3rem;">
                                    <input type="text" id="mp-c-in-${post.id}" class="mp-input" placeholder="Write a reply..." style="flex:1;">
                                    <button class="mp-btn mp-btn-outline" onclick="window.mpCommentPost(${post.id})">Reply</button>
                                </div>
                            </div>
                        </div>
                    `).join('')}
                </div>
                <div>
                    <div class="mp-panel">
                        <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.6rem;">Community Groups</h4>
                        ${comm.groups.map(g => `
                            <div style="padding:0.6rem 0; border-bottom:1px solid var(--mp-border-subtle); display:flex; justify-content:space-between; align-items:center; gap:0.5rem;">
                                <div>
                                    <strong style="font-size:0.88rem;">${esc(g.name)}</strong>
                                    <div style="font-size:0.75rem; color:var(--mp-muted);">${g.member_count} members</div>
                                </div>
                                <button class="mp-btn mp-btn-outline" onclick="window.mpJoinGroup(${g.id})">Join</button>
                            </div>
                        `).join('')}
                    </div>
                    <div class="mp-panel">
                        <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.6rem;">XP Leaderboard</h4>
                        ${ach.leaderboard.map((u, idx) => `
                            <div style="display:flex; justify-content:space-between; font-size:0.84rem; padding:0.35rem 0; border-bottom:1px solid rgba(255,255,255,0.04);">
                                <span>#${idx + 1} ${esc(u.display_name)}</span>
                                <span style="color:var(--mp-gold);">Lv.${u.level} • ${u.xp} XP</span>
                            </div>
                        `).join('')}
                    </div>
                </div>
            </div>
        `;

        document.getElementById('mp-post-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
                await api('/api/community/posts', {
                    method: 'POST',
                    body: JSON.stringify({
                        title: document.getElementById('mp-post-title').value,
                        body: document.getElementById('mp-post-body').value
                    })
                });
                toast('Discussion posted!');
                loadCommunity();
            } catch (err) {
                toast(err.message);
            }
        });
    }

    window.mpLikePost = async (id) => { await api(`/api/community/posts/${id}/like`, { method: 'POST' }); loadCommunity(); };
    window.mpJoinGroup = async (id) => { await api(`/api/community/groups/${id}/join`, { method: 'POST' }); toast('Joined group!'); loadCommunity(); };
    window.mpCommentPost = async (id) => {
        const val = document.getElementById(`mp-c-in-${id}`).value.trim();
        if (!val) return;
        await api(`/api/community/posts/${id}/comments`, { method: 'POST', body: JSON.stringify({ body: val }) });
        loadCommunity();
    };

    // ========================
    // PERSONAL DASHBOARD & PROFILE
    // ========================
    async function loadDashboard() {
        const el = document.getElementById('mp-dashboard-content');
        if (!el) return;
        if (!state.user) {
            el.innerHTML = `<div class="mp-panel" style="text-align:center;">Please <button class="mp-btn mp-btn-gold" onclick="document.getElementById('mp-account-btn').click()">Sign In</button> to view your dashboard.</div>`;
            return;
        }
        const [dash, ach] = await Promise.all([api('/api/dashboard'), api('/api/achievements')]);
        const u = state.user;
        el.innerHTML = `
            <div class="mp-stats-grid">
                <div class="mp-stat-card"><div class="mp-stat-label">Player Level</div><div class="mp-stat-value">Lv.${u.level} (${u.xp} XP)</div></div>
                <div class="mp-stat-card"><div class="mp-stat-label">Owned Products</div><div class="mp-stat-value">${dash.libraryCount}</div></div>
                <div class="mp-stat-card"><div class="mp-stat-label">Wishlist Items</div><div class="mp-stat-value">${dash.wishlistCount}</div></div>
                <div class="mp-stat-card"><div class="mp-stat-label">Account Role</div><div class="mp-stat-value" style="font-size:1.1rem; text-transform:uppercase;">${esc(u.role)}</div></div>
            </div>
            <div style="display:grid; grid-template-columns:1fr 1fr; gap:1.5rem;">
                <div class="mp-panel">
                    <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.75rem;">Profile &amp; Security Settings</h4>
                    <form id="mp-profile-form" style="display:flex; flex-direction:column; gap:0.6rem;">
                        <input type="text" id="mp-prof-name" class="mp-input" value="${esc(u.display_name)}" placeholder="Display Name">
                        <input type="text" id="mp-prof-loc" class="mp-input" value="${esc(u.location)}" placeholder="Location">
                        <textarea id="mp-prof-bio" class="mp-textarea" rows="2" placeholder="Bio">${esc(u.bio)}</textarea>
                        <div style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                            <button type="submit" class="mp-btn mp-btn-gold">Save Profile</button>
                            <button type="button" id="mp-2fa-btn" class="mp-btn mp-btn-outline">${u.two_factor_enabled ? 'Disable 2FA' : 'Enable 2FA'}</button>
                            ${!u.email_verified ? `<button type="button" id="mp-verify-email-btn" class="mp-btn mp-btn-ghost">Verify Email</button>` : '<span class="mp-pill mp-pill-emerald">Email Verified</span>'}
                            <button type="button" id="mp-logout-btn" class="mp-btn mp-btn-danger">Sign Out</button>
                        </div>
                    </form>
                </div>
                <div class="mp-panel">
                    <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.75rem;">Achievements &amp; Badges</h4>
                    ${ach.achievements.map(a => {
                        const unlocked = dash.achievements.some(ua => ua.id === a.id);
                        return `<div style="padding:0.45rem 0; border-bottom:1px solid var(--mp-border-subtle); opacity:${unlocked ? 1 : 0.45};">
                            <strong>${unlocked ? '🏆' : '🔒'} ${esc(a.title)}</strong> (+${a.xp_reward} XP)
                            <div style="font-size:0.78rem; color:var(--mp-muted);">${esc(a.description)}</div>
                        </div>`;
                    }).join('')}
                </div>
            </div>
            <div class="mp-panel">
                <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.75rem;">Order History</h4>
                <table class="mp-table">
                    <thead><tr><th>Order ID</th><th>Total</th><th>Provider</th><th>Status</th><th>Date</th></tr></thead>
                    <tbody>${dash.orders.map(o => `<tr><td><code>${esc(o.order_number)}</code></td><td>${formatPrice(o.total_inr)}</td><td>${esc(o.payment_provider)}</td><td>${esc(o.payment_status)}</td><td>${esc(o.created_at)}</td></tr>`).join('') || '<tr><td colspan="5" style="color:var(--mp-muted);">No orders yet.</td></tr>'}</tbody>
                </table>
            </div>
        `;

        document.getElementById('mp-profile-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            await api('/api/profile', {
                method: 'PUT',
                body: JSON.stringify({
                    display_name: document.getElementById('mp-prof-name').value,
                    location: document.getElementById('mp-prof-loc').value,
                    bio: document.getElementById('mp-prof-bio').value
                })
            });
            await refreshSession();
            toast('Profile updated!');
        });
        document.getElementById('mp-2fa-btn')?.addEventListener('click', async () => { await api('/api/auth/2fa/toggle', { method: 'POST' }); await refreshSession(); loadDashboard(); });
        document.getElementById('mp-verify-email-btn')?.addEventListener('click', async () => { await api('/api/auth/verify-email', { method: 'POST' }); await refreshSession(); loadDashboard(); });
        document.getElementById('mp-logout-btn')?.addEventListener('click', async () => {
            await api('/api/auth/logout', { method: 'POST' });
            state.user = null;
            updateAuthUI();
            switchView('storefront');
            toast('Signed out.');
        });
    }

    // ========================
    // SELLER & DEVELOPER PORTAL
    // ========================
    async function loadSellerPortal() {
        const el = document.getElementById('mp-seller-content');
        if (!el) return;
        if (!state.user) {
            el.innerHTML = `<div class="mp-panel" style="text-align:center;">Please sign in to access the Seller &amp; Developer Portal.</div>`;
            return;
        }
        if (!['seller', 'administrator'].includes(state.user.role)) {
            el.innerHTML = `
                <div class="mp-panel" style="max-width:560px; margin:0 auto;">
                    <h3 style="font-family:'Cinzel',serif; color:var(--mp-gold);">Become an Elyndor Seller / Developer</h3>
                    <p style="color:var(--mp-body); font-size:0.88rem;">Publish games, software, or creative assets. New listings go through studio approval.</p>
                    <form id="mp-seller-reg-form" style="display:flex; flex-direction:column; gap:0.65rem; margin-top:1rem;">
                        <input type="text" id="mp-sel-studio" class="mp-input" placeholder="Studio or Developer Name" required>
                        <textarea id="mp-sel-bio" class="mp-textarea" rows="2" placeholder="Describe what you build..."></textarea>
                        <button type="submit" class="mp-btn mp-btn-gold">Register Seller Account</button>
                    </form>
                </div>
            `;
            document.getElementById('mp-seller-reg-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                await api('/api/seller/register', { method: 'POST', body: JSON.stringify({ studio_name: document.getElementById('mp-sel-studio').value, bio: document.getElementById('mp-sel-bio').value }) });
                await refreshSession();
                toast('Seller account activated!');
                loadSellerPortal();
            });
            return;
        }

        const data = await api('/api/seller/dashboard');
        el.innerHTML = `
            <div class="mp-stats-grid">
                <div class="mp-stat-card"><div class="mp-stat-label">Listings</div><div class="mp-stat-value">${data.listings.length}</div></div>
                <div class="mp-stat-card"><div class="mp-stat-label">Total Views</div><div class="mp-stat-value">${data.stats.totalViews}</div></div>
                <div class="mp-stat-card"><div class="mp-stat-label">Total Sales</div><div class="mp-stat-value">${data.stats.totalSales}</div></div>
                <div class="mp-stat-card"><div class="mp-stat-label">Net Revenue</div><div class="mp-stat-value">${formatPrice(data.stats.netRevenue)}</div></div>
            </div>
            <div class="mp-panel">
                <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.75rem;">Submit New Marketplace Listing</h4>
                <form id="mp-seller-submit-form" style="display:grid; grid-template-columns:1fr 1fr; gap:0.65rem;">
                    <input type="text" id="mp-sp-title-in" class="mp-input" placeholder="Product Title" required>
                    <input type="text" id="mp-sp-cat-in" class="mp-input" placeholder="Category (e.g. Upcoming Games, Creative Assets)" value="Upcoming Games">
                    <select id="mp-sp-type-in" class="mp-select">
                        <option value="game">Game</option>
                        <option value="software">Software / App</option>
                        <option value="asset">Creative Asset</option>
                        <option value="digital">Digital Product</option>
                    </select>
                    <select id="mp-sp-status-in" class="mp-select">
                        <option value="upcoming">Upcoming</option>
                        <option value="pre_register">Pre-Register</option>
                        <option value="available">Available Now</option>
                        <option value="in_development">In Development</option>
                    </select>
                    <input type="number" id="mp-sp-price-in" class="mp-input" placeholder="Price (INR, 0 for Free)" value="0">
                    <input type="number" id="mp-sp-disc-in" class="mp-input" placeholder="Discount %" value="0">
                    <input type="text" id="mp-sp-img-in" class="mp-input" placeholder="Cover Image URL" value="assets/logo.png" style="grid-column:1/-1;">
                    <textarea id="mp-sp-desc-in" class="mp-textarea" rows="2" placeholder="Full product description" style="grid-column:1/-1;" required></textarea>
                    <button type="submit" class="mp-btn mp-btn-gold" style="grid-column:1/-1; justify-self:start;">Submit Listing for Approval</button>
                </form>
            </div>
            <div class="mp-panel">
                <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.75rem;">Your Listings</h4>
                <table class="mp-table">
                    <thead><tr><th>Title</th><th>Price</th><th>Approval</th><th>Views</th><th>Sales</th></tr></thead>
                    <tbody>${data.listings.map(l => `<tr><td>${esc(l.title)}</td><td>${formatPrice(l.final_price_inr)}</td><td><span class="mp-pill ${l.approval_status === 'approved' ? 'mp-pill-emerald' : 'mp-pill-gold'}">${esc(l.approval_status)}</span></td><td>${l.views_count}</td><td>${l.purchases_count}</td></tr>`).join('')}</tbody>
                </table>
            </div>
        `;

        document.getElementById('mp-seller-submit-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const res = await api('/api/seller/products', {
                method: 'POST',
                body: JSON.stringify({
                    title: document.getElementById('mp-sp-title-in').value,
                    category: document.getElementById('mp-sp-cat-in').value,
                    product_type: document.getElementById('mp-sp-type-in').value,
                    availability_status: document.getElementById('mp-sp-status-in').value,
                    price_inr: document.getElementById('mp-sp-price-in').value,
                    discount_pct: document.getElementById('mp-sp-disc-in').value,
                    cover_image: document.getElementById('mp-sp-img-in').value,
                    description: document.getElementById('mp-sp-desc-in').value
                })
            });
            toast(`Submitted! Status: ${res.approval_status}`);
            loadSellerPortal();
            loadProducts();
        });
    }

    // ========================
    // ADMINISTRATION DASHBOARD
    // ========================
    async function loadAdminPanel() {
        const el = document.getElementById('mp-admin-content');
        if (!el) return;
        try {
            const [data, cfgRes] = await Promise.all([api('/api/admin/overview'), api('/api/marketplace-config').catch(() => ({ config: null }))]);
            const settingsMap = {};
            (data.settings || []).forEach(s => { settingsMap[s.key] = s.value; });
            const showPricesChecked = settingsMap.show_prices === 'true' ? 'checked' : '';
            const cfg = cfgRes.config || state.marketplaceConfig || {};

            el.innerHTML = `
                <div class="mp-stats-grid">
                    <div class="mp-stat-card"><div class="mp-stat-label">Total Users</div><div class="mp-stat-value">${data.metrics.totalUsers}</div></div>
                    <div class="mp-stat-card"><div class="mp-stat-label">Total Products</div><div class="mp-stat-value">${data.metrics.totalProducts}</div></div>
                    <div class="mp-stat-card"><div class="mp-stat-label">Paid Orders</div><div class="mp-stat-value">${data.metrics.totalSales}</div></div>
                    <div class="mp-stat-card"><div class="mp-stat-label">Gross Revenue</div><div class="mp-stat-value">${formatPrice(data.metrics.grossRevenue)}</div></div>
                    <div class="mp-stat-card"><div class="mp-stat-label">Platform Commission</div><div class="mp-stat-value">${formatPrice(data.metrics.totalCommission)}</div></div>
                </div>

                <!-- Platform & Price Visibility Settings -->
                <div class="mp-panel">
                    <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.75rem;">Marketplace Price &amp; Platform Settings</h4>
                    <form id="mp-admin-settings-form" style="display:flex; gap:1rem; align-items:flex-end; flex-wrap:wrap;">
                        <label style="display:inline-flex; align-items:center; gap:0.5rem; font-size:0.88rem; cursor:pointer; padding:0.45rem 0;">
                            <input type="checkbox" id="mp-set-show-prices" ${showPricesChecked}>
                            <span>Show Prices &amp; Discounts on Public Storefront</span>
                        </label>
                        <div>
                            <label style="display:block; font-size:0.74rem; color:var(--mp-muted); margin-bottom:0.25rem;">Commission %</label>
                            <input type="number" id="mp-set-comm" class="mp-input" value="${esc(settingsMap.default_commission_pct || '15')}" style="width:100px;">
                        </div>
                        <div>
                            <label style="display:block; font-size:0.74rem; color:var(--mp-muted); margin-bottom:0.25rem;">Tax (GST) %</label>
                            <input type="number" id="mp-set-tax" class="mp-input" value="${esc(settingsMap.tax_rate_pct || '18')}" style="width:100px;">
                        </div>
                        <button type="submit" class="mp-btn mp-btn-gold">Save Settings</button>
                    </form>
                </div>

                <!-- Full Marketplace Products & Price Editor -->
                <div class="mp-panel">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:0.8rem; flex-wrap:wrap; gap:0.5rem;">
                        <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin:0;">All Marketplace Products &amp; Prices (${data.allProducts.length})</h4>
                        <button type="button" class="mp-btn mp-btn-gold" onclick="window.mpAdminOpenProductEditor(null)">+ Add New Product</button>
                    </div>
                    <div id="mp-admin-prod-editor-box" style="display:none; padding:1rem; background:#090808; border:1px solid var(--mp-border); border-radius:6px; margin-bottom:1rem;"></div>
                    <div style="overflow-x:auto;">
                        <table class="mp-table">
                            <thead><tr><th>Title</th><th>Category</th><th>Status</th><th>Price (INR)</th><th>Discount %</th><th>Final</th><th>Actions</th></tr></thead>
                            <tbody>${data.allProducts.map(p => `
                                <tr>
                                    <td><strong>${esc(p.title)}</strong></td>
                                    <td>${esc(p.category)}</td>
                                    <td><span class="mp-pill mp-pill-dark">${esc(p.availability_status)}</span></td>
                                    <td>₹${p.price_inr}</td>
                                    <td>${p.discount_pct}%</td>
                                    <td style="color:var(--mp-gold);"><strong>${formatPrice(p.final_price_inr)}</strong></td>
                                    <td style="display:flex; gap:0.35rem;">
                                        <button type="button" class="mp-btn mp-btn-outline" style="padding:0.25rem 0.6rem; font-size:0.75rem;" onclick="window.mpAdminOpenProductEditor('${esc(p.id)}')">Edit / Price</button>
                                        <button type="button" class="mp-btn mp-btn-danger" style="padding:0.25rem 0.6rem; font-size:0.75rem;" onclick="window.mpAdminDeleteProduct('${esc(p.id)}')">Delete</button>
                                    </td>
                                </tr>
                            `).join('')}</tbody>
                        </table>
                    </div>
                </div>

                <!-- Marketplace Hero & STREETPLAY Copy Editor -->
                <div class="mp-panel">
                    <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.75rem;">Edit Marketplace Header &amp; STREETPLAY Section</h4>
                    <form id="mp-admin-copy-form" style="display:grid; grid-template-columns:1fr 1fr; gap:0.7rem;">
                        <div>
                            <label style="display:block; font-size:0.75rem; color:var(--mp-muted); margin-bottom:0.2rem;">Header Badge</label>
                            <input type="text" id="mp-cfg-badge" class="mp-input" style="width:100%;" value="${esc(cfg.badge || 'UPCOMING RELEASES & STREETPLAY')}">
                        </div>
                        <div>
                            <label style="display:block; font-size:0.75rem; color:var(--mp-muted); margin-bottom:0.2rem;">Marketplace Title</label>
                            <input type="text" id="mp-cfg-title" class="mp-input" style="width:100%;" value="${esc(cfg.title || 'Elyndor Marketplace')}">
                        </div>
                        <div style="grid-column:1/-1;">
                            <label style="display:block; font-size:0.75rem; color:var(--mp-muted); margin-bottom:0.2rem;">Marketplace Subtitle</label>
                            <input type="text" id="mp-cfg-subtitle" class="mp-input" style="width:100%;" value="${esc(cfg.subtitle || 'Discover our upcoming games in active development, pre-register for early access, and experience STREETPLAY.')}">
                        </div>
                        <div>
                            <label style="display:block; font-size:0.75rem; color:var(--mp-muted); margin-bottom:0.2rem;">STREETPLAY Eyebrow</label>
                            <input type="text" id="mp-cfg-sp-eye" class="mp-input" style="width:100%;" value="${esc(cfg.streetplayEyebrow || 'Introducing STREETPLAY')}">
                        </div>
                        <div>
                            <label style="display:block; font-size:0.75rem; color:var(--mp-muted); margin-bottom:0.2rem;">STREETPLAY Title</label>
                            <input type="text" id="mp-cfg-sp-title" class="mp-input" style="width:100%;" value="${esc(cfg.streetplayTitle || 'STREETPLAY')}">
                        </div>
                        <div style="grid-column:1/-1;">
                            <label style="display:block; font-size:0.75rem; color:var(--mp-muted); margin-bottom:0.2rem;">STREETPLAY Description</label>
                            <textarea id="mp-cfg-sp-desc" class="mp-textarea" rows="2" style="width:100%;">${esc(cfg.streetplayDesc || 'Turn your city into a real-world playground. Explore neighborhoods, capture GPS territories on foot, outpace rival runner squads, and forge health into unforgettable civic adventure.')}</textarea>
                        </div>
                        <div>
                            <label style="display:block; font-size:0.75rem; color:var(--mp-muted); margin-bottom:0.2rem;">STREETPLAY CTA Text</label>
                            <input type="text" id="mp-cfg-sp-cta" class="mp-input" style="width:100%;" value="${esc(cfg.streetplayCta || '⚡ Pre-Register for Beta')}">
                        </div>
                        <div>
                            <label style="display:block; font-size:0.75rem; color:var(--mp-muted); margin-bottom:0.2rem;">Waitlist Heading</label>
                            <input type="text" id="mp-cfg-sp-wtitle" class="mp-input" style="width:100%;" value="${esc(cfg.streetplayWaitlistTitle || 'Join The StreetPlay Alpha & Beta Squad')}">
                        </div>
                        <div style="grid-column:1/-1;">
                            <button type="submit" class="mp-btn mp-btn-gold">Save Marketplace &amp; STREETPLAY Copy</button>
                        </div>
                    </form>
                </div>

                <div class="mp-panel">
                    <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.6rem;">Pending Listing Approvals (${data.pendingProducts.length})</h4>
                    ${data.pendingProducts.map(p => `
                        <div class="mp-list-row" style="margin-bottom:0.5rem;">
                            <div><strong>${esc(p.title)}</strong> — <span style="color:var(--mp-muted);">${esc(p.developer)} (${formatPrice(p.final_price_inr)})</span></div>
                            <div style="display:flex; gap:0.4rem;">
                                <button class="mp-btn mp-btn-gold" onclick="window.mpAdminApprove('${esc(p.id)}', 'approved')">Approve</button>
                                <button class="mp-btn mp-btn-danger" onclick="window.mpAdminApprove('${esc(p.id)}', 'rejected')">Reject</button>
                            </div>
                        </div>
                    `).join('') || '<p style="color:var(--mp-muted); font-size:0.85rem;">No pending listings.</p>'}
                </div>

                <div style="display:grid; grid-template-columns:1fr 1fr; gap:1.2rem;">
                    <div class="mp-panel">
                        <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.6rem;">Users &amp; Role Management</h4>
                        <table class="mp-table">
                            <thead><tr><th>User</th><th>Role</th><th>Status</th><th>Action</th></tr></thead>
                            <tbody>${data.users.map(u => `
                                <tr>
                                    <td>${esc(u.username)}</td>
                                    <td>${esc(u.role)}</td>
                                    <td>${esc(u.status)}</td>
                                    <td><button class="mp-btn mp-btn-ghost" style="padding:0.2rem 0.5rem;" onclick="window.mpAdminToggleSuspend(${u.id}, '${u.status === 'active' ? 'suspended' : 'active'}')">${u.status === 'active' ? 'Suspend' : 'Activate'}</button></td>
                                </tr>
                            `).join('')}</tbody>
                        </table>
                    </div>

                    <div class="mp-panel">
                        <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.6rem;">Create Coupon</h4>
                        <form id="mp-admin-coupon-form" style="display:flex; gap:0.5rem; flex-wrap:wrap;">
                            <input type="text" id="mp-ac-code" class="mp-input" placeholder="CODE (e.g. LAUNCH20)" required>
                            <input type="number" id="mp-ac-pct" class="mp-input" placeholder="% Off" value="15" style="width:90px;" required>
                            <button type="submit" class="mp-btn mp-btn-gold">Create</button>
                        </form>
                        <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin:1rem 0 0.5rem;">Category Engagement</h4>
                        ${data.categoryStats.map(c => `
                            <div style="font-size:0.8rem; margin-bottom:0.35rem;">
                                <div style="display:flex; justify-content:space-between;"><span>${esc(c.category)} (${c.count})</span><span>${c.views} views</span></div>
                                <div style="height:6px; background:#1c1a17; border-radius:3px;"><div style="width:${Math.min(100, (c.views || 1) * 4)}%; height:100%; background:var(--mp-gold);"></div></div>
                            </div>
                        `).join('')}
                    </div>
                </div>

                <div class="mp-panel">
                    <h4 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin-bottom:0.6rem;">Recent Audit Logs</h4>
                    <table class="mp-table">
                        <thead><tr><th>Actor</th><th>Action</th><th>Target</th><th>Time</th></tr></thead>
                        <tbody>${data.auditLogs.slice(0, 8).map(l => `<tr><td>${esc(l.username || 'system')}</td><td>${esc(l.action)}</td><td>${esc(l.target_type)}:${esc(l.target_id)}</td><td>${esc(l.created_at)}</td></tr>`).join('')}</tbody>
                    </table>
                </div>
            `;

            window._mpAdminProductsCache = data.allProducts;

            document.getElementById('mp-admin-settings-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                await api('/api/admin/settings', {
                    method: 'PATCH',
                    body: JSON.stringify({
                        show_prices: document.getElementById('mp-set-show-prices').checked,
                        default_commission_pct: document.getElementById('mp-set-comm').value,
                        tax_rate_pct: document.getElementById('mp-set-tax').value
                    })
                });
                toast('Platform & price settings saved!');
                loadProducts();
                loadAdminPanel();
            });

            document.getElementById('mp-admin-copy-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                await api('/api/admin/marketplace-config', {
                    method: 'PUT',
                    body: JSON.stringify({
                        badge: document.getElementById('mp-cfg-badge').value.trim(),
                        title: document.getElementById('mp-cfg-title').value.trim(),
                        subtitle: document.getElementById('mp-cfg-subtitle').value.trim(),
                        streetplayEyebrow: document.getElementById('mp-cfg-sp-eye').value.trim(),
                        streetplayTitle: document.getElementById('mp-cfg-sp-title').value.trim(),
                        streetplayDesc: document.getElementById('mp-cfg-sp-desc').value.trim(),
                        streetplayCta: document.getElementById('mp-cfg-sp-cta').value.trim(),
                        streetplayWaitlistTitle: document.getElementById('mp-cfg-sp-wtitle').value.trim()
                    })
                });
                toast('Marketplace & STREETPLAY copy updated!');
                loadMarketplaceConfig();
            });

            document.getElementById('mp-admin-coupon-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                await api('/api/admin/coupons', { method: 'POST', body: JSON.stringify({ code: document.getElementById('mp-ac-code').value, discount_pct: document.getElementById('mp-ac-pct').value }) });
                toast('Coupon created!');
                loadAdminPanel();
            });
        } catch (err) {
            el.innerHTML = `<div class="mp-panel" style="color:#ff8a7d;">${esc(err.message)}</div>`;
        }
    }

    window.mpAdminOpenProductEditor = function (productId) {
        const box = document.getElementById('mp-admin-prod-editor-box');
        if (!box) return;
        const prod = productId ? (window._mpAdminProductsCache || []).find(p => p.id === productId) : null;
        box.style.display = 'block';
        box.innerHTML = `
            <h5 style="font-family:'Cinzel',serif; color:var(--mp-gold); margin:0 0 0.7rem;">${prod ? 'Edit Product & Price: ' + esc(prod.title) : 'Add New Marketplace Product'}</h5>
            <form id="mp-admin-edit-prod-form" style="display:grid; grid-template-columns:1fr 1fr; gap:0.6rem;">
                <input type="text" id="mp-ep-title" class="mp-input" placeholder="Product Title" value="${esc(prod?.title || '')}" required>
                <input type="text" id="mp-ep-cat" class="mp-input" placeholder="Category" value="${esc(prod?.category || 'Upcoming Games')}" required>
                <select id="mp-ep-type" class="mp-select">
                    <option value="game" ${prod?.product_type === 'game' ? 'selected' : ''}>Game</option>
                    <option value="software" ${prod?.product_type === 'software' ? 'selected' : ''}>Software / App</option>
                    <option value="asset" ${prod?.product_type === 'asset' ? 'selected' : ''}>Creative Asset</option>
                    <option value="digital" ${prod?.product_type === 'digital' ? 'selected' : ''}>Digital Product</option>
                </select>
                <select id="mp-ep-status" class="mp-select">
                    <option value="upcoming" ${prod?.availability_status === 'upcoming' ? 'selected' : ''}>Upcoming</option>
                    <option value="pre_register" ${prod?.availability_status === 'pre_register' ? 'selected' : ''}>Pre-Register</option>
                    <option value="in_development" ${prod?.availability_status === 'in_development' ? 'selected' : ''}>In Development</option>
                    <option value="available" ${prod?.availability_status === 'available' ? 'selected' : ''}>Available</option>
                </select>
                <div>
                    <label style="display:block; font-size:0.72rem; color:var(--mp-muted);">Price (INR)</label>
                    <input type="number" id="mp-ep-price" class="mp-input" style="width:100%;" value="${prod?.price_inr ?? 0}" min="0">
                </div>
                <div>
                    <label style="display:block; font-size:0.72rem; color:var(--mp-muted);">Discount %</label>
                    <input type="number" id="mp-ep-disc" class="mp-input" style="width:100%;" value="${prod?.discount_pct ?? 0}" min="0" max="95">
                </div>
                <input type="text" id="mp-ep-img" class="mp-input" placeholder="Cover Image URL" value="${esc(prod?.cover_image || 'assets/logo.png')}">
                <input type="text" id="mp-ep-dev" class="mp-input" placeholder="Developer" value="${esc(prod?.developer || 'Elyndor Interactive')}">
                <textarea id="mp-ep-desc" class="mp-textarea" rows="2" placeholder="Description" style="grid-column:1/-1;" required>${esc(prod?.description || '')}</textarea>
                <div style="grid-column:1/-1; display:flex; gap:1rem; align-items:center; flex-wrap:wrap;">
                    <label style="font-size:0.82rem;"><input type="checkbox" id="mp-ep-feat" ${prod?.is_featured ? 'checked' : ''}> Featured</label>
                    <label style="font-size:0.82rem;"><input type="checkbox" id="mp-ep-trend" ${prod?.is_trending ? 'checked' : ''}> Trending</label>
                    <button type="submit" class="mp-btn mp-btn-gold">Save Product</button>
                    <button type="button" class="mp-btn mp-btn-ghost" onclick="document.getElementById('mp-admin-prod-editor-box').style.display='none'">Cancel</button>
                </div>
            </form>
        `;
        document.getElementById('mp-admin-edit-prod-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const payload = {
                title: document.getElementById('mp-ep-title').value,
                category: document.getElementById('mp-ep-cat').value,
                product_type: document.getElementById('mp-ep-type').value,
                availability_status: document.getElementById('mp-ep-status').value,
                price_inr: Number(document.getElementById('mp-ep-price').value) || 0,
                discount_pct: Number(document.getElementById('mp-ep-disc').value) || 0,
                cover_image: document.getElementById('mp-ep-img').value,
                developer: document.getElementById('mp-ep-dev').value,
                description: document.getElementById('mp-ep-desc').value,
                is_featured: document.getElementById('mp-ep-feat').checked,
                is_trending: document.getElementById('mp-ep-trend').checked
            };
            if (prod) {
                await api(`/api/admin/products/${encodeURIComponent(prod.id)}`, { method: 'PUT', body: JSON.stringify(payload) });
                toast('Product updated!');
            } else {
                await api('/api/seller/products', { method: 'POST', body: JSON.stringify(payload) });
                toast('Product added!');
            }
            loadAdminPanel();
            loadProducts();
        });
    };

    window.mpAdminDeleteProduct = async (id) => {
        if (!confirm('Delete this product from the Marketplace?')) return;
        await api(`/api/admin/products/${encodeURIComponent(id)}`, { method: 'DELETE' });
        toast('Product deleted.');
        loadAdminPanel();
        loadProducts();
    };

    window.mpAdminApprove = async (id, status) => {
        await api(`/api/admin/products/${encodeURIComponent(id)}/approve`, { method: 'PATCH', body: JSON.stringify({ approval_status: status }) });
        toast(`Listing ${status}.`);
        loadAdminPanel();
        loadProducts();
    };
    window.mpAdminToggleSuspend = async (id, status) => {
        await api(`/api/admin/users/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) });
        toast(`User status set to ${status}.`);
        loadAdminPanel();
    };

    // ========================
    // NOTIFICATIONS & AUTH MODAL
    // ========================
    async function loadNotifications() {
        try {
            const data = await api('/api/notifications');
            state.notifications = data.notifications || [];
            state.unreadCount = data.unread || 0;
            const badge = document.getElementById('mp-notif-count');
            if (badge) badge.textContent = state.unreadCount;
            const list = document.getElementById('mp-notif-list');
            if (list) {
                list.innerHTML = state.notifications.length ? state.notifications.map(n => `
                    <div style="padding:0.65rem 0.85rem; border-bottom:1px solid rgba(255,255,255,0.05);">
                        <strong style="font-size:0.82rem; color:${n.is_read ? 'var(--mp-muted)' : 'var(--mp-gold)'};">${esc(n.title)}</strong>
                        <div style="font-size:0.78rem; color:var(--mp-body);">${esc(n.message)}</div>
                    </div>
                `).join('') : '<div style="padding:1rem; color:var(--mp-muted); font-size:0.82rem;">No notifications.</div>';
            }
        } catch (e) {}
    }

    function openAuthModal() {
        document.getElementById('mp-auth-modal')?.classList.add('open');
    }

    function bindEvents() {
        document.querySelectorAll('.mp-tab-btn').forEach(btn => {
            btn.addEventListener('click', () => switchView(btn.dataset.view));
        });

        // Search & Autocomplete
        const searchIn = document.getElementById('mp-search-input');
        const acBox = document.getElementById('mp-autocomplete');
        if (searchIn && acBox) {
            searchIn.addEventListener('input', () => {
                const q = searchIn.value.trim().toLowerCase();
                if (!q) { acBox.classList.remove('open'); loadProducts(); return; }
                const matches = state.products.filter(p => p.title.toLowerCase().includes(q) || p.category.toLowerCase().includes(q)).slice(0, 6);
                acBox.innerHTML = matches.map(m => `
                    <div class="mp-ac-item" onclick="window.mpOpenProduct('${esc(m.id)}'); document.getElementById('mp-autocomplete').classList.remove('open');">
                        <img src="${esc(m.cover_image)}" class="mp-ac-thumb">
                        <div>
                            <div style="font-size:0.84rem; font-weight:600;">${esc(m.title)}</div>
                            <div style="font-size:0.74rem; color:var(--mp-gold);">${state.showPrices ? formatPrice(m.final_price_inr) : esc(m.category)}</div>
                        </div>
                    </div>
                `).join('');
                acBox.classList.toggle('open', matches.length > 0);
                loadProducts();
            });
            document.addEventListener('click', (e) => {
                if (!e.target.closest('.mp-search-wrap')) acBox.classList.remove('open');
            });
        }

        ['mp-filter-category', 'mp-filter-type', 'mp-filter-status', 'mp-filter-sort', 'mp-filter-discount'].forEach(id => {
            document.getElementById(id)?.addEventListener('change', loadProducts);
        });

        document.getElementById('mp-account-btn')?.addEventListener('click', () => {
            if (state.user) switchView('dashboard');
            else openAuthModal();
        });

        document.getElementById('mp-cart-btn')?.addEventListener('click', async () => {
            if (!state.user) { openAuthModal(); return; }
            await loadCart();
            renderCartModal();
            document.getElementById('mp-cart-modal').classList.add('open');
        });

        document.getElementById('mp-notif-btn')?.addEventListener('click', async () => {
            const dd = document.getElementById('mp-notif-dropdown');
            dd.classList.toggle('open');
            if (dd.classList.contains('open') && state.unreadCount > 0) {
                await api('/api/notifications/read-all', { method: 'POST' });
                loadNotifications();
            }
        });

        // Auth Forms
        document.getElementById('mp-login-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
                await api('/api/auth/login', {
                    method: 'POST',
                    body: JSON.stringify({
                        identifier: document.getElementById('mp-login-id').value,
                        password: document.getElementById('mp-login-pw').value
                    })
                });
                await Promise.all([refreshSession(), loadCart(), loadWishlists(), loadNotifications()]);
                document.getElementById('mp-auth-modal').classList.remove('open');
                toast('Signed in successfully!');
            } catch (err) {
                toast(err.message);
            }
        });

        document.getElementById('mp-register-form')?.addEventListener('submit', async (e) => {
            e.preventDefault();
            try {
                const res = await api('/api/auth/register', {
                    method: 'POST',
                    body: JSON.stringify({
                        username: document.getElementById('mp-reg-user').value,
                        email: document.getElementById('mp-reg-email').value,
                        password: document.getElementById('mp-reg-pw').value
                    })
                });
                await Promise.all([refreshSession(), loadCart(), loadWishlists(), loadNotifications()]);
                document.getElementById('mp-auth-modal').classList.remove('open');
                toast(`Account created! Welcome, ${res.user.display_name}`);
            } catch (err) {
                toast(err.message);
            }
        });

        document.getElementById('mp-google-signin-btn')?.addEventListener('click', async () => {
            const email = prompt('Enter Google Account Email for OAuth Sign-In:', 'player.google@elyndorinteractive.in');
            if (!email) return;
            try {
                await api('/api/auth/google', { method: 'POST', body: JSON.stringify({ email, display_name: email.split('@')[0] }) });
                await Promise.all([refreshSession(), loadCart(), loadWishlists(), loadNotifications()]);
                document.getElementById('mp-auth-modal').classList.remove('open');
                toast('Signed in with Google!');
            } catch (err) {
                toast(err.message);
            }
        });

        window.mpDemoLogin = async function (identifier, password) {
            document.getElementById('mp-login-id').value = identifier;
            document.getElementById('mp-login-pw').value = password;
            document.getElementById('mp-login-form').dispatchEvent(new Event('submit'));
        };
    }

    document.addEventListener('DOMContentLoaded', init);
})();
