# TampermonkeyProjectScripts

A collection of Tampermonkey userscripts by [Dreath22](https://github.com/Dreath22).

Each script lives in its own folder. The folder name describes the project, and its README explains what the script does and how to use it.

## Projects

| Project | What it does | Site |
| --- | --- | --- |
| [Udemy Free Coupon Auto-Enroller](./udemy-free-coupon-auto-enroller/) | Reads StudyBullet pages for Udemy course links and enrolls in each one only when the price is Free or 0. Skips enrolled courses and applies coupon codes on the cart page. | udemy.com, studybullet.com |

## What is Tampermonkey?

Tampermonkey is a browser extension that runs small scripts (userscripts) on web pages. A userscript can add buttons, fill forms, or automate steps on a site.

## Setup (one time)

1. Install the Tampermonkey extension in your browser:

   - Chrome: [Chrome Web Store](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo)
   - Edge: [Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/tampermonkey/iikmkjmpaadaobahmlepeloendndfphd)
   - Firefox: [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/tampermonkey/)
   - Other browsers: [tampermonkey.net](https://www.tampermonkey.net/)

2. Pin the Tampermonkey icon in your browser toolbar.
3. Click the icon, then click **Dashboard**.
4. Click the **+** (Create a new script) tab.
5. Delete the default code in the editor.
6. Open the `.user.js` file of the project you want (see the table above), copy all of its content, and paste it into the editor.
7. Save with **Ctrl+S**. The script now appears in the **Installed scripts** list and must be **enabled**.

## How a script runs

- Each script starts with a header that contains `@match` lines. These lines say which website pages the script runs on.
- When you open a page that matches, Tampermonkey loads the script automatically. You do not need to click anything.
- To turn a script off, open the Tampermonkey Dashboard, switch the script to **off**, or disable the extension for that site.

## How to update a script

Open the Tampermonkey Dashboard, click the script, replace its code with the new version from this repo, and save with **Ctrl+S**. Or open the project folder in this repo, open the `.user.js` file, click **Raw**, and install it again. Tampermonkey then asks you to confirm the update.

## Safety notes

- Read a script before you install it. Each project README explains what the script clicks and what it never does.
- The scripts in this repo do not send your data anywhere. The Udemy script, for example, uses only `localStorage` and `sessionStorage` in your own browser.
- Use the scripts at your own risk and follow the rules of the website you use them on.

## Folder layout

```
TampermonkeyProjectScripts/
├── README.md                              <- this file
└── udemy-free-coupon-auto-enroller/
    ├── README.md                          <- project usage
    └── Udemy-free-coupon-enroller.user.js <- the userscript
```

To add a new project: create a new folder, put the `.user.js` file inside it with a `README.md`, and add one row to the **Projects** table above.
