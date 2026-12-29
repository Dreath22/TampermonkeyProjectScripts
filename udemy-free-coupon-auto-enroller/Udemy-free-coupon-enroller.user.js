// ==UserScript==
// @name         Udemy Free Coupon Auto-Enroller
// @namespace    auto-enroller.udemy
// @version      2.4
// @description  Enroll in a Udemy course only when the price is Free or 0. Works on coupon links and on plain free-course links.
// @match        https://www.udemy.com/course/*
// @match        https://www.udemy.com/cart
// @match        https://www.udemy.com/cart/*
// @match        https://www.udemy.com/payment/checkout*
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
  const POLL_MS = 300;
  const CART_TIMEOUT_MS = 60000;
  const CHECKOUT_TIMEOUT_MS = 60000;
  const ENROLL_TIMEOUT_MS = 120000;
  const CONTROLS_TIMEOUT_MS = 90000;
  const NOT_FREE_GRACE_MS = 10000;
  const GO_TO_CART_RETRY_MS = 5000;
  const BUTTON_RETRY_MS = 10000;

  // ---------- Log box ----------
  let lines = [];
  try {
    const saved = JSON.parse(localStorage.getItem(LOG_KEY) || '[]');
    if (Array.isArray(saved)) lines = saved;
  } catch (e) { lines = []; }

  let box = null;
  let pre = null;
  let lastWait = '';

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
    console.log(TAG, msg);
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

  function downloadLog() {
    try {
      const blob = new Blob([lines.join('\n') + '\n'], { type: 'text/plain' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'udemy-enroller-log.txt';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    } catch (e) {}
  }

  function fail(msg) {
    log('PROBLEM: ' + msg);
    endRun();
    clearSawCart();
    downloadLog();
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

  // ---------- Page detection ----------
  function onCartPage() { return /^\/cart(\/|$)/.test(location.pathname); }
  function onCheckoutPage() { return /^\/payment\/checkout(\/|$)/.test(location.pathname); }
  function onCoursePage() { return /^\/course\//.test(location.pathname); }
  function isLearnPage() { return /^\/course\/[^/]+\/learn(\/|$)/.test(location.pathname); }

  function hasCoupon() {
    try {
      const v = new URLSearchParams(location.search).get('couponCode');
      return !!(v && v.trim());
    } catch (e) {
      return /[?&]couponCode=[^&#]+/.test(location.search);
    }
  }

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

  function findFreeEnroll() {
    for (const bx of document.querySelectorAll('[data-purpose="enrollment-box"]')) {
      const btn = bx.querySelector('[data-purpose="buy-now-button"]');
      if (!btn || !label(btn).toLowerCase().includes('enroll now')) continue;
      if (!clickable(btn)) continue;
      const priceEl = bx.querySelector('[data-purpose="course-price-text"]');
      const price = priceEl ? label(priceEl) : '';
      if (!isStrictlyFree(price)) continue;
      return { btn: btn, price: price };
    }
    for (const btn of document.querySelectorAll('[data-purpose="buy-now-button"]')) {
      if (!label(btn).toLowerCase().includes('enroll now') || !clickable(btn)) continue;
      let node = btn.parentElement;
      for (let i = 0; i < 5 && node && node !== document.body; i++, node = node.parentElement) {
        const priceEl = node.querySelector('[data-purpose="course-price-text"]');
        if (!priceEl) continue;
        const price = label(priceEl);
        if (isStrictlyFree(price)) return { btn: btn, price: price };
        break;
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

  // ---------- Flows ----------
  function finishLeave() {
    if (runActive() && sawCart()) log('Enrollment finished.');
    clearSawCart();
    endRun();
  }

  async function route() {
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      if (onCheckoutPage()) return checkoutFlow();
      if (onCartPage()) return cartFlow();
      await sleep(POLL_MS);
    }
    finishLeave();
  }

  async function waitForEnrollFinish(startPath) {
    const t0 = Date.now();
    while (Date.now() - t0 < ENROLL_TIMEOUT_MS) {
      if (location.pathname !== startPath) {
        if (onCartPage() || onCheckoutPage()) return route();
        log('Enrollment finished.');
        clearSawCart();
        endRun();
        return;
      }
      await sleep(POLL_MS);
    }
    fail('Clicked "Enroll now" but enrollment did not finish.');
  }

  async function cartFlow() {
    log('On the cart page.');
    markSawCart();
    const t0 = Date.now();
    let notFreeSince = 0;
    let clicked = false;
    let firstClick = 0;
    let lastClick = 0;

    for (;;) {
      if (onCheckoutPage()) return checkoutFlow();
      if (!onCartPage()) return finishLeave();

      if (clicked && Date.now() - firstClick >= CHECKOUT_TIMEOUT_MS) {
        fail('The checkout page did not open after clicking "Proceed to Checkout".');
        return;
      }

      const total = cartTotalText();
      const proceed = findButton('proceed to checkout');

      if (total && !isStrictlyFree(total)) {
        if (!notFreeSince) notFreeSince = Date.now();
        if (Date.now() - notFreeSince >= NOT_FREE_GRACE_MS) {
          fail('Cart total is not Free. Cart total: ' + total);
          return;
        }
        noteWait('for a Free cart total. Cart total: ' + total);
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
        log('Cart total is ' + readablePrice(total) + '. Clicking "Proceed to Checkout".');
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

    for (;;) {
      if (!onCheckoutPage() || location.pathname !== startPath) {
        if (enrollStart) {
          log('Enrollment finished.');
          clearSawCart();
          endRun();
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

      if (!enrollStart) {
        if (total && !isStrictlyFree(total)) {
          if (!notFreeSince) notFreeSince = Date.now();
          if (Date.now() - notFreeSince >= NOT_FREE_GRACE_MS) {
            fail('Checkout total is not 0 or Free. Checkout total: ' + total);
            return;
          }
          noteWait('for a 0 or Free checkout total. Checkout total: ' + total);
          await sleep(POLL_MS);
          continue;
        }
        if (total) notFreeSince = 0;

        if (!total || !btn) {
          if (Date.now() - t0 >= CONTROLS_TIMEOUT_MS) {
            fail(!total ? 'The checkout total did not appear.' : 'The checkout page has no "Enroll now" button.');
            return;
          }
          noteWait(!total ? 'for the checkout total.' : 'for the "Enroll now" button.');
          await sleep(POLL_MS);
          continue;
        }

        log('Checkout total is ' + readablePrice(total) + '. Clicking "Enroll now".');
        startRun();
        enrollStart = Date.now();
        lastRetry = enrollStart;
        btn.click();
      } else if (btn && Date.now() - lastRetry >= BUTTON_RETRY_MS) {
        lastRetry = Date.now();
        log('Clicking "Enroll now" again.');
        btn.click();
      }

      await sleep(POLL_MS);
    }
  }

  async function courseFlow() {
    if (!runActive()) resetLog();
    log('Script started.');

    const coupon = hasCoupon();
    if (coupon) startRun();
    const startPath = location.pathname;
    const leftCourse = () => location.pathname !== startPath || !onCoursePage() || isLearnPage();

    // 1. Free-course enrollment box: enroll directly (coupon or not).
    for (;;) {
      if (onCartPage() || onCheckoutPage()) return route();
      if (leftCourse()) return finishLeave();

      const free = findFreeEnroll();
      if (free) {
        startRun();
        log('Price is ' + readablePrice(free.price) + '. Clicking "Enroll now".');
        free.btn.click();
        return waitForEnrollFinish(startPath);
      }
      if (!coupon) {
        noteWait('for a Free course "Enroll now" button.');
        await sleep(POLL_MS);
        continue;
      }
      break;
    }

    // 2. Coupon page: choose the "Buy individual course" option.
    for (;;) {
      if (onCartPage() || onCheckoutPage()) return route();
      if (leftCourse()) return finishLeave();
      if (findBuyOption()) break;
      noteWait('for the "Buy individual course" option.');
      await sleep(POLL_MS);
    }

    let selecting = false;
    let selectAt = 0;

    for (;;) {
      if (onCartPage() || onCheckoutPage()) return route();
      if (leftCourse()) return finishLeave();

      const opt = findBuyOption();
      const addBtn = findAddToCart();

      if (!opt && !addBtn) {
        noteWait('for the "Buy individual course" option.');
        await sleep(POLL_MS);
        continue;
      }

      if (opt && opt.kind === 'radio' && !opt.radio.checked && Date.now() - selectAt > 1000) {
        selectAt = Date.now();
        if (!selecting) { log('Selecting "Buy individual course".'); selecting = true; }
        opt.label.click();
        if (!opt.radio.checked) opt.radio.click();
        await sleep(POLL_MS);
        continue;
      }
      if (opt && opt.kind === 'accordion' && opt.button.getAttribute('aria-expanded') === 'false' && !addBtn && Date.now() - selectAt > 1000) {
        selectAt = Date.now();
        if (!selecting) { log('Opening the purchase options.'); selecting = true; }
        opt.button.click();
        await sleep(POLL_MS);
        continue;
      }

      const priceEl = buyPriceText(opt, addBtn);
      const price = priceEl ? label(priceEl) : '';
      if (!price) {
        noteWait('for the Free price.');
        await sleep(POLL_MS);
        continue;
      }
      if (!isStrictlyFree(price)) {
        noteWait('for the Free price. Current price: ' + price);
        await sleep(POLL_MS);
        continue;
      }
      if (!addBtn) {
        noteWait('for the "Add to cart" button.');
        await sleep(POLL_MS);
        continue;
      }

      log('Verified free. Clicking "add to cart".');
      startRun();
      addBtn.click();
      break;
    }

    // 3. Wait for the cart page.
    const w0 = Date.now();
    let lastGo = 0;
    for (;;) {
      if (onCartPage() || onCheckoutPage()) return route();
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
      if (runActive() && (sawCart() || isLearnPage())) {
        renderBox();
        log('Enrollment finished.');
      }
      clearSawCart();
      endRun();
      return;
    }

    await courseFlow();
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
      await main();
    } catch (e) {
      fail('Unexpected error: ' + (e && e.message ? e.message : String(e)));
    }
  })();
})();
