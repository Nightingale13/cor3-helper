# COR3 Helper

A Chrome extension for [COR3](https://cor3.gg) with a live dashboard, loadout tools, timers, and optional automation for jobs, hacking, expeditions, and selling.

## Install

1. Download the latest `cor3-helper-v#.zip` from [Releases](https://github.com/Nightingale13/cor3-helper/releases) and extract it.
2. Open `chrome://extensions/` and enable **Developer mode**.
3. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
4. Open COR3, log in, and click the extension icon.

Keep the game open for automation to run. The helper's popup can stay closed. Use **Automation/QoL Toggles** to show the tools you want, or **Helper-Only Mode** to disable automation and keep the dashboard and manual tools.

## Features

### Dashboard and alerts

- **Flexible layout:** Use the popup, a separate window, or Chrome's side panel. Choose a theme, collapse panels, and pin timers at the top. To place the side panel on the left, use **Chrome Settings → Appearance → Side panel → Left**.
- **Live data:** View cached information immediately, receive live updates, and refresh everything or individual sections. Multiple game tabs share one active helper tab.
- **Markets and Daily Ops:** Track HOME, D4RK, SOYUZ, and USOL jobs, rewards, items, and reset timers, plus daily task availability, difficulty, and streaks. Optional market updates and pinned job timers can refresh data automatically.
- **Alarms:** Create alerts for daily tasks, job resets, and expeditions with individual thresholds, volume, repeat sound, and on/off controls.
- **Activity Today:** Review jobs, valuable sales, earnings, spending, mercenary launches, drone flights, repairs, and skipped-job reasons across up to 14 locally recorded days.
- **Game appearance:** Move notifications to the left, disable desktop glitch/wave effects, or hide network fog.

### Jobs, hacking, and discovery

- **Auto Job Solver:** Choose job types across all four markets and run them with automatic routing, server access, loadout changes, and reward collection. Progress, waiting reasons, retries, and logs show what it is doing; failed jobs can be cleared from each market.
- **Auto Finish All Jobs:** Automatically run supported jobs as they arrive, with retries for temporary failures and maintenance waits.
- **Hack solvers:** Solve Decrypt, ICE Wall, and Simple Decrypt minigames. **Auto Daily Hacking** handles System Log Integrity and Signal Hack tasks, then waits for the next daily task.
- **Secret Link/Server Finder:** Scan known IPs for hidden connections and servers, with progress and discovery results.
- **Anti-AFK:** Runs automatically alongside automation to prevent the desktop from locking.

Supported jobs: File Decryption, IP Injection, Data Download, Log Deletion, Log Download, Decrypt & Extract, File Elimination, Data Upload, and IP Cleanup.

### Loadouts

- **Hardware and software:** Inspect and change CPU, GPU, RAM, and PSU equipment; search, sort, equip, and remove software. System Overview shows resource supply, demand, and boot status.
- **Presets:** Equip your best available hacking, searching, or decryption setup using the equipment you own. Buttons show achievable levels, combine targets that share a loadout, and grey out unavailable options. Presets pause while jobs or valuable collection are running and also work in Helper-Only Mode.

### Inventory and selling

- **My Stash:** Browse items by rarity and value, with item images, details, quantities, and inventory capacity.
- **Inventory Protection:** Keep every copy of an item or a minimum quantity, or protect all drone construction materials until your drone is unlocked. Rules also cover newly acquired copies and automatic sales used to make room for expedition rewards.
- **Inventory Auto Seller:** Sell below a price per item, sell a specific item, sell a rarity or that rarity and lower, or sell everything. Price and specific-item options can keep a minimum quantity; price-based quantities apply across all matching items. Every option can respect Inventory Protection. Review all matching items and expected credits, confirm the run, and stop it at any time. Sales happen one item at a time.
- **Auto Valuable Seller:** **Scan servers** lists known valuables without starting maintenance. **Collect & sell all** starts a confirmed manual search pass, downloads available valuables, and sells to the best reachable buyers; scanning first is optional. Choose protection for taken jobs or all unfinished jobs and their routes. Saved history prevents duplicate downloads and unconfirmed requests from being repeated. Temporary connection and balance-check failures retry automatically, and deferred servers show why they were skipped. Sortable lists, progress bars, and Stop buttons keep the run visible.
- **Force maintenance:** Start and shorten countdowns to put available servers into maintenance, with job protection, confirmation and a Stop button. Maintenance timings are recorded automatically for troubleshooting and future improvements.
- **Credit limit protection:** Automatic selling stops before a sale would exceed the 350,000-credit safety limit, keeping unsold items or files for later.

**Valuable collection searches start or shorten maintenance timers.** Downloads can also trigger maintenance. Review job protection before collecting.

### Expeditions and drones

- **Expedition tracking:** View active and archived mercenary expeditions and drone flights, including timers, outcomes, costs, risks, and loot.
- **Decisions:** Answer mercenary and supported drone events manually or automatically using adjustable loot/risk scores. Choose immediately or near the deadline, with a separate veteran preference.
- **Mercenaries:** Compare CORE and USOL mercenaries, choose one manually, or send expeditions automatically. Options include cheapest-first selection, USOL priority, elite exclusion, a cost limit, high-risk insurance, automatic reward collection, and a 2,000-credit reserve for jobs.
- **Drone automation:** Track durability, battery, stealth, and payload. Select a mission or choose automatically by battery cost, risk, and duration. Configure full-charge waits, repair thresholds and targets, repairs while charging, and a separate 2,000-credit reserve. Rewards are collected automatically, with retries when collection fails.
- **Make room for rewards:** Optionally sell the cheapest unprotected stash items when mercenary or drone rewards cannot fit.

### Logs and updates

- **Copy logs:** Use the clipboard icon in Auto Job Solver or Auto Valuable Seller for that tool's logs, or the header icon for all plugin logs. Credentials and personal details are filtered while real dates and game information remain available. Seller and full exports include maintenance timings captured automatically while you play.
- **DevTools inspector:** Open **F12 → COR3 Helper** to inspect WebSocket traffic and job, seller, error, page, and extension logs. Filter, search, browse structured data, export JSON or Markdown, or import saved logs into the offline viewer.
- **Version tracking:** See installed extension and observed game versions. Stable GitHub releases are checked automatically every 24 hours; **Check Extension Updates** checks immediately.

## Updating and troubleshooting

To update, download the latest release, replace your extracted extension files, click **Reload** on `chrome://extensions/`, and refresh the game page.

For missing or stale data, try the relevant refresh button or **Refresh All**. If something still looks wrong, use the header clipboard icon to copy all plugin logs, save them as a text file, and attach it when you [open a bug report](https://github.com/Nightingale13/cor3-helper/issues/new?template=bug_report.md). Include what happened and what you expected.

## Build from source

Requires Node.js and npm.

```sh
git clone https://github.com/Nightingale13/cor3-helper.git
cd cor3-helper
npm install
npm run build
```

Load the generated `dist/` folder through `chrome://extensions/`. Use `npm run watch` to rebuild during development.

## About this fork

This personal-use fork builds on [Femtoce11's original COR3 Helper](https://github.com/Femtoce11/cor3-helper). Credit for the foundation goes to Femtoce11 and the upstream contributors. Development follows my own needs and priorities.

COR3 Helper is not affiliated with or endorsed by cor3.gg, Fragmentary Order, or Rant Gaming Studios. Automation may be detectable and could put your account at risk. Use it at your own discretion; the extension's developers accept no liability for consequences arising from its use.

Licensed under the [MIT License](LICENSE).
