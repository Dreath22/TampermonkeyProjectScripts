# Udemy Free Coupon Auto-Enroller

A Tampermonkey userscript that opens a Udemy course and enrolls you only when the price is **Free** or **0**. It checks the price again on the cart page and on the checkout page before it clicks.

## What it does

- Works on coupon links: `https://www.udemy.com/course/<course-name>/?couponCode=XXXX`
- Works on plain links to truly free courses: `https://www.udemy.com/course/<course-name>/`
- Course page: if the page has a **Free** enrollment box, it clicks **Enroll now**.
- Coupon page: selects **Buy individual course**, waits for the price to be **Free**, then clicks **Add to cart**.
- Cart page: checks the total is **Free**, then clicks **Proceed to Checkout**.
- Checkout page: checks the total is **0 / Free**, then clicks **Enroll now**.
- If a price is not Free/0, it stops, logs a `PROBLEM:` line, and downloads `udemy-enroller-log.txt`.
- Shows a dark log box at the bottom-right corner of the page.

## Install

1. Install Tampermonkey in your browser (Chrome, Edge or Firefox). See the [root README](../README.md#setup-one-time).
2. Open the Tampermonkey dashboard and click **Create a new script** (the `+` button).
3. Delete the default code and paste the full content of `Udemy-free-coupon-enroller.user.js` from this folder.
4. Save with **Ctrl+S**.
5. Make sure the script is **enabled** in the dashboard.

The direct link to the script file is:

```
https://github.com/Dreath22/TampermonkeyProjectScripts/blob/main/udemy-free-coupon-auto-enroller/Udemy-free-coupon-enroller.user.js
```

If you open the **Raw** version of that link in a browser with Tampermonkey installed, Tampermonkey shows an **Install** button.

## Usage

1. Open the Udemy link in the current tab:

   - Coupon link: `https://www.udemy.com/course/<course-name>/?couponCode=XXXX`
   - Free course link: `https://www.udemy.com/course/<course-name>/`

2. The script starts by itself. Do not click anything. Watch the dark box at the bottom right.
3. When enrollment finishes, the log shows `Enrollment finished.` and the page goes to your course or the checkout result.

### What the log shows

- `Script started.`
- `Selecting "Buy individual course".`
- `Waiting for the Free price. Current price: ...`
- `Verified free. Clicking "add to cart".`
- `On the cart page.`
- `Cart total is Free. Clicking "Proceed to Checkout".`
- `On the checkout page.`
- `Checkout total is 0. Clicking "Enroll now".`
- `Enrollment finished.`
- `PROBLEM: ...` means the script stopped on purpose (for example, the total was not Free).

The same lines are logged to the browser console with the prefix `[Auto-Enroller]`. The last 200 lines are saved in `localStorage` under the key `autoEnrollerLog`.

## When it does nothing

- **Cart page opened directly** (not by the script): it only shows the saved log with `Now on the cart page.` and does not click anything.
- **Checkout page opened directly**: it does nothing.
- **Course page with a paid price**: it waits and does not click Add to cart or Enroll now.

## Safety

- The script never clicks **Add to cart**, **Proceed to Checkout** or **Enroll now** unless the price shown is strictly **Free** or **0**.
- It only runs on `udemy.com` course, cart and checkout pages (`@match` rules in the header).
- It sends no data anywhere. It uses only `localStorage` and `sessionStorage` in your browser.

## Troubleshooting

- If the script stops with `PROBLEM:`, read the message. The log file `udemy-enroller-log.txt` is downloaded automatically.
- If it seems stuck on `Waiting ...`, the page layout may have changed. Copy the log box text and the page URL, then report it with the page link.
- Do not open a new tab in the middle of a run. The run status is stored per tab.

## Files

- `Udemy-free-coupon-enroller.user.js` - the userscript (version 2.4).
