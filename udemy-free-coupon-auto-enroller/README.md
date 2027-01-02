# Udemy Free Coupon Auto-Enroller

A Tampermonkey userscript that reads StudyBullet pages for Udemy course links and enrolls in each course only when the price is **Free** or **0**. It checks the price again on the cart page and on the checkout page before it clicks.

## What it does

- Adds a dark panel on `studybullet.com` named **Auto-Enroller - StudyBullet**.
- Reads listing pages `1` to `10` (you can change the range) and collects the Udemy links from each course page, with or without a coupon code.
- Queue order: newest StudyBullet posts first (page 1, top to bottom). New coupons are processed before older ones. If other tabs are working on the queue, new links are added to the end and the order is not changed.
- Stop marker for daily runs: the script saves the newest 8 Udemy links plus the page range of the last complete scan in `autoEnrollerRecent` (short hashes, replaced each time, not appended). The first scan reads the full page range. On the next scan, the script reads from newest to oldest and stops only when 8 links in a row match the saved list. The marker is used only when the new page range is inside the saved page range; a wider or different range reads all its pages. Then it replaces the saved list with the newest 8 links of this scan. Links in the matched block that failed before run again to check if the coupon is still ok; links that are enrolled are skipped. If a StudyBullet limit stops the scan, the saved list is not changed, and the scan resumes later from where it stopped.
- Reads the StudyBullet pages first, then processes the links on Udemy. There is a small pause (0.25s) between StudyBullet page reads to avoid limits.
- If StudyBullet limits requests during the scan, the script stops the scan, keeps the pages that are not read yet, and starts processing the Udemy links found so far. Press **Find links** again after the wait to continue the scan. A page that cannot be read stays for the next try, so the scan does not skip it. A page that is limited 3 times in a row is skipped with a `PROBLEM:` line.
- If Udemy limits requests on a link (for example, a captcha or "Too many requests" page), the script pauses that link and goes back to StudyBullet. It waits 20 seconds (the `UD_LIMIT_BACKOFF_MS` default), then continues the saved StudyBullet scan if it is not finished, or resumes the queue if the scan is done. Other tabs wait for the same pause before they take a link. If the queue is paused, the pause stays on.
- Makes one queue of the links. You can start, pause or clear the queue.
- **Tabs to use at the same time** (1 to 8, default 2): set it before you press **Start**. More tabs also send more requests, so StudyBullet and Udemy limits can happen sooner. With 2 or more, the script opens extra tabs on the StudyBullet page and all tabs take links from the same queue. A link is locked by one tab, so two tabs never open the same link. Extra tabs close themselves when the queue ends.
- Saves the queue with its results. When you open StudyBullet again or scan again, links that were already checked keep their result. Only pending links run.
- Small memory of finished links: when a link is enrolled, the script saves a short hash of that link in `autoEnrollerDone`, not the full link. On later scans these links are not added to the queue again. At the end of a run, finished links are removed from the saved queue to keep storage small. Failed (not free / error) links stay in the queue only for the current run (retry). When a new **Find links** scan finishes, the queue is built from that scan: old failed and done links are dropped, and pending links from the saved queue that were not found again are kept at the end. The log shows how many links were kept.
- One cart at a time: the script takes a short lock on the Udemy cart before it clicks **Add to cart** or **Enroll now**, so two tabs never change the same cart. If another tab is using the cart, the tab waits.
- The hand off from StudyBullet to Udemy uses a one-use token with the link id and the queue generation, kept in Tampermonkey storage (`GM_getValue` / `GM_setValue`). A result from a direct link, a replay or an old queue is ignored.
- Fast defaults are on: StudyBullet page gap 0.25s, Udemy page check 150ms, 2 tabs by default, 10s wait after a StudyBullet limit and 20s wait after a Udemy limit. The panel shows a note about this. To change the speed for your use case, edit the `SPEED SETTINGS` block at the top of the script.
- First run goes through all pending links one time each. Links that did not succeed (not free or error) are recorded.
- At the end of the run you choose what happens next. The checkbox **Retry failed links at the end of the run** is saved in the browser:
  - Checked: the script starts a retry run by itself. It retries only the failed links, one time each.
  - Unchecked: the run stops and keeps the failed links. The next press of **Start** is a retry run: it retries only those failed links, one time each.
- Each tab opens one link at a time and finishes it before the next link starts.
- Skips a course when it is already enrolled (for example, the page has **Go to course** or **Start course**) and marks it as done.
- Course page: if the page has a **Free** enrollment box, it clicks **Enroll now**.
- Coupon link: the script does not reload the link. It goes to the cart page, enters the coupon code there and clicks **Apply** one time per run.
- If the cart page has no coupon form, it goes to the checkout page and applies the code there.
- Cart page: checks the total is **Free**, then clicks **Proceed to Checkout**. If the cart holds items that this run did not add, the script leaves the cart unchanged and marks the link as an error.
- Checkout page: checks the total is **0 / Free**, then clicks **Enroll now**. Every click, including a retry, needs a visible, settled Free total.
- `/cart/success/...` page: the script treats this as a finished transaction. Seeing the cart is not enough to mark a link as done; the script needs the success page, the course learn page or the **Go to course** / **Start course** text.
- If the coupon does not make the price Free, the script clicks **Remove** on the cart row of this course only, then checks that the row is gone. It finds the Remove control by its text or by its label (aria-label / title), so icon buttons also work. If the coupon fails on the checkout page, the script goes back to the cart page and removes this course there. If the row is not gone, the log shows a `PROBLEM:` line and the link is marked as an error. If the row is gone, the link is marked as skipped (not free) and the script goes to the next link.
- If a price is not Free/0, it stops on that link and logs a `PROBLEM:` line to the log box and the browser console. It never creates or downloads a log file.
- Shows a dark log box at the bottom-right corner of the page.
- Audit: when the queue ends, or when you press **Pause**, the script logs an audit. It shows how many courses were enrolled for free, the original price of those courses and the total saved, and a congratulations line. The last audit is shown again when you open StudyBullet.
- The audit also shows a link to star the GitHub repo and a note for feedback. Set `DONATE_URL` at the top of the script to add your coffee link.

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

1. Open `https://studybullet.com/`.
2. The dark panel **Auto-Enroller - StudyBullet** shows at the bottom right.
3. Set the page range (default `1` to `10`), then click **Find links**. The script reads the listing pages and each course page. This can take some time because there are about 160 course pages.
4. The queue appears in the panel. Set **Tabs to use at the same time** if you want more speed. Then click **Start**.
5. The script opens each Udemy link in a tab. When a link is done, that tab goes back to StudyBullet and starts the next pending link.
6. When the queue ends, the panel shows how many links did not succeed. If the auto-retry checkbox is off, press **Start** again to retry only the failed links. If it is on, the script retries them by itself.
7. The log shows the audit at the end: enrolled count, saved amount, congratulations, and the repo/feedback note.
8. Use **Pause** to stop after the current link, or **Clear** to remove the saved queue, the pending links and the scan progress. **Clear** keeps the enrolled history (`autoEnrollerDone`) and the last audit.

You can also open one Udemy link yourself:

- Coupon link: `https://www.udemy.com/course/<course-name>/?couponCode=XXXX`
- Free course link: `https://www.udemy.com/course/<course-name>/`

The script starts by itself. Do not click anything. Watch the dark box at the bottom right.

### What the log shows

- `Script started.`
- `Queue item 3.`
- `Queue order: newest StudyBullet posts first, so new coupons are processed before older ones.`
- `Kept 42 links from the saved queue. Only pending links will run.`
- `5 links did not succeed. Auto-retry is on. Retrying only them now.`
- `Retry run: retrying only the 5 links that did not succeed.`
- `Already enrolled in this course. Skipping it.`
- `Selecting "Buy individual course".`
- `Waiting for the Free price. Current price: ...`
- `Verified a stable Free price (...). Clicking "add to cart".`
- `On the cart page.`
- `Entering coupon code XXXX and clicking "Apply" on the cart page.`
- `Run audit:` followed by the saved amount and `Congratulations! ...`
- `Cart total is Free and stable. Clicking "Proceed to Checkout".`
- `On the checkout page.`
- `Enroll now` messages
- `Transaction successful.` (`/cart/success/...`)
- `Enrollment finished.`
- `PROBLEM: ...` means the script stopped on that link (for example, the total was not Free).

The same lines also go to the browser console with the prefix `[Auto-Enroller]`. Error lines (`PROBLEM:`, `Error:`, `Unexpected error:`) use `console.error`; other lines use `console.log`. The script does not write or download any log file. The last 200 lines are kept in `localStorage` under the key `autoEnrollerLog`.

## When it does nothing

- **Cart page opened directly** (not by the script): it only shows the saved log with `Now on the cart page.` and does not click anything.
- **Checkout page opened directly**: it does nothing.
- **Course page with a paid price and no coupon**: it waits and does not click Add to cart or Enroll now.

## Updating the script keeps your progress

Your queue, results, scan progress and audit are stored in the browser (`localStorage`), not inside the script. If you paste a new version of the script into Tampermonkey and save, the open pages keep the old code until you reload them. After a reload, the script reads the same saved queue and continues.

- Do not press **Clear** and do not clear the site data of `studybullet.com` if you want to keep progress.
- A link that was on Udemy when you updated keeps its pending status and runs again after the update.

## Keep the browser open

The script runs inside the browser tab. It stops when you close the browser or the tab.

- A minimized window still works. Polling can slow down from 0.3s to about 1s, so each step is a little slower.
- A background tab also works. The tab stays open but does not need to be in front.
- Computer sleep stops the script.

## Safety

- The script never clicks **Proceed to Checkout** or **Enroll now** unless the price shown is strictly **Free** or **0**.
- On a coupon link, the script clicks **Add to cart** only to reach the cart page and apply the coupon code. It still refuses to finish if the total stays paid.
- A course that is already enrolled is skipped. The script does not click **Go to course**.
- It only removes the cart row of the course this run added. Other cart items are left alone.
- It only runs on `udemy.com` course, cart, checkout and success pages, and on `studybullet.com` pages (`@match` rules in the header).
- It sends no data anywhere. It uses `localStorage` and `sessionStorage` in your browser, and Tampermonkey storage (`GM_getValue` / `GM_setValue`) for the one-use StudyBullet to Udemy token.
- The saved amount in the audit is grouped by currency. Prices with an unclear number format are not counted.

## Troubleshooting

- If a link stops with `PROBLEM:`, read the message in the log box.
- If it seems stuck on `Waiting ...`, the page layout may have changed. Copy the log box text and the page URL, then report it with the link.
- A new tab that you open by hand stays out of the run. To use many tabs, set **Tabs to use at the same time** before you press **Start**.
- If a tab closes in the middle of a link, the link stays locked for 5 minutes. After that, another tab takes it again.

## Files

- `Udemy-free-coupon-enroller.user.js` - the userscript (version 4.3).
