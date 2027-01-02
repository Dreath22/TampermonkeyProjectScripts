// ==UserScript==
// @name         Udemy Free Coupon Auto-Enroller
// @namespace    auto-enroller.udemy
// @version      4.3
// @description  Finds Udemy course links on StudyBullet pages and enrolls in each course only when the price is Free or 0. Keeps a small memory of enrolled links so they never run again, orders the queue newest first, reads the StudyBullet pages first, stops the scan when StudyBullet limits requests to process the links found so far, goes back to finish the scan when Udemy limits requests, can use several browser tabs at the same time, remembers checked links across scans, skips courses that are already enrolled, removes cart items that stay paid, tries each link once per run and retries failed links on the next run, waits for a stable price, applies the coupon code on the cart and checkout pages, and treats /cart/success/ as a finished enrollment.
// @match        https://www.udemy.com/course/*
// @match        https://www.udemy.com/cart
// @match        https://www.udemy.com/cart/*
// @match        https://www.udemy.com/payment/checkout*
// @match        https://studybullet.com/*
// @match        https://www.studybullet.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// ==/UserScript==

(function () {
  'use strict';

  const TAG = '[Auto-Enroller]';
  const LOG_KEY = 'autoEnrollerLog';
  const RUN_KEY = 'autoEnrollerRun';
  const SAW_KEY = 'autoEnrollerSawCart';
  const RUN_TTL_MS = 10 * 60 * 1000;
  const POLL_MS = 150; // fast default: page check speed on Udemy (ms)
  const CART_TIMEOUT_MS = 60000;
  const CHECKOUT_TIMEOUT_MS = 60000;
  const ENROLL_TIMEOUT_MS = 120000;
  const CONTROLS_TIMEOUT_MS = 90000;
  const NOT_FREE_GRACE_MS = 10000;
  const GO_TO_CART_RETRY_MS = 5000;
  const BUTTON_RETRY_MS = 10000;
  const MAX_LINK_ATTEMPTS = 1;
  const PRICE_SETTLE_MS = 2000;
  const ATTEMPT_TIMEOUT_MS = 25000;
  const COUPON_RETRY_MS = 6000;
  const MAX_COUPON_TRIES = 1;
  const SB_HOST_RE = /(^|\.)studybullet\.com$/i;
  const SB_QUEUE_KEY = 'autoEnrollerQueue';
  const SB_RUN_KEY = 'autoEnrollerQueueRun';
  const SB_AUTORETRY_KEY = 'autoEnrollerAutoRetry';
  const SB_SCAN_KEY = 'autoEnrollerScanState';
  const SB_TABS_KEY = 'autoEnrollerTabs';
  const SB_CLAIMS_KEY = 'autoEnrollerClaims';
  const SB_WORKER_KEY = 'autoEnrollerWorkerTab';
  const SB_TAB_KEY = 'autoEnrollerTabId';
  const SB_AUDIT_KEY = 'autoEnrollerAudit';
  const SB_DONE_KEY = 'autoEnrollerDone';
  const SB_RECENT_KEY = 'autoEnrollerRecent';
  const SB_RECENT_N = 8; // remember this many newest StudyBullet Udemy links; the next scan stops after matching this many in a row
  const REPO_URL = 'https://github.com/Dreath22/TampermonkeyProjectScripts';
  const DONATE_URL = ''; // put your coffee/donation link here, for example https://ko-fi.com/yourname
  // ----- SPEED SETTINGS: edit these numbers for your own use case -----
  // StudyBullet side (main speed limit):
  const SB_FETCH_GAP_MS = 250;      // pause between StudyBullet page reads (ms). Smaller = faster, but StudyBullet limits sooner.
  const SB_LIMIT_BACKOFF_MS = 10000; // wait after a StudyBullet limit before the scan continues (ms).
  const SB_DEFAULT_TABS = 2;        // tabs to use at the same time by default (1 to 8).
  const SB_MAX_TABS = 8;
  // Udemy side:
  const UD_LIMIT_BACKOFF_MS = 20000; // wait after a Udemy limit before the queue continues (ms).
  const CLAIM_TTL_MS = 300000;
  const UD_QUEUE_STATE_KEY = 'autoEnrollerQueueState';
  const UD_ATTEMPT_KEY = 'autoEnrollerAttempt';
  const UD_COUPON_KEY = 'autoEnrollerCoupon';
  const UD_TAB_KEY = 'autoEnrollerUdTabId';
  const UD_CART_LOCK_KEY = 'autoEnrollerCartLock';
  const UD_COOLDOWN_KEY = 'autoEnrollerUdCooldown';
  const UD_PRICE_KEY = 'autoEnrollerPaidPrice';
  const CART_LOCK_TTL_MS = 150000;
  const SB_DISPATCH_KEY = 'autoEnrollerDispatch';
  const SB_DISPATCH_GM_KEY = 'autoEnrollerDispatchToken';
  const SB_LOCK_KEY = 'autoEnrollerLock';
  const SB_SCAN_LOCK_KEY = 'autoEnrollerScanLock';
  const SCAN_LOCK_TTL_MS = 120000;
  const SB_QUEUE_CORRUPT_KEY = 'autoEnrollerQueueCorrupt';
  const SB_ABORT_KEY = 'autoEnrollerAbort';
  const UD_OWNED_KEY = 'autoEnrollerCartOwned';
  const UD_CLEANUP_KEY = 'autoEnrollerCartCleanup';
  const SB_MAX_LIMIT_TRIES = 3;
  const HAS_GM = (typeof GM_getValue === 'function' && typeof GM_setValue === 'function');

  // Cross-origin storage (Tampermonkey GM storage). Used for the one-use StudyBullet -> Udemy token.
  function gmGet(key) {
    try {
      if (HAS_GM) return GM_getValue(key, '');
      return localStorage.getItem(key) || '';
    } catch (e) { return ''; }
  }

  function gmSet(key, val) {
    try {
      if (HAS_GM) GM_setValue(key, val);
      else localStorage.setItem(key, val);
    } catch (e) {}
  }

  // One use random token for the StudyBullet -> Udemy hand off.
  function makeToken() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
  }

  // Report a failed storage write once in a while so the problem is visible.
  let lastSaveProblem = 0;
  function noteSaveProblem(what, e) {
    if (Date.now() - lastSaveProblem < 5000) return;
    lastSaveProblem = Date.now();
    log('PROBLEM: could not save ' + what + ': ' + (e && e.message ? e.message : String(e)));
  }

  // ---------- Log box ----------
  let lines = [];
  try {
    const saved = JSON.parse(localStorage.getItem(LOG_KEY) || '[]');
    if (Array.isArray(saved)) lines = saved;
  } catch (e) { lines = []; }

  let box = null;
  let pre = null;
  let lastWait = '';

  // Udemy state
  let queueState = null;
  let attempt = 1;
  let couponCode = '';
  let lastPaidPrice = '';

  // StudyBullet panel state
  let scanning = false;
  let queueData = null;
  let statusEl = null;
  let listEl = null;
  let fromInput = null;
  let toInput = null;
  let findBtn = null;
  let startBtn = null;
  let pauseBtn = null;
  let clearBtn = null;
  let autoRetryBox = null;
  let tabsInput = null;
  let limitPauseActive = false;
  let sbHashBusy = false;

  function renderBox() {
    if (!document.body) return;
    if (!box || !document.body.contains(box)) {
      box = document.createElement('div');
      box.id = 'auto-enroller-box';
      box.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;width:400px;max-width:calc(100vw - 24px);background:#111;color:#eee;border:1px solid #444;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.55);font:12px/1.45 Consolas,Menlo,monospace;padding:8px;';
      const title = document.createElement('div');
      title.textContent = 'Auto-Enroller';
      title.style.cssText = 'font-weight:bold;margin-bottom:4px;color:#9fe870;';
      pre = document.createElement('pre');
      pre.style.cssText = 'margin:0;white-space:pre-wrap;word-break:break-word;max-height:180px;overflow:auto;';
      box.appendChild(title);
      box.appendChild(pre);
      document.body.appendChild(box);
    }
    pre.textContent = lines.join('\n');
    pre.scrollTop = pre.scrollHeight;
  }

  function log(msg) {
    lastWait = '';
    const time = new Date().toLocaleTimeString();
    lines.push('[' + time + '] ' + msg);
    if (lines.length > 200) lines = lines.slice(-200);
    try { localStorage.setItem(LOG_KEY, JSON.stringify(lines)); } catch (e) {}
    if (/^(PROBLEM:|Error:|Unexpected error:)/.test(msg)) console.error(TAG, msg);
    else console.log(TAG, msg);
    renderBox();
  }

  function noteWait(msg) {
    if (msg === lastWait) return;
    log('Waiting ' + msg);
    lastWait = msg;
  }

  function resetLog() {
    lines = [];
    lastWait = '';
    try { localStorage.removeItem(LOG_KEY); } catch (e) {}
    renderBox();
  }

  function fail(msg) {
    log('PROBLEM: ' + msg);
    clearAttemptState();
    clearCouponState();
    clearSawCart();
    endRun();
    if (queueActive()) {
      setTimeout(function () { queueReturn('error'); }, 800);
    }
  }

  // ---------- Run flag (shared across pages in this tab) ----------
  function startRun() {
    try { sessionStorage.setItem(RUN_KEY, String(Date.now())); } catch (e) {}
  }

  function runActive() {
    try {
      const t = Number(sessionStorage.getItem(RUN_KEY) || 0);
      return t > 0 && Date.now() - t < RUN_TTL_MS;
    } catch (e) { return false; }
  }

  function endRun() {
    try { sessionStorage.removeItem(RUN_KEY); } catch (e) {}
    releaseCartLock();
    clearPriceState();
    clearCartOwned();
  }

  // ---------- Cart lock (one Udemy cart transaction at a time in all tabs) ----------
  function udTabId() {
    let id = '';
    try { id = sessionStorage.getItem(UD_TAB_KEY) || ''; } catch (e) {}
    if (!id) {
      id = 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      try { sessionStorage.setItem(UD_TAB_KEY, id); } catch (e) {}
    }
    return id;
  }

  function cartLockOwner() {
    try {
      const c = JSON.parse(localStorage.getItem(UD_CART_LOCK_KEY) || 'null');
      if (!c || !c.id) return '';
      if (Date.now() - (c.at || 0) > CART_LOCK_TTL_MS) return '';
      return c.id;
    } catch (e) { return ''; }
  }

  function holdCartLock() {
    const me = udTabId();
    const owner = cartLockOwner();
    if (owner && owner !== me) return false;
    try { localStorage.setItem(UD_CART_LOCK_KEY, JSON.stringify({ id: me, at: Date.now() })); } catch (e) {}
    return true;
  }

  function releaseCartLock() {
    try {
      const c = JSON.parse(localStorage.getItem(UD_CART_LOCK_KEY) || 'null');
      if (c && c.id === udTabId()) localStorage.removeItem(UD_CART_LOCK_KEY);
    } catch (e) {}
  }

  async function waitCartLock() {
    while (!holdCartLock()) {
      noteWait('for the other tab to finish its cart.');
      await sleep(POLL_MS);
    }
  }

  function udCooldownLeft() {
    try {
      const until = Number(localStorage.getItem(UD_COOLDOWN_KEY) || 0);
      return until > Date.now() ? until - Date.now() : 0;
    } catch (e) { return 0; }
  }

  function setUdCooldown(ms) {
    try {
      const until = Date.now() + ms;
      const cur = Number(localStorage.getItem(UD_COOLDOWN_KEY) || 0);
      if (until > cur) localStorage.setItem(UD_COOLDOWN_KEY, String(until));
    } catch (e) {}
  }

  function clearUdCooldown() {
    try { localStorage.removeItem(UD_COOLDOWN_KEY); } catch (e) {}
  }

  // ---------- Paid price memory (survives course -> cart -> checkout -> success) ----------
  function savePriceState() {
    try {
      sessionStorage.setItem(UD_PRICE_KEY, JSON.stringify({ price: lastPaidPrice, id: queueState ? queueState.id : '', at: Date.now() }));
    } catch (e) {}
  }

  function loadPriceState() {
    try {
      const st = JSON.parse(sessionStorage.getItem(UD_PRICE_KEY) || 'null');
      if (st && st.price && queueState && st.id === queueState.id && Date.now() - (st.at || 0) < RUN_TTL_MS) {
        lastPaidPrice = String(st.price);
      }
    } catch (e) {}
  }

  function clearPriceState() {
    lastPaidPrice = '';
    try { sessionStorage.removeItem(UD_PRICE_KEY); } catch (e) {}
  }

  // ---------- Cart ownership (only remove the course this run added) ----------
  function markCartOwned() {
    try { sessionStorage.setItem(UD_OWNED_KEY, '1'); } catch (e) {}
  }

  function cartOwned() {
    try { return sessionStorage.getItem(UD_OWNED_KEY) === '1'; } catch (e) { return false; }
  }

  function clearCartOwned() {
    try { sessionStorage.removeItem(UD_OWNED_KEY); } catch (e) {}
  }

  // A paid course is in the cart and must be removed on the cart page.
  function saveCartCleanup(slug, result) {
    try { sessionStorage.setItem(UD_CLEANUP_KEY, JSON.stringify({ slug: slug || '', result: result || 'error', at: Date.now() })); } catch (e) {}
  }

  function loadCartCleanup() {
    try {
      const st = JSON.parse(sessionStorage.getItem(UD_CLEANUP_KEY) || 'null');
      if (st && st.slug && Date.now() - (st.at || 0) < RUN_TTL_MS) return st;
    } catch (e) {}
    return null;
  }

  function clearCartCleanup() {
    try { sessionStorage.removeItem(UD_CLEANUP_KEY); } catch (e) {}
  }

  function markSawCart() {
    try { sessionStorage.setItem(SAW_KEY, '1'); } catch (e) {}
  }

  function sawCart() {
    try { return sessionStorage.getItem(SAW_KEY) === '1'; } catch (e) { return false; }
  }

  function clearSawCart() {
    try { sessionStorage.removeItem(SAW_KEY); } catch (e) {}
  }

  // ---------- Queue mode (opened from StudyBullet) ----------
  function udemyItemKey(href) {
    try {
      const u = new URL(href);
      const coupon = (u.searchParams.get('couponCode') || '').trim().toLowerCase();
      return u.origin + u.pathname.replace(/\/+$/, '').toLowerCase() + (coupon ? '?c=' + coupon : '');
    } catch (e) { return ''; }
  }

  function courseSlug() {
    try {
      const m = location.pathname.match(/^\/course\/([^/]+)/);
      return m ? m[1].toLowerCase() : '';
    } catch (e) { return ''; }
  }

  function readQueueHash() {
    try {
      const raw = (location.hash || '').replace(/^#/, '');
      if (!raw) return null;
      const p = new URLSearchParams(raw);
      if (p.get('aeq') !== '1') return null;
      const idx = Number(p.get('i'));
      const id = p.get('id') || '';
      const token = p.get('k') || '';
      const gen = Number(p.get('g') || 0);
      if (!Number.isInteger(idx) || idx < 0 || !id || !token) return null;
      let returnUrl = 'https://studybullet.com/';
      try {
        const u = new URL(p.get('r') || '');
        if (!SB_HOST_RE.test(u.hostname)) return null;
        returnUrl = u.origin + u.pathname + u.search;
      } catch (e) { return null; }
      if (!HAS_GM) return null;
      // Validate the one-use token that StudyBullet stored before opening this tab.
      let disp = null;
      try { disp = JSON.parse(gmGet(SB_DISPATCH_GM_KEY) || 'null'); } catch (e) { disp = null; }
      if (!disp || disp.token !== token) return null;
      if (Date.now() - (disp.at || 0) > RUN_TTL_MS) return null;
      if (disp.idx !== idx || disp.id !== id || disp.returnUrl !== returnUrl) return null;
      if (Number(disp.gen || 0) !== gen) return null;
      if (disp.courseUrl && disp.courseUrl !== location.origin + location.pathname + location.search) return null;
      gmSet(SB_DISPATCH_GM_KEY, ''); // one use only
      return {
        idx: idx, id: id, returnUrl: returnUrl, token: token,
        key: udemyItemKey(location.href),
        slug: disp.slug || courseSlug(),
        title: disp.title ? String(disp.title) : '',
        gen: gen
      };
    } catch (e) { return null; }
  }

  function queueActive() {
    return !!queueState;
  }

  function clearQueueState() {
    queueState = null;
    try { sessionStorage.removeItem(UD_QUEUE_STATE_KEY); } catch (e) {}
  }

  function loadQueueState() {
    const fromHash = readQueueHash();
    if (fromHash) {
      queueState = fromHash;
      try { sessionStorage.setItem(UD_QUEUE_STATE_KEY, JSON.stringify(fromHash)); } catch (e) {}
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
      startRun();
      return true;
    }
    try {
      const raw = sessionStorage.getItem(UD_QUEUE_STATE_KEY);
      if (!raw) return false;
      if (!runActive()) {
        sessionStorage.removeItem(UD_QUEUE_STATE_KEY);
        return false;
      }
      const saved = JSON.parse(raw);
      // The course page can load the cart, checkout or success page again in full.
      // Keep the queue item when we are still on this course or on a cart/checkout/success page.
      const sameCourse = !!saved && (saved.key === udemyItemKey(location.href) ||
        (!!saved.slug && courseSlug() === saved.slug) ||
        onCartPage() || onCheckoutPage() || onSuccessPage());
      if (saved && saved.returnUrl && Number.isInteger(saved.idx) && saved.id && saved.token && saved.key && sameCourse) {
        queueState = saved;
      }
    } catch (e) {}
    return false;
  }

  function queueReturn(result) {
    if (!queueState) return;
    const base = queueState.returnUrl.split('#')[0];
    const params = 'aer=' + encodeURIComponent(queueState.id || String(queueState.idx)) + ':' + result +
      '&k=' + encodeURIComponent(queueState.token || '') +
      '&g=' + (queueState.gen || 0) +
      (lastPaidPrice ? '&p=' + encodeURIComponent(lastPaidPrice) : '');
    clearQueueState();
    clearSawCart();
    endRun();
    location.href = base + '#' + params;
  }

  function notePaidPrice(text) {
    const raw = String(text || '').trim();
    if (!raw || isStrictlyFree(raw)) return;
    const n = parsePriceNumber(raw);
    if (!n) return;
    if (!lastPaidPrice || n > parsePriceNumber(lastPaidPrice)) {
      lastPaidPrice = raw;
      savePriceState();
    }
  }

  // ---------- Udemy rate limit ----------
  let lastLimitCheck = 0;
  function udemyLimited() {
    if (Date.now() - lastLimitCheck < 1000) return false;
    lastLimitCheck = Date.now();
    try {
      const title = document.title || '';
      if (/just a moment|too many requests|attention required|captcha|access denied|error 429/i.test(title)) return true;
      const txt = ((document.body && document.body.innerText) || '').slice(0, 3000);
      if (/too many requests|captcha|access to this page has been denied|unusual traffic|are you a robot|verify you are human|checking your browser/i.test(txt)) return true;
      const h = ((document.body && document.body.innerHTML) || '').slice(0, 2000).toLowerCase();
      if (h.indexOf('cf-browser-verification') !== -1 || h.indexOf('challenge-platform') !== -1) return true;
    } catch (e) {}
    return false;
  }

  async function udemyLimitPause() {
    if (limitPauseActive) return;
    limitPauseActive = true;
    log('Udemy is limiting requests. Pausing this link.');
    clearAttemptState();
    clearCouponState();
    endRun();
    if (queueActive()) {
      setUdCooldown(UD_LIMIT_BACKOFF_MS);
      const base = queueState.returnUrl.split('#')[0];
      const hash = 'aeb=' + encodeURIComponent(queueState.id || String(queueState.idx)) +
        '&k=' + encodeURIComponent(queueState.token || '') +
        '&g=' + (queueState.gen || 0);
      clearQueueState();
      clearSawCart();
      endRun();
      log('Going back to StudyBullet. The link stays pending.');
      location.href = base + '#' + hash;
      return;
    }
    clearSawCart();
    log('PROBLEM: Udemy is limiting requests. Stop and wait before trying again.');
  }

  // ---------- Link attempts ----------
  function currentUrlKey() {
    return location.origin + location.pathname + location.search;
  }

  function loadAttemptState() {
    attempt = 1;
    try {
      const st = JSON.parse(sessionStorage.getItem(UD_ATTEMPT_KEY) || 'null');
      if (st && st.url === currentUrlKey() && Date.now() - st.at < RUN_TTL_MS && Number.isInteger(st.attempt) && st.attempt >= 1) {
        attempt = Math.min(st.attempt, MAX_LINK_ATTEMPTS);
      }
    } catch (e) { attempt = 1; }
  }

  function saveAttemptState() {
    try {
      sessionStorage.setItem(UD_ATTEMPT_KEY, JSON.stringify({ url: currentUrlKey(), attempt: attempt, at: Date.now() }));
    } catch (e) {}
  }

  function clearAttemptState() {
    attempt = 1;
    try { sessionStorage.removeItem(UD_ATTEMPT_KEY); } catch (e) {}
  }

  async function retryOrGiveUp(reason) {
    if (!couponCode && attempt < MAX_LINK_ATTEMPTS) {
      attempt++;
      saveAttemptState();
      log('Attempt failed: ' + reason + '. Trying the link again (' + attempt + ' of ' + MAX_LINK_ATTEMPTS + ').');
      await sleep(600);
      location.reload();
      return;
    }
    log('PROBLEM: ' + reason + ((couponCode || MAX_LINK_ATTEMPTS <= 1) ? '.' : ' after ' + MAX_LINK_ATTEMPTS + ' attempts.'));
    clearAttemptState();
    clearCouponState();
    clearSawCart();
    endRun();
    if (queueActive()) {
      await sleep(700);
      queueReturn('notfree');
    }
  }

  // ---------- Coupon code memory ----------
  function loadCouponState() {
    let code = '';
    try { code = (new URLSearchParams(location.search).get('couponCode') || '').trim(); } catch (e) {}
    if (code) {
      couponCode = code;
      try { sessionStorage.setItem(UD_COUPON_KEY, JSON.stringify({ code: code, at: Date.now() })); } catch (e) {}
      return;
    }
    try {
      const saved = JSON.parse(sessionStorage.getItem(UD_COUPON_KEY) || 'null');
      if (saved && saved.code && Date.now() - saved.at < RUN_TTL_MS) couponCode = String(saved.code).trim();
      else { couponCode = ''; }
    } catch (e) { couponCode = ''; }
  }

  function clearCouponState() {
    couponCode = '';
    try { sessionStorage.removeItem(UD_COUPON_KEY); } catch (e) {}
  }

  // ---------- Helpers ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function norm(text) {
    return (text || '').replace(/\s+/g, ' ').trim();
  }

  function label(el) {
    if (!el) return '';
    return norm(el.innerText || el.textContent || '');
  }

  function readablePrice(text) {
    return norm(String(text || '').replace(/current price|original price/gi, ' '));
  }

  function parsePriceNumber(text) {
    const s = String(text || '').replace(/[^\d.,]/g, '');
    if (!s) return 0;
    let clean = s;
    const lastComma = clean.lastIndexOf(',');
    const lastDot = clean.lastIndexOf('.');
    if (lastComma !== -1 && lastDot !== -1) {
      // The last separator is the decimal mark.
      if (lastComma > lastDot) clean = clean.replace(/\./g, '').replace(',', '.');
      else clean = clean.replace(/,/g, '');
    } else if (lastComma !== -1) {
      if (/,\d{1,2}$/.test(clean)) clean = clean.replace(/,/g, '.');
      else clean = clean.replace(/,/g, '');
    } else if (lastDot !== -1 && /\.\d{3}$/.test(clean)) {
      clean = clean.replace(/\./g, '');
    }
    const n = parseFloat(clean);
    return isFinite(n) ? n : 0;
  }

  function priceCurrency(text) {
    const m = String(text || '').match(/(US\$|CA\$|AU\$|HK\$|NZ\$|S\$|R\$|[$€£₹₩₽¥₪₫฿₦₱]|\b[A-Z]{3}\b)/);
    return m ? m[0] : '';
  }

  function isStrictlyFree(text) {
    const t = norm(text)
      .replace(/current price|original price|total/gi, ' ')
      .replace(/[:\s]/g, '')
      .toLowerCase();
    return t === 'free' || /^[^\d]*0(?:[.,]0+)?$/.test(t);
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) return false;
    const s = getComputedStyle(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && s.opacity !== '0';
  }

  function clickable(el) {
    if (!el || !el.isConnected) return false;
    if (el.disabled) return false;
    if (el.getAttribute('aria-disabled') === 'true') return false;
    if (el.closest('[aria-hidden="true"]')) return false;
    return isVisible(el);
  }

  function findButton(text) {
    const want = text.toLowerCase();
    const selectors = ['button', '[role="button"]', 'a'];
    for (const sel of selectors) {
      const els = document.querySelectorAll(sel);
      for (const el of els) {
        if (!label(el).toLowerCase().includes(want)) continue;
        if (!clickable(el)) continue;
        return el;
      }
    }
    return null;
  }

  // A price is "settled" when the same text stays on screen for PRICE_SETTLE_MS.
  function makeSettleTracker() {
    let last = '';
    let lastAt = 0;
    return function (text) {
      const t = norm(text);
      if (!t) { last = ''; lastAt = 0; return 'none'; }
      if (t !== last) { last = t; lastAt = Date.now(); return 'changing'; }
      if (Date.now() - lastAt >= PRICE_SETTLE_MS) return 'settled';
      return 'settling';
    };
  }

  // ---------- Page detection ----------
  function onSuccessPage() { return /^\/cart\/success(\/|$)/.test(location.pathname); }
  function onCartPage() { return !onSuccessPage() && /^\/cart(\/|$)/.test(location.pathname); }
  function onCheckoutPage() { return /^\/payment\/checkout(\/|$)/.test(location.pathname); }
  function onCoursePage() { return /^\/course\//.test(location.pathname); }
  function isLearnPage() { return /^\/course\/[^/]+\/learn(\/|$)/.test(location.pathname); }

  // ---------- Price readers ----------
  function cartTotalText() {
    const lbl = document.querySelector('[data-purpose="course-price-total-label"]');
    if (!lbl) return '';
    const wrap = lbl.closest('[data-purpose="price-text-container"]') || lbl.parentElement;
    if (!wrap) return '';
    const price = wrap.querySelector('[data-purpose="course-price-text"]');
    if (price) return label(price);
    return label(wrap);
  }

  function checkoutTotalText() {
    const el = document.querySelector('[class*="marketplace-checkout--total-price"]');
    if (el) return label(el);
    const btn = findButton('enroll now');
    let node = btn ? btn.parentElement : null;
    for (let i = 0; i < 10 && node; i++, node = node.parentElement) {
      const m = (node.innerText || '').match(/Total:\s*[^\n]+/i);
      if (m) return norm(m[0]);
    }
    return '';
  }

  function findPrice(scope) {
    if (!scope) return null;
    const els = scope.querySelectorAll('[data-purpose="course-price-text"]');
    for (const el of els) {
      if (isVisible(el) && label(el)) return el;
    }
    return null;
  }

  function findEnrollBox() {
    for (const bx of document.querySelectorAll('[data-purpose="enrollment-box"]')) {
      const btn = bx.querySelector('[data-purpose="buy-now-button"]');
      if (!btn || !label(btn).toLowerCase().includes('enroll now')) continue;
      if (!clickable(btn)) continue;
      const priceEl = bx.querySelector('[data-purpose="course-price-text"]');
      return { btn: btn, price: priceEl ? label(priceEl) : '' };
    }
    for (const btn of document.querySelectorAll('[data-purpose="buy-now-button"]')) {
      if (!label(btn).toLowerCase().includes('enroll now') || !clickable(btn)) continue;
      let node = btn.parentElement;
      for (let i = 0; i < 5 && node && node !== document.body; i++, node = node.parentElement) {
        const priceEl = node.querySelector('[data-purpose="course-price-text"]');
        if (!priceEl) continue;
        return { btn: btn, price: label(priceEl) };
      }
    }
    return null;
  }

  function findBuyOption() {
    for (const lab of document.querySelectorAll('label[for]')) {
      if (!/buy individual course/i.test(label(lab))) continue;
      if (!isVisible(lab)) continue;
      const radio = document.getElementById(lab.getAttribute('for'));
      if (!radio || radio.disabled) continue;
      return { kind: 'radio', label: lab, radio: radio };
    }
    for (const btn of document.querySelectorAll('button[aria-expanded]')) {
      const controls = btn.getAttribute('aria-controls');
      const panel = controls ? document.getElementById(controls) : null;
      const scope = panel || btn.parentElement;
      if (!scope) continue;
      if (!scope.querySelector('[data-purpose="add-to-cart-button"]')) continue;
      return { kind: 'accordion', button: btn, panel: scope };
    }
    return null;
  }

  function findAlreadyEnrolled() {
    for (const el of document.querySelectorAll('[data-purpose="go-to-course"], [data-purpose="start-course"], [data-purpose="resume-course"]')) {
      if (isVisible(el)) return el;
    }
    for (const el of document.querySelectorAll('button, a')) {
      if (!isVisible(el)) continue;
      const t = label(el).toLowerCase();
      if (t === 'go to course' || t === 'start course' || t === 'resume course' || t === 'go to my course') return el;
    }
    return null;
  }

  function findAddToCart() {
    const els = document.querySelectorAll('[data-purpose="add-to-cart-button"]');
    for (const el of els) {
      if (clickable(el)) return el;
    }
    return null;
  }

  function buyPriceText(option, addBtn) {
    const scopes = [];
    if (option) {
      if (option.kind === 'radio') {
        let n = option.label;
        for (let i = 0; i < 5 && n && n !== document.body; i++, n = n.parentElement) scopes.push(n);
      } else {
        if (option.panel) scopes.push(option.panel);
        let n = option.button;
        for (let i = 0; i < 5 && n && n !== document.body; i++, n = n.parentElement) scopes.push(n);
      }
    }
    let n = addBtn;
    for (let i = 0; i < 8 && n && n !== document.body; i++, n = n.parentElement) scopes.push(n);
    for (const s of scopes) {
      const el = findPrice(s);
      if (el) return el;
    }
    for (const el of document.querySelectorAll('[data-purpose="course-price-text"]')) {
      if (isVisible(el) && label(el)) return el;
    }
    return null;
  }

  // ---------- Checkout coupon helpers ----------
  function findCouponToggle() {
    const wrap = document.querySelector('[class*="redeem-coupon_add-coupon-button"]');
    if (wrap) {
      const b = wrap.querySelector('button');
      if (b && clickable(b)) return b;
    }
    for (const b of document.querySelectorAll('button')) {
      if (!clickable(b)) continue;
      if (/^apply coupon$/i.test(label(b))) return b;
    }
    return null;
  }

  function findCouponInput() {
    const els = document.querySelectorAll('input[data-purpose="coupon-input"], input[placeholder="Enter Coupon"]');
    for (const el of els) {
      if (isVisible(el)) return el;
    }
    return null;
  }

  function findCouponSubmit() {
    const form = document.querySelector('form[data-purpose="coupon-form"]');
    if (form) {
      const b = form.querySelector('button[data-purpose="coupon-submit"], button[type="submit"]');
      if (b && clickable(b)) return b;
    }
    for (const b of document.querySelectorAll('button[data-purpose="coupon-submit"]')) {
      if (clickable(b)) return b;
    }
    return null;
  }

  function setInputValue(input, value) {
    try {
      const proto = Object.getPrototypeOf(input);
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && desc.set) desc.set.call(input, value);
      else input.value = value;
    } catch (e) { input.value = value; }
    try {
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (e) {}
  }

  // ---------- Flows ----------
  function finishSuccess() {
    if (!enrollmentConfirmed()) {
      log('PROBLEM: Could not confirm the enrollment. Marking this link as an error.');
      clearAttemptState();
      clearCouponState();
      clearSawCart();
      endRun();
      if (queueActive()) queueReturn('error');
      return;
    }
    log('Transaction successful.');
    clearAttemptState();
    clearCouponState();
    if (queueActive()) { queueReturn('done'); return; }
    clearSawCart();
    endRun();
  }

  function enrollmentConfirmed() {
    return onSuccessPage() || isLearnPage() || !!findAlreadyEnrolled();
  }

  function finishLeave() {
    const ok = runActive() && enrollmentConfirmed();
    if (queueActive()) {
      log(ok ? 'Enrollment finished.' : 'PROBLEM: Left the course page before enrollment finished.');
      clearAttemptState();
      clearCouponState();
      queueReturn(ok ? 'done' : 'error');
      return;
    }
    if (ok) log('Enrollment finished.');
    clearAttemptState();
    clearCouponState();
    clearSawCart();
    endRun();
  }

  async function route() {
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      if (onSuccessPage()) { finishSuccess(); return; }
      if (udemyLimited()) { await udemyLimitPause(); return; }
      if (onCheckoutPage()) return checkoutFlow();
      if (onCartPage()) return cartFlow();
      await sleep(POLL_MS);
    }
    finishLeave();
  }

  async function waitForEnrollFinish(startPath) {
    const t0 = Date.now();
    while (Date.now() - t0 < ENROLL_TIMEOUT_MS) {
      if (udemyLimited()) { await udemyLimitPause(); return; }
      if (location.pathname !== startPath) {
        if (onCartPage() || onCheckoutPage()) return route();
        finishLeave();
        return;
      }
      await sleep(POLL_MS);
    }
    fail('Clicked "Enroll now" but enrollment did not finish.');
  }

  function cartRows() {
    const all = Array.from(document.querySelectorAll('[class*="shopping-item_"]'));
    return all.filter(function (el) {
      return el.getClientRects().length > 0 && !all.some(function (o) { return o !== el && o.contains(el); });
    });
  }

  function cartRowMatches(row, slug) {
    if (!row || !slug) return false;
    const a = row.querySelector('a[href*="/course/' + slug + '"]');
    if (a) return true;
    return (row.innerHTML || '').toLowerCase().indexOf('/course/' + slug) !== -1;
  }

  function cartTargetRows(slug) {
    return cartRows().filter(function (r) { return cartRowMatches(r, slug); });
  }

  // Find the Remove control of a cart row or dialog. Udemy may use a text button or an icon button.
  function findRemoveControl(root) {
    if (!root) return null;
    for (const b of root.querySelectorAll('button, [role="button"], a')) {
      if (!isVisible(b)) continue;
      const t = label(b).toLowerCase();
      const meta = ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '')).trim().toLowerCase();
      const purpose = (b.getAttribute('data-purpose') || '').toLowerCase();
      if (/^(remove|delete)( from (cart|your cart))?$/.test(t)) return b;
      if (/^(remove|delete)( from (cart|your cart))?$/.test(meta)) return b;
      if (t && t.length <= 24 && /\b(remove|delete)\b/.test(t)) return b;
      if (meta && meta.length <= 50 && /\b(remove|delete)\b/.test(meta)) return b;
      if (/remove|delete/.test(purpose)) return b;
    }
    for (const b of root.querySelectorAll('[data-purpose*="remove"], [data-purpose*="delete"], button[class*="remove"], [class*="remove-"], [class*="remove_"]')) {
      if (clickable(b)) return b;
    }
    return null;
  }

  // Only remove the cart row of the course this run added, and confirm it is gone.
  async function removeCartItems(slugOpt) {
    const slug = slugOpt || (queueState ? queueState.slug : '');
    if (!cartOwned() || !slug) {
      log('PROBLEM: This run did not add the cart item, so the cart is left unchanged.');
      return false;
    }
    const t0 = Date.now();
    let lastClick = 0;
    while (Date.now() - t0 < 30000) {
      if (!onCartPage()) return false;
      if (udemyLimited()) return false;
      const rows = cartTargetRows(slug);
      if (!rows.length) return true;
      let btn = null;
      for (const d of document.querySelectorAll('[role="dialog"], [aria-modal="true"]')) {
        btn = findRemoveControl(d);
        if (btn) break;
      }
      if (!btn) {
        for (const row of rows) {
          btn = findRemoveControl(row);
          if (btn) break;
        }
      }
      if (btn) {
        if (Date.now() - lastClick >= 1000) {
          lastClick = Date.now();
          log('Clicking "Remove" to take the course out of the cart.');
          btn.click();
        }
      } else if (Date.now() - (lastClick || t0) >= 3000) {
        return false;
      }
      await sleep(POLL_MS);
    }
    return false;
  }

  async function removeAndSkip(reason, result) {
    log('PROBLEM: ' + reason);
    const removed = await removeCartItems();
    clearAttemptState();
    clearCouponState();
    clearSawCart();
    endRun();
    if (!removed) {
      log('PROBLEM: The paid course may still be in the cart. Check the cart and remove it by hand.');
    }
    if (queueActive()) {
      await sleep(500);
      queueReturn(removed ? (result || 'notfree') : 'error');
    }
  }

  // Remove the paid course that this run added, then continue the queue.
  async function cleanupFlow(st) {
    log('Removing the paid course from the cart.');
    const removed = await removeCartItems(st && st.slug);
    clearCartCleanup();
    clearAttemptState();
    clearCouponState();
    clearSawCart();
    endRun();
    if (!removed) log('PROBLEM: Could not take the paid course out of the cart. Check the cart and remove it by hand.');
    if (queueActive()) {
      await sleep(400);
      queueReturn(removed ? ((st && st.result) || 'notfree') : 'error');
    }
  }

  // A checkout failed; go to the cart page to take the paid course out, then continue the queue.
  async function failCheckout(msg, result) {
    log('PROBLEM: ' + msg);
    if (cartOwned() && queueState && queueState.slug) {
      saveCartCleanup(queueState.slug, result || 'error');
      log('Going to the cart page to remove the course.');
      location.href = location.origin + '/cart/';
      return;
    }
    clearAttemptState();
    clearCouponState();
    clearSawCart();
    endRun();
    if (queueActive()) {
      await sleep(500);
      queueReturn(result || 'error');
    }
  }

  async function cartFlow() {
    log('On the cart page.');
    markSawCart();
    const t0 = Date.now();
    let notFreeSince = 0;
    let clicked = false;
    let firstClick = 0;
    let lastClick = 0;
    let couponTries = 0;
    let couponLastAt = 0;
    let couponToggleAt = 0;
    let couponSubmitSince = 0;
    const tracker = makeSettleTracker();

    for (;;) {
      if (onSuccessPage()) { finishSuccess(); return; }
      if (onCheckoutPage()) return checkoutFlow();
      if (!onCartPage()) return finishLeave();
      if (udemyLimited()) { await udemyLimitPause(); return; }
      if (!holdCartLock()) {
        noteWait('for the other tab to finish its cart.');
        await sleep(POLL_MS);
        continue;
      }

      if (clicked && Date.now() - firstClick >= CHECKOUT_TIMEOUT_MS) {
        await removeAndSkip('The checkout page did not open after clicking "Proceed to Checkout".', 'error');
        return;
      }

      const rows = cartRows();
      const slug = queueState ? queueState.slug : '';
      const targetRows = slug ? rows.filter(function (r) { return cartRowMatches(r, slug); }) : [];
      if (rows.length && (targetRows.length !== rows.length || !cartOwned())) {
        log('PROBLEM: The cart has items that this run did not add. The script leaves the cart unchanged.');
        clearAttemptState();
        clearCouponState();
        clearSawCart();
        endRun();
        if (queueActive()) queueReturn('error');
        return;
      }

      const total = cartTotalText();
      const proceed = findButton('proceed to checkout');
      const free = !!total && isStrictlyFree(total);
      const state = tracker(total);
      if (total && !free) notePaidPrice(total);

      if (total && !free) {
        if (couponCode && !clicked) {
          const input = findCouponInput();
          if (input) {
            if (couponTries < MAX_COUPON_TRIES) {
              if (!couponLastAt || Date.now() - couponLastAt >= COUPON_RETRY_MS) {
                if (input.value !== couponCode) setInputValue(input, couponCode);
                const submit = findCouponSubmit();
                if (submit) {
                  couponTries++;
                  couponLastAt = Date.now();
                  couponSubmitSince = 0;
                  log('Entering coupon code ' + couponCode + ' and clicking "Apply" on the cart page' + (MAX_COUPON_TRIES > 1 ? ' (try ' + couponTries + ' of ' + MAX_COUPON_TRIES + ')' : '') + '.');
                  submit.click();
                  tracker('');
                  await sleep(POLL_MS);
                  continue;
                }
                if (!couponSubmitSince) couponSubmitSince = Date.now();
                if (Date.now() - couponSubmitSince >= CONTROLS_TIMEOUT_MS) {
                  await removeAndSkip('The coupon "Apply" button did not appear on the cart page.', 'error');
                  return;
                }
                noteWait('for the coupon "Apply" button.');
              } else {
                noteWait('for the coupon to update the cart total. Cart total: ' + readablePrice(total));
              }
            } else if (Date.now() - couponLastAt >= NOT_FREE_GRACE_MS) {
              await removeAndSkip('Coupon code "' + couponCode + '" did not make the cart total Free. Cart total: ' + readablePrice(total));
              return;
            } else {
              noteWait('for the coupon to update the cart total. Cart total: ' + readablePrice(total));
            }
          } else if (!couponToggleAt || Date.now() - couponToggleAt >= 3000) {
            const toggle = findCouponToggle();
            if (toggle) {
              couponToggleAt = Date.now();
              log('Opening the coupon form on the cart page.');
              toggle.click();
            } else if (proceed && Date.now() - t0 >= 15000) {
              log('The cart page has no coupon form. Clicking "Proceed to Checkout" to apply the coupon there.');
              startRun();
              markCartOwned();
              clicked = true;
              firstClick = Date.now();
              lastClick = firstClick;
              proceed.click();
            } else if (Date.now() - t0 >= CONTROLS_TIMEOUT_MS) {
              await removeAndSkip('The cart page has no coupon form.');
              return;
            } else {
              noteWait('for the coupon form on the cart page.');
            }
          } else {
            noteWait('for the coupon form on the cart page.');
          }
          await sleep(POLL_MS);
          continue;
        }
        if (clicked) {
          if (proceed && Date.now() - lastClick >= BUTTON_RETRY_MS) {
            log('Clicking "Proceed to Checkout" again.');
            lastClick = Date.now();
            proceed.click();
          }
          noteWait('for the checkout page.');
          await sleep(POLL_MS);
          continue;
        }
        if (!notFreeSince) notFreeSince = Date.now();
        if (Date.now() - notFreeSince >= NOT_FREE_GRACE_MS) {
          await removeAndSkip('Cart total is not Free. Cart total: ' + readablePrice(total));
          return;
        }
        noteWait('for a Free cart total. Cart total: ' + readablePrice(total));
        await sleep(POLL_MS);
        continue;
      }
      notFreeSince = 0;

      if (!total || !proceed) {
        if (clicked) {
          noteWait('for the checkout page.');
        } else if (Date.now() - t0 >= CONTROLS_TIMEOUT_MS) {
          await removeAndSkip(!proceed ? 'The cart has no "Proceed to Checkout" button.' : 'The cart total did not appear.', 'error');
          return;
        } else {
          noteWait(!total ? 'for the cart total.' : 'for the "Proceed to Checkout" button.');
        }
        await sleep(POLL_MS);
        continue;
      }

      if (!clicked) {
        if (state !== 'settled') {
          noteWait('for the cart total to stop changing.');
          await sleep(POLL_MS);
          continue;
        }
        log('Cart total is ' + readablePrice(total) + ' and stable. Clicking "Proceed to Checkout".');
        startRun();
        markCartOwned();
        clicked = true;
        firstClick = Date.now();
        lastClick = firstClick;
        proceed.click();
      } else if (Date.now() - lastClick >= BUTTON_RETRY_MS) {
        log('Clicking "Proceed to Checkout" again.');
        lastClick = Date.now();
        proceed.click();
      }
      await sleep(POLL_MS);
    }
  }

  async function checkoutFlow() {
    log('On the checkout page.');
    markSawCart();
    if (queueActive() && !cartOwned()) {
      log('PROBLEM: This checkout was not started by this run. Leaving it alone.');
      clearAttemptState();
      clearCouponState();
      clearSawCart();
      endRun();
      queueReturn('error');
      return;
    }
    const startPath = location.pathname;
    const t0 = Date.now();
    let notFreeSince = 0;
    let enrollStart = 0;
    let lastRetry = 0;
    let couponTries = 0;
    let couponLastAt = 0;
    let couponToggleAt = 0;
    let couponSubmitSince = 0;
    const tracker = makeSettleTracker();

    for (;;) {
      if (udemyLimited()) { await udemyLimitPause(); return; }
      if (!holdCartLock()) {
        noteWait('for the other tab to finish its cart.');
        await sleep(POLL_MS);
        continue;
      }
      if (!onCheckoutPage() || location.pathname !== startPath) {
        if (enrollStart && enrollmentConfirmed()) finishSuccess();
        else if (onCartPage() && cartOwned()) await removeAndSkip('Left the checkout page before enrollment finished.');
        else finishLeave();
        return;
      }

      if (enrollStart && Date.now() - enrollStart >= ENROLL_TIMEOUT_MS) {
        await failCheckout('Clicked "Enroll now" but enrollment did not finish.');
        return;
      }

      const total = checkoutTotalText();
      const btn = findButton('enroll now');
      const state = tracker(total);
      if (total) notePaidPrice(total);

      if (!enrollStart) {
        if (total) {
          const free = isStrictlyFree(total);

          if (free) {
            notFreeSince = 0;
            if (state !== 'settled') {
              noteWait('for the checkout total to stop changing.');
            } else if (!btn) {
              if (Date.now() - t0 >= CONTROLS_TIMEOUT_MS) {
                await failCheckout('The checkout page has no "Enroll now" button.');
                return;
              }
              noteWait('for the "Enroll now" button.');
            } else {
              log('Checkout total is ' + readablePrice(total) + ' and stable. Clicking "Enroll now".');
              startRun();
              markCartOwned();
              enrollStart = Date.now();
              lastRetry = enrollStart;
              btn.click();
              await sleep(POLL_MS);
              continue;
            }
            await sleep(POLL_MS);
            continue;
          }

          // Not free: try to apply the coupon code.
          if (couponCode) {
            const input = findCouponInput();
            if (!input) {
              if (!couponToggleAt || Date.now() - couponToggleAt >= 3000) {
                const toggle = findCouponToggle();
                if (toggle) {
                  couponToggleAt = Date.now();
                  log('Opening the coupon form.');
                  toggle.click();
                } else if (Date.now() - t0 >= CONTROLS_TIMEOUT_MS) {
                  await failCheckout('The checkout page has no coupon form.', 'notfree');
                  return;
                } else {
                  noteWait('for the coupon form.');
                }
              } else {
                noteWait('for the coupon form.');
              }
            } else if (couponTries < MAX_COUPON_TRIES) {
              if (!couponLastAt || Date.now() - couponLastAt >= COUPON_RETRY_MS) {
                if (input.value !== couponCode) setInputValue(input, couponCode);
                const submit = findCouponSubmit();
                if (submit) {
                  couponTries++;
                  couponLastAt = Date.now();
                  couponSubmitSince = 0;
                  log('Entering coupon code ' + couponCode + ' and clicking "Apply"' + (MAX_COUPON_TRIES > 1 ? ' (try ' + couponTries + ' of ' + MAX_COUPON_TRIES + ')' : '') + '.');
                  submit.click();
                  tracker('');
                  await sleep(POLL_MS);
                  continue;
                }
                if (!couponSubmitSince) couponSubmitSince = Date.now();
                if (Date.now() - couponSubmitSince >= CONTROLS_TIMEOUT_MS) {
                  await failCheckout('The coupon "Apply" button did not appear on the checkout page.');
                  return;
                }
                noteWait('for the coupon "Apply" button.');
              } else {
                noteWait('for the coupon to update the checkout total. Total: ' + readablePrice(total));
              }
            } else if (Date.now() - couponLastAt >= NOT_FREE_GRACE_MS) {
              await failCheckout('Coupon code "' + couponCode + '" did not make the checkout total Free. Checkout total: ' + readablePrice(total), 'notfree');
              return;
            } else {
              noteWait('for the coupon to update the checkout total. Total: ' + readablePrice(total));
            }
            await sleep(POLL_MS);
            continue;
          }

          // No coupon code: wait a little, then fail.
          if (!notFreeSince) notFreeSince = Date.now();
          if (Date.now() - notFreeSince >= NOT_FREE_GRACE_MS) {
            await failCheckout('Checkout total is not 0 or Free. Checkout total: ' + readablePrice(total), 'notfree');
            return;
          }
          noteWait('for a 0 or Free checkout total. Checkout total: ' + readablePrice(total));
          await sleep(POLL_MS);
          continue;
        }

        if (Date.now() - t0 >= CONTROLS_TIMEOUT_MS) {
          await failCheckout('The checkout total did not appear.');
          return;
        }
        noteWait('for the checkout total.');
        await sleep(POLL_MS);
        continue;
      }

      // Retry only with a current, visible, settled Free total.
      if (!total || !isStrictlyFree(total)) {
        if (total && !isStrictlyFree(total)) {
          await failCheckout('Checkout total is not Free anymore. Checkout total: ' + readablePrice(total), 'notfree');
          return;
        }
        noteWait('for the checkout total to appear again.');
        await sleep(POLL_MS);
        continue;
      }
      if (state !== 'settled') {
        noteWait('for the checkout total to stop changing.');
        await sleep(POLL_MS);
        continue;
      }
      if (btn && Date.now() - lastRetry >= BUTTON_RETRY_MS) {
        lastRetry = Date.now();
        log('Clicking "Enroll now" again.');
        btn.click();
      }
      await sleep(POLL_MS);
    }
  }

  async function finishAlreadyEnrolled() {
    log('Already enrolled in this course. Skipping it.');
    clearAttemptState();
    clearCouponState();
    clearSawCart();
    if (queueActive()) {
      await sleep(500);
      queueReturn('enrolled');
      return;
    }
    endRun();
  }

  async function courseFlow() {
    if (attempt === 1 && !runActive()) resetLog();
    log('Script started.');
    if (attempt > 1) log('Attempt ' + attempt + ' of ' + MAX_LINK_ATTEMPTS + '.');
    if (queueActive()) log('Queue item ' + (queueState.idx + 1) + '.');

    const coupon = !!couponCode;
    if (coupon) startRun();
    saveAttemptState();
    const startPath = location.pathname;
    const leftCourse = () => location.pathname !== startPath || !onCoursePage() || isLearnPage();
    const attemptStart = Date.now();
    const boxTracker = makeSettleTracker();

    // 1. Free-course enrollment box: wait for a stable Free price, then enroll directly.
    for (;;) {
      if (onCartPage() || onCheckoutPage()) return route();
      if (leftCourse()) return finishLeave();
      if (findAlreadyEnrolled()) { await finishAlreadyEnrolled(); return; }
      if (udemyLimited()) { await udemyLimitPause(); return; }

      const enrollBox = findEnrollBox();
      const boxPrice = enrollBox ? enrollBox.price : '';
      const state = boxTracker(boxPrice);
      if (enrollBox) {
        if (isStrictlyFree(enrollBox.price)) {
          if (state === 'settled') {
            await waitCartLock();
            startRun();
            markCartOwned();
            log('Price is ' + readablePrice(enrollBox.price) + ' and stable. Clicking "Enroll now".');
            enrollBox.btn.click();
            return waitForEnrollFinish(startPath);
          }
          noteWait('for the Free price to stop changing.');
          await sleep(POLL_MS);
          continue;
        }
        if (state === 'settled' && !coupon) {
          notePaidPrice(enrollBox.price);
          await retryOrGiveUp('Price is not Free. Current price: ' + readablePrice(enrollBox.price));
          return;
        }
      }

      if (coupon) {
        if (findBuyOption() || findAddToCart()) break;
        if (Date.now() - attemptStart >= ATTEMPT_TIMEOUT_MS) {
          await retryOrGiveUp('The "Buy individual course" option did not appear.');
          return;
        }
        noteWait('for the "Buy individual course" option.');
        await sleep(POLL_MS);
        continue;
      }

      if (Date.now() - attemptStart >= ATTEMPT_TIMEOUT_MS) {
        await retryOrGiveUp('The "Enroll now" button or price did not appear.');
        return;
      }
      noteWait('for a Free course "Enroll now" button.');
      await sleep(POLL_MS);
    }

    // 2. Coupon page: choose "Buy individual course" and wait for a stable Free price.
    let selecting = false;
    let selectAt = 0;
    const priceTracker = makeSettleTracker();
    const optionStart = Date.now();

    for (;;) {
      if (onCartPage() || onCheckoutPage()) return route();
      if (leftCourse()) return finishLeave();
      if (findAlreadyEnrolled()) { await finishAlreadyEnrolled(); return; }
      if (udemyLimited()) { await udemyLimitPause(); return; }

      const opt = findBuyOption();
      const addBtn = findAddToCart();

      if (!opt && !addBtn) {
        if (Date.now() - optionStart >= ATTEMPT_TIMEOUT_MS) {
          await retryOrGiveUp('The "Buy individual course" option did not appear.');
          return;
        }
        noteWait('for the "Buy individual course" option.');
        await sleep(POLL_MS);
        continue;
      }

      if (opt && opt.kind === 'radio' && !opt.radio.checked && Date.now() - selectAt > 1000) {
        selectAt = Date.now();
        if (!selecting) { log('Selecting "Buy individual course".'); selecting = true; }
        priceTracker('');
        opt.label.click();
        if (!opt.radio.checked) opt.radio.click();
        await sleep(POLL_MS);
        continue;
      }
      if (opt && opt.kind === 'accordion' && opt.button.getAttribute('aria-expanded') === 'false' && !addBtn && Date.now() - selectAt > 1000) {
        selectAt = Date.now();
        if (!selecting) { log('Opening the purchase options.'); selecting = true; }
        priceTracker('');
        opt.button.click();
        await sleep(POLL_MS);
        continue;
      }

      const priceEl = buyPriceText(opt, addBtn);
      const price = priceEl ? label(priceEl) : '';
      if (!price) {
        priceTracker('');
        if (Date.now() - optionStart >= ATTEMPT_TIMEOUT_MS) {
          await retryOrGiveUp('The course price did not appear.');
          return;
        }
        noteWait('for the Free price.');
        await sleep(POLL_MS);
        continue;
      }

      const state = priceTracker(price);
      if (!isStrictlyFree(price)) {
        notePaidPrice(price);
        if (state === 'settled') {
          if (coupon) {
            if (addBtn) {
              await waitCartLock();
              log('Price is not Free (' + readablePrice(price) + '). Clicking "Add to cart" to apply the coupon code on the cart page.');
              startRun();
              markCartOwned();
              addBtn.click();
              break;
            }
            if (Date.now() - optionStart >= ATTEMPT_TIMEOUT_MS) {
              await retryOrGiveUp('Price is not Free and there is no "Add to cart" button. Current price: ' + readablePrice(price));
              return;
            }
            noteWait('for the "Add to cart" button.');
            await sleep(POLL_MS);
            continue;
          }
          await retryOrGiveUp('Price is not Free. Current price: ' + readablePrice(price));
          return;
        }
        noteWait('for the Free price. Current price: ' + readablePrice(price));
        await sleep(POLL_MS);
        continue;
      }
      if (state !== 'settled') {
        noteWait('for the Free price to stop changing.');
        await sleep(POLL_MS);
        continue;
      }
      if (!addBtn) {
        if (Date.now() - optionStart >= ATTEMPT_TIMEOUT_MS) {
          await retryOrGiveUp('The "Add to cart" button did not appear.');
          return;
        }
        noteWait('for the "Add to cart" button.');
        await sleep(POLL_MS);
        continue;
      }

      await waitCartLock();
      log('Verified a stable Free price (' + readablePrice(price) + '). Clicking "add to cart".');
      startRun();
      markCartOwned();
      addBtn.click();
      break;
    }

    // 3. Wait for the cart page.
    const w0 = Date.now();
    let lastGo = 0;
    for (;;) {
      if (onSuccessPage()) { finishSuccess(); return; }
      if (onCartPage() || onCheckoutPage()) return route();
      if (leftCourse() || isLearnPage()) {
        finishLeave();
        return;
      }
      if (findAlreadyEnrolled()) { await finishAlreadyEnrolled(); return; }
      if (udemyLimited()) { await udemyLimitPause(); return; }
      if (Date.now() - w0 >= CART_TIMEOUT_MS) {
        await failCheckout('The cart page did not open after clicking "Add to cart".');
        return;
      }
      if (Date.now() - lastGo >= GO_TO_CART_RETRY_MS) {
        const go = findButton('go to cart');
        if (go) {
          lastGo = Date.now();
          log('Clicking "Go to cart".');
          go.click();
        }
      }
      noteWait('for the cart page.');
      await sleep(POLL_MS);
    }
  }

  async function main() {
    if (onSuccessPage()) {
      renderBox();
      if (!runActive() && !queueActive()) return;
      finishSuccess();
      return;
    }

    if (onCartPage()) {
      renderBox();
      if (!runActive()) {
        log('Now on the cart page.');
        return;
      }
      await cartFlow();
      return;
    }

    if (onCheckoutPage()) {
      if (!runActive()) return;
      renderBox();
      await checkoutFlow();
      return;
    }

    if (!onCoursePage() || isLearnPage()) {
      renderBox();
      if (queueActive() || runActive()) {
        finishLeave();
        return;
      }
      clearAttemptState();
      clearCouponState();
      clearSawCart();
      endRun();
      return;
    }

    await courseFlow();
  }

  // ---------- StudyBullet link finder ----------
  function isStudybulletPage() {
    return SB_HOST_RE.test(location.hostname);
  }

  function sbLimitText(html, status) {
    if (status === 429 || status === 503) return true;
    if (!html) return false;
    // Only Cloudflare challenge markers count as a limit, not normal course titles.
    const head = html.slice(0, 6000).toLowerCase();
    return /cf-browser-verification|challenge-platform|just a moment|attention required|captcha|verify you are human|checking your browser/.test(head);
  }

  async function sbFetch(url) {
    for (let i = 0; i < 2; i++) {
      try {
        const res = await fetch(url, { credentials: 'include' });
        const text = await res.text();
        if (sbLimitText(text, res.status)) return { text: '', limited: true, status: res.status };
        if (res.ok) return { text: text, limited: false, status: res.status };
        if (res.status === 404) return { text: '', limited: false, status: 404 };
        return { text: '', limited: false, status: res.status };
      } catch (e) {}
      if (i === 0) await sleep(700);
    }
    return { text: '', limited: false, status: 0 };
  }

  function sbLoadScan() {
    try {
      const st = JSON.parse(localStorage.getItem(SB_SCAN_KEY) || 'null');
      if (st && st.phase && st.phase !== 'done') return st;
    } catch (e) {}
    return null;
  }

  function sbSaveScan(st) {
    try {
      if (st) localStorage.setItem(SB_SCAN_KEY, JSON.stringify(st));
      else localStorage.removeItem(SB_SCAN_KEY);
    } catch (e) { noteSaveProblem('the scan progress', e); }
  }

  // ---------- Tabs that work on the queue together ----------
  function sbTabId() {
    let id = '';
    try { id = sessionStorage.getItem(SB_TAB_KEY) || ''; } catch (e) {}
    if (!id) {
      id = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      try { sessionStorage.setItem(SB_TAB_KEY, id); } catch (e) {}
    }
    return id;
  }

  function sbIsWorker() {
    try { return sessionStorage.getItem(SB_WORKER_KEY) === '1'; } catch (e) { return false; }
  }

  // Cross-tab lock for StudyBullet storage changes (queue, claims).
  function sbLoadLock() {
    try {
      const c = JSON.parse(localStorage.getItem(SB_LOCK_KEY) || 'null');
      if (c && c.id) return c;
    } catch (e) {}
    return null;
  }

  const SB_BUSY = {};

  function sbWithLock(fn) {
    const me = sbTabId();
    for (let i = 0; i < 3; i++) {
      const cur = sbLoadLock();
      if (!cur || cur.id === me || Date.now() - (cur.at || 0) > 3000) {
        try { localStorage.setItem(SB_LOCK_KEY, JSON.stringify({ id: me, at: Date.now() })); } catch (e) { return null; }
        const chk = sbLoadLock();
        if (chk && chk.id === me) {
          try { return fn(); } finally {
            const c2 = sbLoadLock();
            if (c2 && c2.id === me) { try { localStorage.removeItem(SB_LOCK_KEY); } catch (e) {} }
          }
        }
      }
    }
    return SB_BUSY;
  }

  function sbLoadClaims() {
    try {
      const c = JSON.parse(localStorage.getItem(SB_CLAIMS_KEY) || '{}');
      if (c && typeof c === 'object') return c;
    } catch (e) {}
    return {};
  }

  function sbSaveClaims(c) {
    try { localStorage.setItem(SB_CLAIMS_KEY, JSON.stringify(c)); } catch (e) { noteSaveProblem('the tab claims', e); }
  }

  function sbClaimFree(id) {
    const c = sbLoadClaims();
    const cl = c[id];
    if (!cl || !cl.id) return true;
    if (cl.id === sbTabId()) return true;
    return Date.now() - (cl.at || 0) >= CLAIM_TTL_MS;
  }

  // Read the latest queue, check that the item is still pending and free, then claim it.
  function sbClaim(id, token) {
    const me = sbTabId();
    const res = sbWithLock(function () {
      const q = sbLoadQueue();
      const item = (q.links || []).find(function (l) { return l && l.id === id; });
      if (!item || item.status !== 'pending') return false;
      const c = sbLoadClaims();
      const cl = c[id];
      if (cl && cl.id && cl.id !== me && Date.now() - (cl.at || 0) < CLAIM_TTL_MS) return false;
      c[id] = { id: me, token: token, at: Date.now() };
      sbSaveClaims(c);
      return true;
    });
    return res === true;
  }

  function sbReleaseClaim(id, token) {
    const me = sbTabId();
    const res = sbWithLock(function () {
      const c = sbLoadClaims();
      const cl = c[id];
      if (cl && cl.id === me && (!token || cl.token === token)) {
        delete c[id];
        sbSaveClaims(c);
        return true;
      }
      return false;
    });
    return res === true;
  }

  function sbOthersActive(exceptId) {
    const c = sbLoadClaims();
    const now = Date.now();
    for (const k of Object.keys(c)) {
      const v = c[k];
      if (!v || !v.id) continue;
      if (v.id === exceptId) continue;
      if (now - v.at < CLAIM_TTL_MS) return true;
    }
    return false;
  }

  function sbClaimableIndex() {
    if (!queueData || !Array.isArray(queueData.links)) return -1;
    for (let i = 0; i < queueData.links.length; i++) {
      const l = queueData.links[i];
      if (!l || l.status !== 'pending' || !l.id) continue;
      if (sbClaimFree(l.id)) return i;
    }
    return -1;
  }

  function sbTabsWanted() {
    try {
      const n = parseInt(localStorage.getItem(SB_TABS_KEY) || String(SB_DEFAULT_TABS), 10);
      if (Number.isInteger(n)) return Math.max(1, Math.min(SB_MAX_TABS, n));
    } catch (e) {}
    return SB_DEFAULT_TABS;
  }

  // ---------- Audit ----------
  function sbPriceText(num, cur) {
    const n = isFinite(num) ? num : 0;
    const s = n.toFixed(2).replace(/\.00$/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return ((cur || '') ? (cur + ' ') : '') + s;
  }

  function sbAuditLines() {
    const links = queueData && Array.isArray(queueData.links) ? queueData.links : [];
    const done = links.filter(function (l) { return l.status === 'done'; });
    const fresh = done.filter(function (l) { return l.note !== 'already enrolled'; });
    const skipped = links.filter(function (l) { return l.status === 'skipped'; });
    const errors = links.filter(function (l) { return l.status === 'error'; });
    const byCur = new Map();
    let priced = 0;
    for (const l of fresh) {
      if (!l.paidPrice) continue;
      const p = parsePriceNumber(l.paidPrice);
      if (!(p > 0)) continue;
      const cur = priceCurrency(l.paidPrice);
      byCur.set(cur, (byCur.get(cur) || 0) + p);
      priced++;
    }
    const groups = Array.from(byCur.entries());
    const out = [];
    out.push('AUDIT: ' + done.length + ' course' + (done.length === 1 ? '' : 's') + ' enrolled for free through the script (' + fresh.length + ' new, ' + (done.length - fresh.length) + ' already enrolled before).');
    if (priced) {
      const parts = groups.map(function (g) { return sbPriceText(g[1], g[0]); });
      out.push('Original price of the ' + priced + ' newly enrolled course' + (priced === 1 ? '' : 's') + ': ' + parts.join(', ') + '. You saved ' + parts.join(', ') + ' with the script.');
    } else if (fresh.length) {
      out.push('The original paid price was not shown for these free courses, so the saved amount is not counted.');
    }
    if (skipped.length || errors.length) {
      out.push('Not enrolled: ' + skipped.length + ' not free, ' + errors.length + ' error' + (errors.length === 1 ? '' : 's') + '.');
    }
    if (fresh.length) out.push('Congratulations! You got ' + fresh.length + ' Udemy course' + (fresh.length === 1 ? '' : 's') + ' for free.');
    return out;
  }

  function sbThanksLines() {
    const out = ['Like the script? Please star the repo: ' + REPO_URL];
    out.push('Feedback and ideas are welcome in the repo issues.');
    if (DONATE_URL) out.push('Coffee / donation: ' + DONATE_URL);
    return out;
  }

  function sbShowAudit(reason) {
    const linesOut = sbAuditLines();
    log(reason || 'Audit:');
    for (const l of linesOut) log(l);
    for (const l of sbThanksLines()) log(l);
    try { localStorage.setItem(SB_AUDIT_KEY, JSON.stringify({ at: Date.now(), lines: linesOut })); } catch (e) {}
    return linesOut[0];
  }

  function sbParseListing(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const out = new Map();
    for (const art of doc.querySelectorAll('article')) {
      const a = art.querySelector('h2 a[href]') || art.querySelector('a.thumbnail-link[href]') || art.querySelector('a[rel="bookmark"][href]');
      if (!a) continue;
      let u;
      try { u = new URL(a.getAttribute('href') || '', 'https://studybullet.com/'); } catch (e) { continue; }
      if (!SB_HOST_RE.test(u.hostname)) continue;
      if (!/^\/course\/[^/]+\/?$/.test(u.pathname)) continue;
      const key = u.origin + u.pathname;
      if (out.has(key)) continue;
      const title = label(art.querySelector('h2 a') || art.querySelector('h2') || a);
      out.set(key, { url: key, title: title });
    }
    return Array.from(out.values());
  }

  function sbParseUdemy(html, courseUrl) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const best = new Map();
    for (const a of doc.querySelectorAll('a[href]')) {
      const raw = a.getAttribute('href') || '';
      if (!/udemy\.com\/course\//i.test(raw)) continue;
      let u;
      try { u = new URL(raw, courseUrl); } catch (e) { continue; }
      if (!/^https?:$/.test(u.protocol)) continue;
      if (!/(^|\.)udemy\.com$/i.test(u.hostname)) continue;
      if (!/^\/course\/[^/]+/.test(u.pathname)) continue;
      const coupon = (u.searchParams.get('couponCode') || '').trim();
      const enroll = a.classList.contains('enroll_btn') || /enroll/i.test(label(a));
      const prio = (coupon ? 0 : 2) + (enroll ? 0 : 1);
      const slug = u.pathname.replace(/\/+$/, '').toLowerCase();
      // Keep the coupon in the identity so alternate coupons are not dropped.
      const key = slug + (coupon ? '?c=' + coupon.toLowerCase() : '');
      u.hash = '';
      const prev = best.get(key);
      if (prev && prev.prio <= prio) continue;
      best.set(key, { slug: key, url: u.href, coupon: !!coupon, prio: prio });
    }
    return Array.from(best.values());
  }

  function sbLoadQueue() {
    try {
      const raw = localStorage.getItem(SB_QUEUE_KEY);
      if (!raw) return { links: [], gen: 0 };
      const q = JSON.parse(raw);
      if (q && Array.isArray(q.links)) {
        if (!Number.isInteger(q.gen)) q.gen = 0;
        for (const l of q.links) {
          if (l && l.url && !l.id) l.id = sbKeyHash(sbItemKey(l));
        }
        return q;
      }
      log('PROBLEM: Saved queue ' + SB_QUEUE_KEY + ' has a bad shape. Starting with an empty queue.');
    } catch (e) {
      try { localStorage.setItem(SB_QUEUE_CORRUPT_KEY, localStorage.getItem(SB_QUEUE_KEY) || ''); } catch (e2) {}
      log('PROBLEM: Could not read the saved queue ' + SB_QUEUE_KEY + ': ' + (e && e.message ? e.message : String(e)) + '. Starting with an empty queue. The old value is kept in ' + SB_QUEUE_CORRUPT_KEY + '.');
    }
    return { links: [], gen: 0 };
  }

  function sbSaveQueue() {
    try { localStorage.setItem(SB_QUEUE_KEY, JSON.stringify(queueData)); } catch (e) { noteSaveProblem('the queue', e); }
  }

  function sbRunning() {
    try { return localStorage.getItem(SB_RUN_KEY) === '1'; } catch (e) { return false; }
  }

  function sbSetRunning(on) {
    try {
      if (on) localStorage.setItem(SB_RUN_KEY, '1');
      else localStorage.removeItem(SB_RUN_KEY);
    } catch (e) {}
  }

  function sbSetStatus(text) {
    if (statusEl) statusEl.textContent = text;
  }

  function sbItemKey(item) {
    try {
      const u = new URL(item.url);
      const coupon = (u.searchParams.get('couponCode') || '').trim().toLowerCase();
      return u.origin + u.pathname.replace(/\/+$/, '').toLowerCase() + (coupon ? '?c=' + coupon : '');
    } catch (e) {
      return String((item && item.url) || '');
    }
  }

  function sbPendingIndex() {
    if (!queueData || !Array.isArray(queueData.links)) return -1;
    for (let i = 0; i < queueData.links.length; i++) {
      if (queueData.links[i].status === 'pending') return i;
    }
    return -1;
  }

  function sbAutoRetryOn() {
    try { return localStorage.getItem(SB_AUTORETRY_KEY) === '1'; } catch (e) { return false; }
  }

  function sbFailedCount() {
    const links = queueData && queueData.links ? queueData.links : [];
    return links.filter(function (l) { return l.status === 'skipped' || l.status === 'error'; }).length;
  }

  function sbResetFailed() {
    const links = queueData && queueData.links ? queueData.links : [];
    for (const it of links) {
      if (it.status === 'skipped' || it.status === 'error') {
        it.status = 'pending';
        it.note = '';
        it.retries = (it.retries || 0) + 1;
      }
    }
    sbSaveQueue();
  }

  function sbSummaryText() {
    const links = queueData && queueData.links ? queueData.links : [];
    if (!links.length) return 'No Udemy links in the queue.';
    const count = function (st) { return links.filter(function (l) { return l.status === st; }).length; };
    return 'Queue: ' + links.length + ' links. Enrolled ' + count('done') + ', skipped ' + count('skipped') + ', errors ' + count('error') + ', pending ' + count('pending') + '.';
  }

  function sbGo(idx) {
    const links = queueData && queueData.links ? queueData.links : [];
    if (idx < 0 || idx >= links.length) return;
    const item = links[idx];
    let u;
    try { u = new URL(item.url); } catch (e) {
      item.status = 'error';
      item.note = 'bad url';
      sbSaveQueue();
      sbRender();
      return;
    }
    const itemId = item.id || sbKeyHash(sbItemKey(item));
    item.id = itemId;
    if (!HAS_GM) {
      log('PROBLEM: Tampermonkey storage is not available. Queue links cannot start safely.');
      sbSetStatus('Tampermonkey storage is not available.');
      sbRender();
      return;
    }
    const token = makeToken();
    if (!sbClaim(itemId, token)) {
      log('Another tab is handling this link now. Waiting.');
      setTimeout(function () { sbContinue(); }, 700);
      return;
    }
    queueData = sbLoadQueue();
    const freshItem = (queueData.links || []).find(function (l) { return l && l.id === itemId; }) || item;
    const returnUrl = location.origin + location.pathname + location.search;
    const courseUrl = u.origin + u.pathname + u.search;
    const gen = queueData.gen || 0;
    const slugM = u.pathname.match(/^\/course\/([^/]+)/i);
    const slug = slugM ? slugM[1].toLowerCase() : '';
    gmSet(SB_DISPATCH_GM_KEY, JSON.stringify({
      token: token, at: Date.now(), idx: idx, id: itemId,
      title: freshItem.title || '', gen: gen, returnUrl: returnUrl,
      courseUrl: courseUrl, slug: slug
    }));
    const params = new URLSearchParams();
    params.set('aeq', '1');
    params.set('i', String(idx));
    params.set('id', itemId);
    params.set('k', token);
    params.set('g', String(gen));
    params.set('r', returnUrl);
    u.hash = params.toString();
    sbSetStatus('Opening Udemy course ' + (idx + 1) + ' of ' + links.length + ': ' + item.title);
    log('Opening Udemy course ' + (idx + 1) + ' of ' + links.length + ': ' + item.url);
    location.href = u.href;
  }

  function sbContinue() {
    if (scanning) return;
    queueData = sbLoadQueue();
    if (!sbRunning()) {
      queueData = sbLoadQueue();
      if (sbIsWorker() && sbPendingIndex() === -1) {
        log('This worker tab is no longer needed. Closing it.');
        try { window.close(); } catch (e) {}
      }
      return;
    }
    const cool = udCooldownLeft();
    if (cool > 0) {
      const waitS = Math.ceil(cool / 1000);
      sbSetStatus('Udemy limit pause. Resuming the queue in ' + waitS + 's...');
      setTimeout(function () { sbContinue(); }, Math.min(cool + 200, 5000));
      return;
    }
    const me = sbTabId();
    const idx = sbClaimableIndex();
    if (idx === -1) {
      if (sbPendingIndex() !== -1) {
        sbSetStatus('Waiting for the other tab(s) to finish their links...');
        setTimeout(function () { sbContinue(); }, 1500);
        return;
      }
      const failed = sbFailedCount();
      if (failed && !(queueData && queueData.autoRetried) && sbAutoRetryOn()) {
        queueData.autoRetried = true;
        sbSaveQueue();
        sbResetFailed();
        log(failed + ' link' + (failed === 1 ? '' : 's') + ' did not succeed. Auto-retry is on. Retrying only ' + (failed === 1 ? 'it' : 'them') + ' now.');
        const next = sbClaimableIndex();
        if (next !== -1) { sbGo(next); return; }
      }
      sbSetRunning(false);
      const summary = sbSummaryText();
      log('Queue finished. ' + summary);
      sbShowAudit('Run audit:');
      const removed = !sbOthersActive(me) ? sbPruneDoneQueue() : 0;
      if (removed) log('Removed ' + removed + ' finished link' + (removed === 1 ? '' : 's') + ' from the saved queue to keep storage small. They stay in the small "already enrolled" memory.');
      if (failed) {
        log(failed + ' link' + (failed === 1 ? '' : 's') + ' did not succeed. Press Start again to retry only ' + (failed === 1 ? 'it' : 'them') + ' (retry run).');
        sbSetStatus('Queue finished. ' + summary + ' Press Start to retry the ' + failed + ' failed link' + (failed === 1 ? '' : 's') + '.');
      } else {
        sbSetStatus('Queue finished. ' + summary);
      }
      if (sbIsWorker()) {
        log('This tab finished its work. Closing it.');
        try { window.close(); } catch (e) {}
      }
      sbRender();
      return;
    }
    sbGo(idx);
  }

  function sbParseReturnHash() {
    const raw = (location.hash || '').replace(/^#/, '');
    if (!raw) return null;
    const m = raw.match(/^aer=([^&:]+):(done|enrolled|notfree|error)(?:&(.*))?$/);
    if (!m) return null;
    const p = new URLSearchParams(m[3] || '');
    return { id: decodeURIComponent(m[1]), res: m[2], token: p.get('k') || '', gen: Number(p.get('g') || 0), price: p.get('p') || '' };
  }

  function sbHandleHash() {
    const h = sbParseReturnHash();
    if (!h) return false;
    const me = sbTabId();
    let item = null;
    const ok = sbWithLock(function () {
      const q = sbLoadQueue();
      if ((q.gen || 0) !== h.gen) return false;
      const claimsNow = sbLoadClaims();
      const cl = claimsNow[h.id];
      if (!h.token || !cl || cl.id !== me || cl.token !== h.token) return false;
      const it = (q.links || []).find(function (l) { return l && l.id === h.id; });
      if (!it) return false;
      if (h.res === 'done') {
        it.status = 'done';
        it.note = 'enrolled';
        if (h.price) it.paidPrice = h.price;
      } else if (h.res === 'enrolled') {
        it.status = 'done';
        it.note = 'already enrolled';
      } else if (h.res === 'notfree') {
        it.status = 'skipped';
        it.note = 'not free';
        if (h.price) it.paidPrice = h.price;
      } else {
        it.status = 'error';
        it.note = 'error';
        if (h.price) it.paidPrice = h.price;
      }
      delete claimsNow[h.id];
      queueData = q;
      sbSaveQueue();
      sbSaveClaims(claimsNow);
      item = it;
      return true;
    });
    if (ok === SB_BUSY) {
      // Another tab holds the short lock. Reload with the hash intact to try again.
      sbHashBusy = true;
      setTimeout(function () { try { location.reload(); } catch (e) {} }, 400);
      return true;
    }
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    if (ok !== true) {
      queueData = sbLoadQueue();
      log('PROBLEM: Ignored a queue result that did not match this tab and the active run.');
      return true;
    }
    if (h.res === 'done') {
      sbMarkDone(sbItemKey(item), 'e');
      log('Enrolled: ' + item.title + (h.price ? ' (was ' + h.price + ')' : ''));
    } else if (h.res === 'enrolled') {
      sbMarkDone(sbItemKey(item), 'a');
      log('Already enrolled: ' + item.title);
    } else if (h.res === 'notfree') {
      log('Skipped (not free): ' + item.title);
    } else {
      log('Error: ' + item.title);
    }
    return true;
  }

  function sbHandleLimitHash() {
    const raw = (location.hash || '').replace(/^#/, '');
    if (!/^aeb=/.test(raw)) return false;
    const p = new URLSearchParams(raw);
    const id = p.get('aeb') || '';
    const token = p.get('k') || '';
    const gen = Number(p.get('g') || 0);
    const me = sbTabId();
    let item = null;
    const ok = sbWithLock(function () {
      const q = sbLoadQueue();
      if ((q.gen || 0) !== gen) return false;
      const claimsNow = sbLoadClaims();
      const cl = claimsNow[id];
      if (!id || !token || !cl || cl.id !== me || cl.token !== token) return false;
      const it = (q.links || []).find(function (l) { return l && l.id === id; });
      if (!it) return false;
      it.status = 'pending';
      it.note = 'paused (Udemy limit)';
      delete claimsNow[id];
      queueData = q;
      sbSaveQueue();
      sbSaveClaims(claimsNow);
      item = it;
      return true;
    });
    if (ok === SB_BUSY) {
      sbHashBusy = true;
      setTimeout(function () { try { location.reload(); } catch (e) {} }, 400);
      return true;
    }
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    if (ok !== true) {
      queueData = sbLoadQueue();
      log('PROBLEM: Ignored an Udemy limit return that did not match this tab and the active run.');
      return true;
    }
    log('Udemy limited requests on link "' + (item.title || item.url) + '". It stays pending and will run again.');
    return true;
  }

  async function sbAfterLimitReturn() {
    if (!sbRunning()) {
      log('Queue is paused. The limited link stays pending.');
      sbSetStatus('Paused. Press Start to continue.');
      sbRender();
      return;
    }
    const st = sbLoadScan();
    if (st) {
      const waitS = Math.round(UD_LIMIT_BACKOFF_MS / 1000);
      scanning = true;
      log('Waiting ' + waitS + ' seconds, then continuing the StudyBullet scan (Udemy was limiting requests).');
      sbSetStatus('Udemy limit pause. Continuing the StudyBullet scan in ' + waitS + 's...');
      sbRender();
      await sleep(UD_LIMIT_BACKOFF_MS);
      scanning = false;
      if (!sbRunning()) {
        sbSetStatus('Paused. Press Start to continue.');
        sbRender();
        return;
      }
      await sbScan(true);
      return;
    }
    const left = udCooldownLeft();
    const waitMs = Math.max(left, 1000);
    const waitU = Math.round(waitMs / 1000);
    log('Waiting ' + waitU + ' seconds, then resuming the queue (Udemy was limiting requests).');
    sbSetStatus('Udemy limit pause. Resuming the queue in ' + waitU + 's...');
    sbRender();
    await sleep(waitMs);
    clearUdCooldown();
    if (!sbRunning()) {
      sbSetStatus('Paused. Press Start to continue.');
      sbRender();
      return;
    }
    queueData = sbLoadQueue();
    if (sbPendingIndex() !== -1) sbContinue();
  }

  function mkButton(text) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.style.cssText = 'background:#222;color:#eee;border:1px solid #555;border-radius:4px;padding:3px 8px;cursor:pointer;font:12px/1.2 Consolas,Menlo,monospace;';
    return b;
  }

  function ensureStudyPanel() {
    if (box && document.body.contains(box)) return;
    box = document.createElement('div');
    box.id = 'auto-enroller-box';
    box.style.cssText = 'position:fixed;right:12px;bottom:12px;z-index:2147483647;width:460px;max-width:calc(100vw - 24px);background:#111;color:#eee;border:1px solid #444;border-radius:8px;box-shadow:0 4px 16px rgba(0,0,0,.55);font:12px/1.45 Consolas,Menlo,monospace;padding:8px;';

    const title = document.createElement('div');
    title.textContent = 'Auto-Enroller — StudyBullet';
    title.style.cssText = 'font-weight:bold;margin-bottom:6px;color:#9fe870;';

    fromInput = document.createElement('input');
    fromInput.type = 'number';
    fromInput.min = '1';
    fromInput.max = '200';
    fromInput.value = '1';
    fromInput.style.cssText = 'width:48px;background:#222;color:#eee;border:1px solid #555;border-radius:4px;padding:2px 4px;font:12px Consolas,Menlo,monospace;';

    toInput = document.createElement('input');
    toInput.type = 'number';
    toInput.min = '1';
    toInput.max = '200';
    toInput.value = '10';
    toInput.style.cssText = fromInput.style.cssText;

    const pageRow = document.createElement('div');
    pageRow.style.cssText = 'display:flex;align-items:center;gap:4px;margin-bottom:4px;';
    pageRow.appendChild(document.createTextNode('Pages'));
    pageRow.appendChild(fromInput);
    pageRow.appendChild(document.createTextNode('to'));
    pageRow.appendChild(toInput);

    findBtn = mkButton('Find links');
    startBtn = mkButton('Start');
    pauseBtn = mkButton('Pause');
    clearBtn = mkButton('Clear');

    const btnRow = document.createElement('div');
    btnRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px;';
    btnRow.appendChild(findBtn);
    btnRow.appendChild(startBtn);
    btnRow.appendChild(pauseBtn);
    btnRow.appendChild(clearBtn);

    const retryRow = document.createElement('label');
    retryRow.style.cssText = 'display:flex;align-items:center;gap:4px;margin-bottom:4px;cursor:pointer;';
    autoRetryBox = document.createElement('input');
    autoRetryBox.type = 'checkbox';
    autoRetryBox.checked = sbAutoRetryOn();
    autoRetryBox.style.cssText = 'margin:0;';
    retryRow.appendChild(autoRetryBox);
    retryRow.appendChild(document.createTextNode('Retry failed links at the end of the run'));
    autoRetryBox.addEventListener('change', function () {
      try {
        if (autoRetryBox.checked) localStorage.setItem(SB_AUTORETRY_KEY, '1');
        else localStorage.removeItem(SB_AUTORETRY_KEY);
      } catch (e) {}
      log(autoRetryBox.checked ? 'Auto-retry of failed links is on.' : 'Auto-retry of failed links is off. Failed links stay for the next Start.');
    });

    const tabsRow = document.createElement('label');
    tabsRow.style.cssText = 'display:flex;align-items:center;gap:4px;margin-bottom:4px;cursor:pointer;';
    tabsInput = document.createElement('input');
    tabsInput.type = 'number';
    tabsInput.min = '1';
    tabsInput.max = String(SB_MAX_TABS);
    tabsInput.value = String(sbTabsWanted());
    tabsInput.style.cssText = 'width:44px;background:#222;color:#eee;border:1px solid #555;border-radius:4px;padding:2px 4px;font:12px Consolas,Menlo,monospace;';
    tabsInput.addEventListener('change', function () {
      let n = parseInt(tabsInput.value, 10);
      if (!Number.isInteger(n) || n < 1) n = 1;
      if (n > SB_MAX_TABS) n = SB_MAX_TABS;
      tabsInput.value = String(n);
      try { localStorage.setItem(SB_TABS_KEY, String(n)); } catch (e) {}
      log('Tabs for the next run: ' + n + '.');
    });
    tabsRow.appendChild(document.createTextNode('Tabs to use at the same time'));
    tabsRow.appendChild(tabsInput);

    statusEl = document.createElement('div');
    statusEl.style.cssText = 'margin-bottom:4px;color:#9fe870;';

    listEl = document.createElement('div');
    listEl.style.cssText = 'max-height:150px;overflow:auto;margin-bottom:6px;';

    pre = document.createElement('pre');
    pre.style.cssText = 'margin:0;white-space:pre-wrap;word-break:break-word;max-height:130px;overflow:auto;';

    const speedNote = document.createElement('div');
    speedNote.textContent = 'Fast mode is on. To change speed (StudyBullet page gap ' + (SB_FETCH_GAP_MS / 1000) + 's, limit waits, tabs), edit the SPEED SETTINGS at the top of the script.';
    speedNote.style.cssText = 'margin-bottom:4px;color:#e8c46b;font-size:11px;';

    box.appendChild(title);
    box.appendChild(speedNote);
    box.appendChild(pageRow);
    box.appendChild(retryRow);
    box.appendChild(tabsRow);
    box.appendChild(btnRow);
    box.appendChild(statusEl);
    box.appendChild(listEl);
    box.appendChild(pre);
    document.body.appendChild(box);

    findBtn.addEventListener('click', function () { sbScan(!!sbLoadScan()); });
    startBtn.addEventListener('click', function () {
      if (scanning) return;
      if (!queueData || !queueData.links || !queueData.links.length) {
        log('PROBLEM: No Udemy links yet. Press "Find links" first.');
        return;
      }
      if (sbPendingIndex() === -1) {
        const failed = sbFailedCount();
        if (!failed) {
          log('PROBLEM: No pending Udemy links. Press "Find links" to scan again.');
          sbRender();
          return;
        }
        if (queueData) queueData.autoRetried = false;
        sbResetFailed();
        log('Retry run: retrying only the ' + failed + ' link' + (failed === 1 ? '' : 's') + ' that did not succeed.');
      }
      sbSetRunning(true);
      const nTabs = sbTabsWanted();
      for (let t = 1; t < nTabs; t++) {
        try { window.open(location.origin + location.pathname + location.search + '#aew=1', '_blank'); } catch (e) {}
      }
      if (nTabs > 1) log('Opened ' + (nTabs - 1) + ' extra tab' + (nTabs - 1 === 1 ? '' : 's') + ' to work on the queue together.');
      log('Starting queue.');
      sbContinue();
    });
    pauseBtn.addEventListener('click', function () {
      sbSetRunning(false);
      log('Queue paused.');
      if (queueData && queueData.links && queueData.links.length) sbShowAudit('Progress audit:');
      sbSetStatus('Paused. Press Start to continue.');
      sbRender();
    });
    clearBtn.addEventListener('click', function () {
      sbSetRunning(false);
      const oldGen = (queueData && queueData.gen) || 0;
      queueData = { links: [], gen: oldGen + 1 };
      sbSaveQueue();
      sbSaveScan(null);
      sbSaveClaims({});
      clearUdCooldown();
      try { localStorage.setItem(SB_ABORT_KEY, String(Date.now())); } catch (e) {}
      log('Queue cleared. Pending links and scan progress are gone. The enrolled history and the last audit are kept.');
      sbSetStatus('Queue cleared.');
      sbRender();
    });
  }

  function sbRender() {
    if (!box) return;
    if (findBtn) {
      findBtn.disabled = scanning;
      findBtn.textContent = scanning ? 'Finding...' : 'Find links';
    }
    if (startBtn) startBtn.disabled = scanning || (sbPendingIndex() === -1 && sbFailedCount() === 0);
    if (pauseBtn) pauseBtn.disabled = !sbRunning();
    if (scanning) { renderBox(); return; }
    if (!listEl) return;
    listEl.textContent = '';
    const links = queueData && queueData.links ? queueData.links : [];
    links.forEach(function (item, i) {
      const row = document.createElement('div');
      row.style.cssText = 'padding:2px 0;border-top:1px solid #333;display:flex;gap:6px;align-items:baseline;';
      const status = item.status || 'pending';
      const mark = document.createElement('span');
      mark.textContent = status === 'pending' ? '•' : status === 'done' ? '✓' : status === 'skipped' ? '–' : '!';
      mark.style.cssText = 'width:10px;flex:none;color:' + (status === 'done' ? '#9fe870' : status === 'skipped' ? '#e8c46b' : status === 'error' ? '#ff7b72' : '#aaa') + ';';
      const a = document.createElement('a');
      a.href = item.url;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = (i + 1) + '. ' + (item.title || item.url);
      a.style.cssText = 'color:#9fd0ff;text-decoration:none;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
      a.title = item.url + (item.coupon ? ' (with coupon)' : ' (no coupon)');
      row.appendChild(mark);
      row.appendChild(a);
      if (item.coupon) {
        const badge = document.createElement('span');
        badge.textContent = 'coupon';
        badge.style.cssText = 'color:#c9a7ff;flex:none;';
        row.appendChild(badge);
      }
      listEl.appendChild(row);
    });
    renderBox();
  }

  function sbKeyHash(key) {
    let h = 5381;
    for (let i = 0; i < key.length; i++) h = ((h << 5) + h + key.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }

  function sbLoadDone() {
    try {
      const d = JSON.parse(localStorage.getItem(SB_DONE_KEY) || '{}');
      if (d && typeof d === 'object') return d;
    } catch (e) {}
    return {};
  }

  function sbSaveDone(d) {
    try { localStorage.setItem(SB_DONE_KEY, JSON.stringify(d)); } catch (e) { noteSaveProblem('the already enrolled memory', e); }
  }

  // Small memory of finished links: hash of the link -> code (e = enrolled, a = already enrolled).
  function sbMarkDone(key, code) {
    const d = sbLoadDone();
    d[sbKeyHash(key)] = code || 'e';
    sbSaveDone(d);
  }

  function sbLoadRecent() {
    try {
      const v = JSON.parse(localStorage.getItem(SB_RECENT_KEY) || '[]');
      if (Array.isArray(v)) return { from: 0, to: 0, hashes: v.filter(function (x) { return typeof x === 'string'; }) };
      if (v && Array.isArray(v.hashes)) {
        return {
          from: Number(v.from) || 0,
          to: Number(v.to) || 0,
          hashes: v.hashes.filter(function (x) { return typeof x === 'string'; })
        };
      }
    } catch (e) {}
    return { from: 0, to: 0, hashes: [] };
  }

  function sbAbortMark() {
    try { return localStorage.getItem(SB_ABORT_KEY) || ''; } catch (e) { return ''; }
  }

  function sbHoldScanLock() {
    const me = sbTabId();
    try {
      const cur = JSON.parse(localStorage.getItem(SB_SCAN_LOCK_KEY) || 'null');
      if (cur && cur.id && cur.id !== me && Date.now() - (cur.at || 0) < SCAN_LOCK_TTL_MS) return false;
      localStorage.setItem(SB_SCAN_LOCK_KEY, JSON.stringify({ id: me, at: Date.now() }));
      const chk = JSON.parse(localStorage.getItem(SB_SCAN_LOCK_KEY) || 'null');
      return !!chk && chk.id === me;
    } catch (e) { return false; }
  }

  function sbReleaseScanLock() {
    try {
      const cur = JSON.parse(localStorage.getItem(SB_SCAN_LOCK_KEY) || 'null');
      if (cur && cur.id === sbTabId()) localStorage.removeItem(SB_SCAN_LOCK_KEY);
    } catch (e) {}
  }

  function sbSaveRecent(list) {
    try { localStorage.setItem(SB_RECENT_KEY, JSON.stringify(list)); } catch (e) { noteSaveProblem('the stop marker', e); }
  }

  function sbPruneDoneQueue() {
    if (!queueData || !Array.isArray(queueData.links)) return 0;
    for (const it of queueData.links) {
      if (it && it.url && it.status === 'done') sbMarkDone(sbItemKey(it), it.note === 'already enrolled' ? 'a' : 'e');
    }
    const before = queueData.links.length;
    queueData.links = queueData.links.filter(function (l) { return l.status !== 'done'; });
    const removed = before - queueData.links.length;
    if (removed) {
      sbSaveQueue();
      sbSaveClaims({});
    }
    return removed;
  }

  function sbBuildQueue(found, partial) {
    const doneMap = sbLoadDone();
    let skippedDone = 0;
    found = found.filter(function (f) {
      if (doneMap[sbKeyHash(sbItemKey(f))]) { skippedDone++; return false; }
      return true;
    });
    let kept = 0;
    const sorted = found.slice().sort(function (a, b) {
      return (a.order === undefined ? 1e9 : a.order) - (b.order === undefined ? 1e9 : b.order);
    });
    const prev = queueData && Array.isArray(queueData.links) ? queueData.links : [];
    const oldGen = (queueData && queueData.gen) || 0;
    if (!partial) {
      // Fresh queue: links found by this scan, plus saved pending links that were not found again.
      const foundKeys = new Set(sorted.map(function (f) { return sbItemKey(f); }));
      const pendingKept = prev.filter(function (l) {
        return l && l.url && l.status === 'pending' && !foundKeys.has(sbItemKey(l));
      });
      for (const it of prev) {
        if (it && it.url && it.status === 'done') sbMarkDone(sbItemKey(it), it.note === 'already enrolled' ? 'a' : 'e');
      }
      const links = sorted.map(function (f) {
        const k = sbItemKey(f);
        return { id: sbKeyHash(k), url: f.url, title: f.title, source: f.source, coupon: !!f.coupon, status: 'pending', note: '', order: f.order || 0 };
      });
      for (const p of pendingKept) {
        if (!p.id) p.id = sbKeyHash(sbItemKey(p));
        if (links.some(function (l) { return l.id === p.id; })) continue;
        links.push(p);
        kept++;
      }
      queueData = { createdAt: Date.now(), gen: oldGen + 1, autoRetried: false, links: links };
      sbSaveClaims({});
    } else {
      const existing = prev;
      const have = new Set(existing.map(sbItemKey));
      const links = existing.slice();
      for (const f of sorted) {
        const k = sbItemKey(f);
        if (have.has(k)) continue;
        have.add(k);
        links.push({ id: sbKeyHash(k), url: f.url, title: f.title, source: f.source, coupon: !!f.coupon, status: 'pending', note: '', order: f.order || 0 });
      }
      for (const l of links) { if (l && l.url && !l.id) l.id = sbKeyHash(sbItemKey(l)); }
      queueData = { createdAt: (queueData && queueData.createdAt) || Date.now(), gen: oldGen, autoRetried: false, links: links };
    }
    sbSaveQueue();
    return { kept: kept, skippedDone: skippedDone };
  }

  async function sbScan(resume) {
    if (scanning) return;
    let from, to, phase, nextPage, courseList, courseIdx;
    const udemy = new Map();
    const recentStored = sbLoadRecent();
    let recentFound = [];
    let recentMatch = 0;
    let reachedKnown = false;
    let useMarker = false;
    let limitKey = '';
    let limitCount = 0;
    if (resume) {
      const st = sbLoadScan();
      if (!st) {
        resume = false;
      } else {
        from = st.from;
        to = st.to;
        phase = st.phase;
        nextPage = st.nextPage;
        courseList = Array.isArray(st.coursePages) ? st.coursePages : [];
        courseIdx = st.courseIdx || 0;
        for (const e of (st.udemy || [])) udemy.set(e[0], e[1]);
        if (Array.isArray(st.recentFound)) recentFound = st.recentFound;
        limitKey = st.limitKey || '';
        limitCount = st.limitCount || 0;
      }
    }
    if (!resume) {
      from = parseInt(fromInput.value, 10);
      to = parseInt(toInput.value, 10);
      if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > 200) {
        log('PROBLEM: Enter a valid page range, for example 1 to 10.');
        return;
      }
      phase = 'listing';
      nextPage = from;
      courseList = [];
      courseIdx = 0;
      sbSetRunning(false);
    }
    // The stop marker only applies when this scan covers pages inside the saved range
    // and the marker holds the documented number of newest links.
    if (recentStored.hashes.length === SB_RECENT_N && recentStored.from >= 1 && recentStored.to >= to && from >= recentStored.from) {
      useMarker = true;
    }
    if (resume && useMarker && recentFound.length) {
      for (const h of recentFound) {
        if (h === recentStored.hashes[recentMatch]) recentMatch++;
        else if (h === recentStored.hashes[0]) recentMatch = 1;
        else recentMatch = 0;
        if (recentMatch >= SB_RECENT_N) { reachedKnown = true; break; }
      }
    }
    if (!sbHoldScanLock()) {
      log('Another tab is already scanning StudyBullet. This tab waits.');
      return;
    }
    const scanAbort = sbAbortMark();
    const aborted = function () { return sbAbortMark() !== scanAbort; };
    scanning = true;
    if (!resume) resetLog();
    log('Script started.');
    if (resume) log('Continuing the StudyBullet scan (listing page ' + nextPage + ', course page ' + (courseIdx + 1) + ' of ' + courseList.length + ').');
    else log('Reading studybullet pages ' + from + ' to ' + to + '.');
    sbRender();
    let limited = false;
    let failedRead = false;
    try {
      if (phase === 'listing') {
        const have = new Set(courseList.map(function (e) { return e[0]; }));
        for (let p = nextPage; p <= to; p++) {
          if (aborted()) break;
          if (!sbHoldScanLock()) break;
          sbSetStatus('Reading listing page ' + p + ' of ' + to + '...');
          const url = p === 1 ? 'https://studybullet.com/' : 'https://studybullet.com/page/' + p + '/';
          let r = await sbFetch(url);
          if (!r.limited && !r.text && r.status !== 404 && p === 1) r = await sbFetch('https://studybullet.com/page/1/');
          if (r.limited) {
            const k = 'L' + p;
            limitCount = (limitKey === k ? limitCount : 0) + 1;
            limitKey = k;
            if (limitCount >= SB_MAX_LIMIT_TRIES) {
              log('PROBLEM: StudyBullet kept limiting listing page ' + p + '. Skipping it.');
              limitKey = '';
              limitCount = 0;
              nextPage = p + 1;
              continue;
            }
            limited = true;
            nextPage = p;
            break;
          }
          if (!r.text) {
            if (r.status === 404) {
              nextPage = p + 1; // the page does not exist
            } else {
              log('PROBLEM: Could not read listing page ' + p + '. It stays for the next try.');
              failedRead = true;
              nextPage = p;
              break;
            }
          } else {
            for (const f of sbParseListing(r.text)) {
              if (have.has(f.url)) continue;
              have.add(f.url);
              courseList.push([f.url, f.title]);
            }
            limitKey = '';
            limitCount = 0;
            nextPage = p + 1;
          }
          await sleep(SB_FETCH_GAP_MS);
        }
        if (!limited && !failedRead && !aborted()) {
          phase = 'courses';
          courseIdx = 0;
          nextPage = 1;
          log('Found ' + courseList.length + ' course pages.');
        }
      }
      if (!limited && !failedRead && !aborted() && phase === 'courses') {
        for (; courseIdx < courseList.length; courseIdx++) {
          if (aborted()) break;
          if (!sbHoldScanLock()) break;
          const courseUrl = courseList[courseIdx][0];
          const title = courseList[courseIdx][1];
          sbSetStatus('Checking course page ' + (courseIdx + 1) + ' of ' + courseList.length + '...');
          const r = await sbFetch(courseUrl);
          if (r.limited) {
            const k = 'C' + courseIdx;
            limitCount = (limitKey === k ? limitCount : 0) + 1;
            limitKey = k;
            if (limitCount >= SB_MAX_LIMIT_TRIES) {
              log('PROBLEM: StudyBullet kept limiting ' + courseUrl + '. Skipping it.');
              limitKey = '';
              limitCount = 0;
              continue;
            }
            limited = true;
            break;
          }
          if (!r.text) {
            if (r.status === 404) { await sleep(SB_FETCH_GAP_MS); continue; }
            log('PROBLEM: Could not read ' + courseUrl + '. It stays for the next try.');
            failedRead = true;
            break;
          }
          limitKey = '';
          limitCount = 0;
          for (const f of sbParseUdemy(r.text, courseUrl)) {
            const prev = udemy.get(f.slug);
            if (!prev || f.prio < prev.prio) {
              udemy.set(f.slug, {
                url: f.url, coupon: f.coupon, prio: f.prio, title: title || f.slug, source: courseUrl,
                order: prev && prev.order !== undefined ? prev.order : courseIdx
              });
            }
            if (!prev) {
              const h = sbKeyHash('u:' + f.slug);
              recentFound.push(h);
              if (useMarker && !reachedKnown) {
                if (h === recentStored.hashes[recentMatch]) recentMatch++;
                else if (h === recentStored.hashes[0]) recentMatch = 1;
                else recentMatch = 0;
                if (recentMatch >= SB_RECENT_N) reachedKnown = true;
              }
            }
          }
          await sleep(SB_FETCH_GAP_MS);
          if (reachedKnown) {
            courseIdx++;
            log('Reached the ' + SB_RECENT_N + ' newest links saved from the last scan. Stopped the scan here.');
            break;
          }
        }
        if (!limited && !failedRead && !aborted()) phase = 'done';
      }
    } catch (e) {
      log('PROBLEM: ' + (e && e.message ? e.message : String(e)));
    } finally {
      scanning = false;
    }

    if (aborted()) {
      sbReleaseScanLock();
      log('PROBLEM: Scan cancelled by Clear.');
      queueData = sbLoadQueue();
      sbSetStatus(queueData.links.length ? sbSummaryText() : 'Queue cleared.');
      sbRender();
      return;
    }

    const stoppedEarly = limited || failedRead || phase !== 'done';
    if (stoppedEarly) {
      sbSaveScan({
        from: from, to: to, phase: phase, nextPage: nextPage,
        coursePages: courseList, courseIdx: courseIdx,
        udemy: Array.from(udemy.entries()), recentFound: recentFound,
        limitKey: limitKey, limitCount: limitCount, at: Date.now()
      });
    } else {
      sbSaveScan(null);
      if (recentFound.length) {
        sbSaveRecent({ from: from, to: to, hashes: recentFound.slice(0, SB_RECENT_N), at: Date.now() });
        log('Saved the newest ' + Math.min(SB_RECENT_N, recentFound.length) + ' links. The next scan stops when it reaches them again.');
      }
    }
    sbReleaseScanLock();

    const found = Array.from(udemy.values());
    const activeElsewhere = sbOthersActive(sbTabId());
    const partialBuild = stoppedEarly || activeElsewhere;
    if (activeElsewhere) log('Other tabs are working on the queue, so new links are added to the end without reordering.');
    const build = sbBuildQueue(found, partialBuild);
    const kept = build.kept;
    const withCoupon = found.filter(function (f) { return f.coupon; }).length;
    log('Found ' + found.length + ' Udemy links so far (' + withCoupon + ' with coupon, ' + (found.length - withCoupon) + ' without coupon).');
    if (found.length) log('Queue order: newest StudyBullet posts first, so new coupons are processed before older ones.');
    if (build.skippedDone) log('Skipped ' + build.skippedDone + ' link' + (build.skippedDone === 1 ? '' : 's') + ' that the script already enrolled before. They are not in the queue again.');
    if (kept) log('Kept ' + kept + ' link' + (kept === 1 ? '' : 's') + ' from the saved queue. Only pending links will run.');
    const pending = (queueData.links || []).filter(function (l) { return l.status === 'pending'; }).length;

    if (stoppedEarly) {
      if (pending) {
        log((limited ? 'StudyBullet is limiting requests.' : 'The scan stopped early.') + ' Stopped the scan and kept the rest of the pages for later.');
        log('Processing the ' + pending + ' pending Udemy link' + (pending === 1 ? '' : 's') + ' found so far now.');
        sbSetRunning(true);
        sbRender();
        await sleep(800);
        sbContinue();
        return;
      }
      sbSetRunning(false);
      log((limited ? 'StudyBullet is limiting requests.' : 'The scan stopped early.') + ' No Udemy links found so far. Wait a bit, then press "Find links" to continue the scan.');
      sbSetStatus('Scan paused. Wait a bit, then press "Find links" to continue.');
      sbRender();
      return;
    }

    sbSetStatus(found.length ? 'Found ' + found.length + ' Udemy links. Pending ' + pending + '. Press Start.' : 'No Udemy links found.');
    sbRender();
    if (resume && sbRunning() && pending) {
      log('The scan is complete. Resuming the Udemy queue.');
      sbContinue();
    }
  }

  function sbInit() {
    ensureStudyPanel();
    queueData = sbLoadQueue();
    if (/^#aew=1$/.test(location.hash || '')) {
      try {
        sessionStorage.removeItem(SB_TAB_KEY);
        sessionStorage.setItem(SB_WORKER_KEY, '1');
      } catch (e) {}
      try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    }
    if (sbHandleLimitHash()) {
      if (sbHashBusy) { sbRender(); return; }
      sbAfterLimitReturn();
      return;
    }
    const returned = sbHandleHash();
    if (sbHashBusy) { sbRender(); return; }
    if (!returned && !sbRunning()) {
      resetLog();
      log('Ready. Set the page range and press "Find links".');
      log('Fast mode: StudyBullet page gap ' + (SB_FETCH_GAP_MS / 1000) + 's, Udemy check speed ' + POLL_MS + 'ms, default tabs ' + SB_DEFAULT_TABS + '. Edit the SPEED SETTINGS at the top of the script for your use case.');
      const pruned = sbOthersActive(sbTabId()) ? 0 : sbPruneDoneQueue();
      if (pruned) log('Removed ' + pruned + ' finished link' + (pruned === 1 ? '' : 's') + ' from the saved queue to keep storage small.');
      try {
        const a = JSON.parse(localStorage.getItem(SB_AUDIT_KEY) || 'null');
        if (a && Array.isArray(a.lines) && a.lines.length) {
          log('Last audit:');
          for (const l of a.lines) log(l);
          for (const l of sbThanksLines()) log(l);
        }
      } catch (e) {}
    }
    sbSetStatus(queueData.links.length ? sbSummaryText() : (sbRunning() ? 'Starting queue...' : 'Ready. Enter pages and press "Find links".'));
    sbRender();
    if (returned) {
      if (sbRunning()) {
        sbContinue();
      } else {
        sbSetStatus(sbSummaryText());
        sbRender();
      }
      return;
    }
    if (sbRunning()) {
      if (sbPendingIndex() === -1 && !sbOthersActive(sbTabId())) {
        sbSetRunning(false);
        sbSetStatus(sbSummaryText());
        sbRender();
      } else {
        log('Resuming queue.');
        sbContinue();
      }
    }
  }

  function bodyReady() {
    return new Promise(function (resolve) {
      if (document.body) return resolve();
      document.addEventListener('DOMContentLoaded', function () { resolve(); }, { once: true });
    });
  }

  (async function boot() {
    try {
      await bodyReady();
      if (isStudybulletPage()) {
        sbInit();
        return;
      }
      const freshQueue = loadQueueState();
      if (freshQueue) clearCouponState();
      loadCouponState();
      loadAttemptState();
      if (queueState) loadPriceState();
      const cleanup = loadCartCleanup();
      if (cleanup && onCartPage() && cartOwned()) {
        await cleanupFlow(cleanup);
        return;
      }
      if (cleanup) clearCartCleanup();
      if (freshQueue) resetLog();
      await main();
    } catch (e) {
      fail('Unexpected error: ' + (e && e.message ? e.message : String(e)));
    }
  })();
})();
