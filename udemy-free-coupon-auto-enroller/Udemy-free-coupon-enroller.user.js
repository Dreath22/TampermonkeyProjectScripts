// ==UserScript==
// @name         Udemy Free Coupon Auto-Enroller
// @namespace    auto-enroller.udemy
// @version      4.2
// @description  Finds Udemy course links on StudyBullet pages and enrolls in each course only when the price is Free or 0. Keeps a small memory of enrolled links so they never run again, orders the queue newest first, reads the StudyBullet pages first, stops the scan when StudyBullet limits requests to process the links found so far, goes back to finish the scan when Udemy limits requests, can use several browser tabs at the same time, remembers checked links across scans, skips courses that are already enrolled, removes cart items that stay paid, tries each link once per run and retries failed links on the next run, waits for a stable price, applies the coupon code on the cart and checkout pages, and treats /cart/success/ as a finished enrollment.
// @match        https://www.udemy.com/course/*
// @match        https://www.udemy.com/cart
// @match        https://www.udemy.com/cart/*
// @match        https://www.udemy.com/payment/checkout*
// @match        https://studybullet.com/*
// @match        https://www.studybullet.com/*
// @run-at       document-idle
// @grant        none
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
  function readQueueHash() {
    try {
      const raw = (location.hash || '').replace(/^#/, '');
      if (!raw) return null;
      const p = new URLSearchParams(raw);
      if (p.get('aeq') !== '1') return null;
      const idx = Number(p.get('i'));
      if (!Number.isInteger(idx) || idx < 0) return null;
      let returnUrl = 'https://studybullet.com/';
      try {
        const u = new URL(p.get('r') || '');
        if (!SB_HOST_RE.test(u.hostname)) return null;
        returnUrl = u.origin + u.pathname + u.search;
      } catch (e) { return null; }
      return { idx: idx, returnUrl: returnUrl };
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
      if (saved && saved.returnUrl && Number.isInteger(saved.idx)) queueState = saved;
    } catch (e) {}
    return false;
  }

  function queueReturn(result) {
    if (!queueState) return;
    const idx = queueState.idx;
    const base = queueState.returnUrl.split('#')[0];
    clearQueueState();
    clearSawCart();
    endRun();
    location.href = base + '#aer=' + idx + ':' + result + (lastPaidPrice ? '&p=' + encodeURIComponent(lastPaidPrice) : '');
  }

  function notePaidPrice(text) {
    const raw = String(text || '').trim();
    if (!raw || isStrictlyFree(raw)) return;
    const n = parsePriceNumber(raw);
    if (!n) return;
    if (!lastPaidPrice || n > parsePriceNumber(lastPaidPrice)) lastPaidPrice = raw;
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
      const idx = queueState.idx;
      const base = queueState.returnUrl.split('#')[0];
      clearQueueState();
      clearSawCart();
      log('Going back to StudyBullet. The link stays pending.');
      location.href = base + '#aeb=' + idx;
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
    if (/,\d{2}$/.test(clean) && clean.indexOf('.') === -1) clean = clean.replace(/,/g, '.');
    else clean = clean.replace(/,/g, '');
    const n = parseFloat(clean);
    return isFinite(n) ? n : 0;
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
    log('Transaction successful.');
    clearAttemptState();
    clearCouponState();
    if (queueActive()) { queueReturn('done'); return; }
    clearSawCart();
    endRun();
  }

  function finishLeave() {
    if (queueActive()) {
      const done = runActive() && (sawCart() || isLearnPage() || onSuccessPage());
      log(done ? 'Enrollment finished.' : 'PROBLEM: Left the course page before enrollment finished.');
      clearAttemptState();
      clearCouponState();
      queueReturn(done ? 'done' : 'error');
      return;
    }
    if (runActive() && sawCart()) log('Enrollment finished.');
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
        log('Enrollment finished.');
        clearAttemptState();
        clearCouponState();
        if (queueActive()) { queueReturn('done'); return; }
        clearSawCart();
        endRun();
        return;
      }
      await sleep(POLL_MS);
    }
    fail('Clicked "Enroll now" but enrollment did not finish.');
  }

  async function removeCartItems() {
    const t0 = Date.now();
    let lastClick = 0;
    let idleSince = Date.now();
    const findRemove = function (root) {
      for (const b of root.querySelectorAll('button')) {
        if (!isVisible(b)) continue;
        if (/^remove$/i.test(label(b))) return b;
      }
      return null;
    };
    while (Date.now() - t0 < 15000) {
      if (!onCartPage()) return true;
      if (udemyLimited()) return false;
      let btn = null;
      const dialog = document.querySelector('[role="dialog"]');
      if (dialog) btn = findRemove(dialog);
      if (!btn) {
        for (const wrap of document.querySelectorAll('[class*="shopping-item_"]')) {
          btn = findRemove(wrap);
          if (btn) break;
        }
      }
      if (btn) {
        if (Date.now() - lastClick >= 1000) {
          lastClick = Date.now();
          idleSince = Date.now();
          log('Clicking "Remove" to take the course out of the cart.');
          btn.click();
        }
      } else if (Date.now() - idleSince >= 3000) {
        return true;
      }
      await sleep(POLL_MS);
    }
    return false;
  }

  async function removeAndSkip(reason) {
    log('PROBLEM: ' + reason);
    await removeCartItems();
    clearAttemptState();
    clearCouponState();
    clearSawCart();
    endRun();
    if (queueActive()) {
      await sleep(500);
      queueReturn('notfree');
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
    const tracker = makeSettleTracker();

    for (;;) {
      if (onSuccessPage()) { finishSuccess(); return; }
      if (onCheckoutPage()) return checkoutFlow();
      if (!onCartPage()) return finishLeave();
      if (udemyLimited()) { await udemyLimitPause(); return; }

      if (clicked && Date.now() - firstClick >= CHECKOUT_TIMEOUT_MS) {
        fail('The checkout page did not open after clicking "Proceed to Checkout".');
        return;
      }

      const total = cartTotalText();
      const proceed = findButton('proceed to checkout');
      const free = !!total && isStrictlyFree(total);
      const state = total ? tracker(total) : 'none';
      if (total && !free) notePaidPrice(total);

      if (total && !free) {
        if (couponCode && !clicked) {
          const input = findCouponInput();
          if (input) {
            if (couponTries < MAX_COUPON_TRIES) {
              if (!couponLastAt || Date.now() - couponLastAt >= COUPON_RETRY_MS) {
                const submit = findCouponSubmit();
                if (submit) {
                  couponTries++;
                  couponLastAt = Date.now();
                  log('Entering coupon code ' + couponCode + ' and clicking "Apply" on the cart page' + (MAX_COUPON_TRIES > 1 ? ' (try ' + couponTries + ' of ' + MAX_COUPON_TRIES + ')' : '') + '.');
                  setInputValue(input, couponCode);
                  await sleep(150);
                  const submit2 = findCouponSubmit();
                  if (submit2) submit2.click();
                  tracker('');
                  await sleep(POLL_MS);
                  continue;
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
              clicked = true;
              firstClick = Date.now();
              lastClick = firstClick;
              proceed.click();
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
          fail(!proceed ? 'The cart has no "Proceed to Checkout" button.' : 'The cart total did not appear.');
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
    const startPath = location.pathname;
    const t0 = Date.now();
    let notFreeSince = 0;
    let enrollStart = 0;
    let lastRetry = 0;
    let couponTries = 0;
    let couponLastAt = 0;
    let couponToggleAt = 0;
    const tracker = makeSettleTracker();

    for (;;) {
      if (udemyLimited()) { await udemyLimitPause(); return; }
      if (!onCheckoutPage() || location.pathname !== startPath) {
        if (enrollStart) {
          if (onSuccessPage()) {
            finishSuccess();
          } else {
            log('Enrollment finished.');
            clearAttemptState();
            clearCouponState();
            if (queueActive()) { queueReturn('done'); return; }
            clearSawCart();
            endRun();
          }
        } else {
          finishLeave();
        }
        return;
      }

      if (enrollStart && Date.now() - enrollStart >= ENROLL_TIMEOUT_MS) {
        fail('Clicked "Enroll now" but enrollment did not finish.');
        return;
      }

      const total = checkoutTotalText();
      const btn = findButton('enroll now');
      if (total) notePaidPrice(total);

      if (!enrollStart) {
        if (total) {
          const free = isStrictlyFree(total);
          const state = tracker(total);

          if (free) {
            notFreeSince = 0;
            if (state !== 'settled') {
              noteWait('for the checkout total to stop changing.');
            } else if (!btn) {
              if (Date.now() - t0 >= CONTROLS_TIMEOUT_MS) {
                fail('The checkout page has no "Enroll now" button.');
                return;
              }
              noteWait('for the "Enroll now" button.');
            } else {
              log('Checkout total is ' + readablePrice(total) + ' and stable. Clicking "Enroll now".');
              startRun();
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
                  fail('The checkout page has no coupon form.');
                  return;
                } else {
                  noteWait('for the coupon form.');
                }
              } else {
                noteWait('for the coupon form.');
              }
            } else if (couponTries < MAX_COUPON_TRIES) {
              if (!couponLastAt || Date.now() - couponLastAt >= COUPON_RETRY_MS) {
                const submit = findCouponSubmit();
                if (submit) {
                  couponTries++;
                  couponLastAt = Date.now();
                  log('Entering coupon code ' + couponCode + ' and clicking "Apply"' + (MAX_COUPON_TRIES > 1 ? ' (try ' + couponTries + ' of ' + MAX_COUPON_TRIES + ')' : '') + '.');
                  setInputValue(input, couponCode);
                  await sleep(150);
                  const submit2 = findCouponSubmit();
                  if (submit2) submit2.click();
                  tracker('');
                  await sleep(POLL_MS);
                  continue;
                }
                noteWait('for the coupon "Apply" button.');
              } else {
                noteWait('for the coupon to update the checkout total. Total: ' + readablePrice(total));
              }
            } else if (Date.now() - couponLastAt >= NOT_FREE_GRACE_MS) {
              fail('Coupon code "' + couponCode + '" did not make the checkout total Free. Checkout total: ' + readablePrice(total));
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
            fail('Checkout total is not 0 or Free. Checkout total: ' + readablePrice(total));
            return;
          }
          noteWait('for a 0 or Free checkout total. Checkout total: ' + readablePrice(total));
          await sleep(POLL_MS);
          continue;
        }

        if (Date.now() - t0 >= CONTROLS_TIMEOUT_MS) {
          fail('The checkout total did not appear.');
          return;
        }
        noteWait('for the checkout total.');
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
      if (enrollBox) {
        const state = enrollBox.price ? boxTracker(enrollBox.price) : 'none';
        if (isStrictlyFree(enrollBox.price)) {
          if (state === 'settled') {
            startRun();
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
        if (findBuyOption()) break;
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
              log('Price is not Free (' + readablePrice(price) + '). Clicking "Add to cart" to apply the coupon code on the cart page.');
              startRun();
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

      log('Verified a stable Free price (' + readablePrice(price) + '). Clicking "add to cart".');
      startRun();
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
        log('Enrollment finished.');
        clearAttemptState();
        clearCouponState();
        clearSawCart();
        if (queueActive()) { queueReturn('done'); return; }
        endRun();
        return;
      }
      if (findAlreadyEnrolled()) { await finishAlreadyEnrolled(); return; }
      if (udemyLimited()) { await udemyLimitPause(); return; }
      if (Date.now() - w0 >= CART_TIMEOUT_MS) {
        fail('The cart page did not open after clicking "Add to cart".');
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
      if (queueActive()) {
        renderBox();
        log('Enrollment finished.');
        clearAttemptState();
        clearCouponState();
        queueReturn('done');
        return;
      }
      if (runActive() && (sawCart() || isLearnPage())) {
        renderBox();
        log('Enrollment finished.');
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
    const m = html.slice(0, 4000).match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const t = m ? m[1] : '';
    return /too many requests|just a moment|attention required|rate limit|access denied/i.test(t);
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
    } catch (e) {}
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

  function sbLoadClaims() {
    try {
      const c = JSON.parse(localStorage.getItem(SB_CLAIMS_KEY) || '{}');
      if (c && typeof c === 'object') return c;
    } catch (e) {}
    return {};
  }

  function sbSaveClaims(c) {
    try { localStorage.setItem(SB_CLAIMS_KEY, JSON.stringify(c)); } catch (e) {}
  }

  function sbClaim(idx) {
    const id = sbTabId();
    const c = sbLoadClaims();
    c[String(idx)] = { id: id, at: Date.now() };
    sbSaveClaims(c);
  }

  function sbReleaseClaim(idx) {
    const c = sbLoadClaims();
    if (c[String(idx)]) {
      delete c[String(idx)];
      sbSaveClaims(c);
    }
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
    const id = sbTabId();
    const c = sbLoadClaims();
    const now = Date.now();
    for (let i = 0; i < queueData.links.length; i++) {
      if (queueData.links[i].status !== 'pending') continue;
      const cl = c[String(i)];
      if (!cl || cl.id === id || now - cl.at >= CLAIM_TTL_MS) return i;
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
  function sbPriceText(num) {
    const links = queueData && Array.isArray(queueData.links) ? queueData.links : [];
    let sym = '';
    for (const l of links) {
      if (!l.paidPrice) continue;
      const m = String(l.paidPrice).match(/^[^\d\s]*/);
      if (m && m[0]) { sym = m[0]; break; }
    }
    const n = isFinite(num) ? num : 0;
    const s = n.toFixed(2).replace(/\.00$/, '').replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (sym || '') + s;
  }

  function sbAuditLines() {
    const links = queueData && Array.isArray(queueData.links) ? queueData.links : [];
    const done = links.filter(function (l) { return l.status === 'done'; });
    const fresh = done.filter(function (l) { return l.note !== 'already enrolled'; });
    const skipped = links.filter(function (l) { return l.status === 'skipped'; });
    const errors = links.filter(function (l) { return l.status === 'error'; });
    let paid = 0;
    let priced = 0;
    for (const l of fresh) {
      if (!l.paidPrice) continue;
      const p = parsePriceNumber(l.paidPrice);
      if (p > 0) { paid += p; priced++; }
    }
    const out = [];
    out.push('AUDIT: ' + done.length + ' course' + (done.length === 1 ? '' : 's') + ' enrolled for free through the script (' + fresh.length + ' new, ' + (done.length - fresh.length) + ' already enrolled before).');
    if (priced) {
      out.push('Original price of the ' + priced + ' newly enrolled course' + (priced === 1 ? '' : 's') + ': ' + sbPriceText(paid) + '. You saved ' + sbPriceText(paid) + ' with the script.');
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
      const coupon = !!(u.searchParams.get('couponCode') || '').trim();
      const enroll = a.classList.contains('enroll_btn') || /enroll/i.test(label(a));
      const prio = (coupon ? 0 : 2) + (enroll ? 0 : 1);
      const slug = u.pathname.replace(/\/+$/, '').toLowerCase();
      u.hash = '';
      const prev = best.get(slug);
      if (prev && prev.prio <= prio) continue;
      best.set(slug, { slug: slug, url: u.href, coupon: coupon, prio: prio });
    }
    return Array.from(best.values());
  }

  function sbLoadQueue() {
    try {
      const q = JSON.parse(localStorage.getItem(SB_QUEUE_KEY) || 'null');
      if (q && Array.isArray(q.links)) return q;
    } catch (e) {}
    return { links: [] };
  }

  function sbSaveQueue() {
    try { localStorage.setItem(SB_QUEUE_KEY, JSON.stringify(queueData)); } catch (e) {}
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
    const links = queueData.links;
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
    const params = new URLSearchParams();
    params.set('aeq', '1');
    params.set('i', String(idx));
    params.set('r', location.origin + location.pathname + location.search);
    u.hash = params.toString();
    sbClaim(idx);
    sbSetStatus('Opening Udemy course ' + (idx + 1) + ' of ' + links.length + ': ' + item.title);
    log('Opening Udemy course ' + (idx + 1) + ' of ' + links.length + ': ' + item.url);
    location.href = u.href;
  }

  function sbContinue() {
    if (scanning || !sbRunning()) return;
    queueData = sbLoadQueue();
    const me = sbTabId();
    const idx = sbClaimableIndex();
    if (idx === -1) {
      if (sbPendingIndex() !== -1) {
        sbSetStatus('Waiting for the other tab(s) to finish their links...');
        setTimeout(function () { if (sbRunning()) sbContinue(); }, 1500);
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

  function sbHandleHash() {
    const m = (location.hash || '').match(/^#aer=(\d+):(done|enrolled|notfree|error)(?:&p=([^&]*))?$/);
    if (!m) return false;
    const idx = parseInt(m[1], 10);
    const res = m[2];
    let price = '';
    try { price = m[3] ? decodeURIComponent(m[3]) : ''; } catch (e) { price = ''; }
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    queueData = sbLoadQueue();
    sbReleaseClaim(idx);
    const item = queueData && queueData.links ? queueData.links[idx] : null;
    if (item) {
      if (res === 'done') {
        item.status = 'done';
        item.note = 'enrolled';
        if (price) item.paidPrice = price;
        sbMarkDone(sbItemKey(item), 'e');
        log('Enrolled: ' + item.title + (price ? ' (was ' + price + ')' : ''));
      } else if (res === 'enrolled') {
        item.status = 'done';
        item.note = 'already enrolled';
        sbMarkDone(sbItemKey(item), 'a');
        log('Already enrolled: ' + item.title);
      } else if (res === 'notfree') {
        item.status = 'skipped';
        item.note = 'not free';
        if (price) item.paidPrice = price;
        log('Skipped (not free): ' + item.title);
      } else {
        item.status = 'error';
        item.note = 'error';
        if (price) item.paidPrice = price;
        log('Error: ' + item.title);
      }
      sbSaveQueue();
    }
    return true;
  }

  function sbHandleLimitHash() {
    const m = (location.hash || '').match(/^#aeb=(\d+)$/);
    if (!m) return false;
    const idx = parseInt(m[1], 10);
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) {}
    queueData = sbLoadQueue();
    sbReleaseClaim(idx);
    const item = queueData && queueData.links ? queueData.links[idx] : null;
    if (item) {
      item.status = 'pending';
      item.note = 'paused (Udemy limit)';
      sbSaveQueue();
      log('Udemy limited requests on link ' + (idx + 1) + '. It stays pending and will run again.');
    }
    return true;
  }

  async function sbAfterLimitReturn() {
    sbSetRunning(true);
    const st = sbLoadScan();
    if (st) {
      const waitS = Math.round(SB_LIMIT_BACKOFF_MS / 1000);
      scanning = true;
      log('Waiting ' + waitS + ' seconds, then continuing the StudyBullet scan (Udemy was limiting requests).');
      sbSetStatus('Udemy limit pause. Continuing the StudyBullet scan in ' + waitS + 's...');
      sbRender();
      await sleep(SB_LIMIT_BACKOFF_MS);
      scanning = false;
      await sbScan(true);
      return;
    }
    const waitU = Math.round(UD_LIMIT_BACKOFF_MS / 1000);
    log('Waiting ' + waitU + ' seconds, then resuming the queue (Udemy was limiting requests).');
    sbSetStatus('Udemy limit pause. Resuming the queue in ' + waitU + 's...');
    sbRender();
    await sleep(UD_LIMIT_BACKOFF_MS);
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
      queueData = { links: [] };
      sbSaveQueue();
      sbSaveScan(null);
      sbSaveClaims({});
      log('Queue cleared.');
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
    try { localStorage.setItem(SB_DONE_KEY, JSON.stringify(d)); } catch (e) {}
  }

  // Small memory of finished links: hash of the link -> code (e = enrolled, a = already enrolled).
  function sbMarkDone(key, code) {
    const d = sbLoadDone();
    d[sbKeyHash(key)] = code || 'e';
    sbSaveDone(d);
  }

  function sbLoadRecent() {
    try {
      const a = JSON.parse(localStorage.getItem(SB_RECENT_KEY) || '[]');
      if (Array.isArray(a)) return a.filter(function (x) { return typeof x === 'string'; });
    } catch (e) {}
    return [];
  }

  function sbSaveRecent(list) {
    try { localStorage.setItem(SB_RECENT_KEY, JSON.stringify(list.slice(0, SB_RECENT_N))); } catch (e) {}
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
    if (!partial) {
      // Fresh queue: only the links found by this scan. Old failed links are dropped so storage stays small.
      queueData = {
        createdAt: Date.now(),
        autoRetried: false,
        links: sorted.map(function (f) {
          return { url: f.url, title: f.title, source: f.source, coupon: !!f.coupon, status: 'pending', note: '', order: f.order || 0 };
        })
      };
      sbSaveClaims({});
    } else {
      const existing = queueData && Array.isArray(queueData.links) ? queueData.links : [];
      const have = new Set(existing.map(sbItemKey));
      const links = existing.slice();
      for (const f of sorted) {
        const item = { url: f.url, title: f.title, source: f.source, coupon: !!f.coupon, status: 'pending', note: '', order: f.order || 0 };
        const k = sbItemKey(item);
        if (have.has(k)) continue;
        have.add(k);
        links.push(item);
      }
      queueData = { createdAt: (queueData && queueData.createdAt) || Date.now(), autoRetried: false, links: links };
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
    if (resume && recentStored.length && recentFound.length) {
      for (const h of recentFound) {
        if (h === recentStored[recentMatch]) recentMatch++;
        else if (h === recentStored[0]) recentMatch = 1;
        else recentMatch = 0;
        if (recentMatch >= recentStored.length) { reachedKnown = true; break; }
      }
    }
    scanning = true;
    if (!resume) resetLog();
    log('Script started.');
    if (resume) log('Continuing the StudyBullet scan (listing page ' + nextPage + ', course page ' + (courseIdx + 1) + ' of ' + courseList.length + ').');
    else log('Reading studybullet pages ' + from + ' to ' + to + '.');
    sbRender();
    let limited = false;
    try {
      if (phase === 'listing') {
        const have = new Set(courseList.map(function (e) { return e[0]; }));
        for (let p = nextPage; p <= to; p++) {
          sbSetStatus('Reading listing page ' + p + ' of ' + to + '...');
          const url = p === 1 ? 'https://studybullet.com/' : 'https://studybullet.com/page/' + p + '/';
          let r = await sbFetch(url);
          if (!r.limited && !r.text && p === 1) r = await sbFetch('https://studybullet.com/page/1/');
          if (r.limited) { limited = true; nextPage = p; break; }
          if (!r.text) {
            log('PROBLEM: Could not read listing page ' + p + '.');
          } else {
            for (const f of sbParseListing(r.text)) {
              if (have.has(f.url)) continue;
              have.add(f.url);
              courseList.push([f.url, f.title]);
            }
          }
          await sleep(SB_FETCH_GAP_MS);
        }
        if (!limited) {
          phase = 'courses';
          courseIdx = 0;
          nextPage = 1;
          log('Found ' + courseList.length + ' course pages.');
        }
      }
      if (!limited && phase === 'courses') {
        for (; courseIdx < courseList.length; courseIdx++) {
          const courseUrl = courseList[courseIdx][0];
          const title = courseList[courseIdx][1];
          sbSetStatus('Checking course page ' + (courseIdx + 1) + ' of ' + courseList.length + '...');
          const r = await sbFetch(courseUrl);
          if (r.limited) { limited = true; break; }
          if (!r.text) {
            log('PROBLEM: Could not read ' + courseUrl);
          } else {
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
                if (recentStored.length && !reachedKnown) {
                  if (h === recentStored[recentMatch]) recentMatch++;
                  else if (h === recentStored[0]) recentMatch = 1;
                  else recentMatch = 0;
                  if (recentMatch >= recentStored.length) reachedKnown = true;
                }
              }
            }
          }
          await sleep(SB_FETCH_GAP_MS);
          if (reachedKnown) {
            courseIdx++;
            log('Reached the ' + recentStored.length + ' links saved from the last scan. Stopped the scan here.');
            break;
          }
        }
        if (!limited) phase = 'done';
      }
    } catch (e) {
      log('PROBLEM: ' + (e && e.message ? e.message : String(e)));
    } finally {
      scanning = false;
    }

    const stoppedEarly = limited || phase !== 'done';
    if (stoppedEarly) {
      sbSaveScan({
        from: from, to: to, phase: phase, nextPage: nextPage,
        coursePages: courseList, courseIdx: courseIdx,
        udemy: Array.from(udemy.entries()), recentFound: recentFound, at: Date.now()
      });
    } else {
      sbSaveScan(null);
      if (recentFound.length) {
        sbSaveRecent(recentFound);
        log('Saved the newest ' + Math.min(SB_RECENT_N, recentFound.length) + ' links. The next scan stops when it reaches them again.');
      }
    }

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
      sbAfterLimitReturn();
      return;
    }
    const returned = sbHandleHash();
    if (!returned && !sbRunning()) {
      resetLog();
      log('Ready. Set the page range and press "Find links".');
      log('Fast mode: StudyBullet page gap ' + (SB_FETCH_GAP_MS / 1000) + 's, Udemy check speed ' + POLL_MS + 'ms, default tabs ' + SB_DEFAULT_TABS + '. Edit the SPEED SETTINGS at the top of the script for your use case.');
      const pruned = sbPruneDoneQueue();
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
      if (freshQueue) resetLog();
      await main();
    } catch (e) {
      fail('Unexpected error: ' + (e && e.message ? e.message : String(e)));
    }
  })();
})();
