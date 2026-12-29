# Aligator

Aligator combines backup history and restore evidence with lightweight server, service and container checks. Each installation has its own private workspace. Each project represents one reporting agent and one optional backup source. The Worker never receives backup contents.

## Local review

Use Node 22.23.5 as pinned in `.nvmrc` and npm. From a fresh checkout run the following commands, using `nvm use` first if you have nvm.

```sh
npm ci
npm run dev
```

Open [http://127.0.0.1:3100/](http://127.0.0.1:3100/). Use that exact loopback address. To review the optimized build, stop the dev server and run `npm run build && npm start`. Restart the local server after changing Worker code or SQL migrations.

* **Demo data** opens without an account. Projects, reports, monitoring and incidents here are labeled fixtures. Inspect a project, move across its seven-day strip, open a job or filter failures. Demo acknowledgments survive a report refresh and reset on page reload.
* **Demo data → Open workspace** uses a disposable simulated Google identity with real Better Auth sessions and local D1. All project and report changes here persist in the ignored `.local/db` directory. Restarting changes the simulated signing secret, so sign in again. **Sign out** returns to the demo. Anyone who can reach the local gateway can use this test identity. Keep it loopback-only, with disposable data.
* **Add project** walks through labels, manual or assisted pairing and timing. The dashboard only sets reporting expectations. The operator controls collection, schedules, vaults and restores on the agent. The [local agent walkthrough](docs/agent.md#try-it-entirely-on-your-computer) sends a heartbeat, backs up disposable files and checks a real restore. For a storage-only experiment use the [offline drill](docs/backups.md#run-a-complete-local-drill).

### Settings

Open [Settings](http://127.0.0.1:3100/#Settings/instance) to change the tab title, refresh interval, new project defaults, disk threshold, notification categories, report retention and reusable backup policy. Unsaved edits stay in memory while navigating within the same workspace. Save before reloading or signing out. Saved demo preferences stay in this browser. Use **Open workspace** for shared D1 settings and the local Worker measurements. Existing projects keep their individual reporting expectations. Use **Projects & agents** to edit them or revoke enrollment.

**Backups & retention** separates snapshot retention from D1 report expiry. Saving a template does not change any machine. [Preview the exported file on the agent](docs/agent.md#review-a-backup-policy-from-settings) before applying it. Compare the next heartbeat’s policy with the intended settings. The retained snapshot count comes from a separate, timestamped backup report. Missing policy data can mean an older agent, missing backup configuration or no recent heartbeat.

**Worker & limits** shows database size, accepted reports, application limits and the last recorded scheduled sweep. Allow five minutes for the first local sweep. Cloudflare billing remains external. On upgrade, apply all pending migrations through 0009 with the updated Worker before releasing the UI. The local gateway applies them on restart.

### Reading the evidence

On the dark dashboard, hover or focus the side icons for navigation labels. On mobile, open the menu next to Aligator. **Weekly Backup Stats** groups the last seven rolling days into 24-hour intervals labeled by their end day. Mint shows the share passed, coral shows failures and a dash means no report. **Storage Usage** shows the latest reported inventory separately from daily successful source bytes. Missing daily successes leave a gap in that chart. Use the pointer or arrow keys to inspect intervals. The **Backup Events** feed shows a cloud upload for a successful backup, a circular arrow for a passed restore test, a triangle for a warning and a cross for a failure. Each entry names the action and project. Use the arrow keys and Enter to open an item. Open **Backups** for older runs. Click anywhere on a row or focus the project button and press Enter to inspect the run ID and snapshot.

In **Monitoring**, select the project and time window. **Readings table** shows all available samples in reverse time order, ten per page. It includes local dates, times, a visible range and a page selector. A dash indicates a missing measurement. Changing the project or period resets the page. The six-hour fixture contains 72 readings across eight pages.

Backup success counts reported backup attempts over seven rolling days. Each project strip runs from oldest to newest in six-hour intervals. Any failure marks the interval as failed. A blank interval has no reports and says nothing about an expected run. The separate deadline checks for missing successes. Select a row outside the strip to open its server page. The link supports reload and browser history.

The server page lines up two rows, **Backups** and **Load**, on the same six-hour timeline. Project cards show the load marker above each backup bar. Yellow marks an observed CPU or memory peak at or above the selected threshold. Defaults are 75% CPU and 90% memory. Change them under **Settings → Projects & agents**. These are indicators only. A short filled bar indicates lower readings. An outline means only one metric was available, including when that metric reached its threshold. A gray dash on the server page or a dot on the project card means neither metric was available. Hover, tap or focus the strip and use the arrow keys for the interval, backup counts, peaks and reading counts. A brief peak does not establish sustained load. Data between samples is unknown. The strips show up to 24–48 hours of retained metrics alongside seven days of backup history. Demo uses the same 24 hours of examples as Monitoring.

In **Storage**, the reported backup file size is distinct from [optional destination capacity](docs/backups.md#optional-capacity-report). Different projects may share one quota. Missing measurements show “Unavailable”. Demo values are fixtures.

Open **Projects → a server → Server color** to choose or reset the color used for its icon. The palette is independent of health states. Changes are shared within the signed-in instance and isolated to the browser for Demo. **Network & ports** uses [opt-in agent inventory](docs/agent.md#optional-network-inventory). External reachability is unknown. Demo Relay uses documentation addresses and simulated bindings.

Open [Relay](http://127.0.0.1:3100/#Projects/sample-2) in Demo to see heavy load during a passed backup interval and a separate later failure. The demo includes a configured container probe and has no Docker inventory. For real inventory, an authorized operator can [publish a bounded local Docker report](docs/agent.md#optional-docker-inventory). The server page shows the latest reported names, states, available health checks and collection age. Inventory status is evaluated at dashboard refresh. Avoid relying on an old tab for current health.

Each backup is an independent encrypted full snapshot. A successful upload is **untested** until a matching restore or verification drill succeeds. A passing drill proves file reconstruction at the time of that test. Check current storage and validate the recovered application separately. Use a consistent database export. Generic file copying cannot safely capture a live transactional database. See [recovery and retention](docs/backups.md#integrity-retention-and-recovery) for older copies, incomplete transfers and key recovery.

Host uptime is time since boot. Health checks observe configured loopback endpoints or systemd state. Probe availability is the fraction of known results that passed. It excludes unknown readings and reporting gaps. These measurements cannot confirm external reachability. A server may be reporting normally while a backup fails.

## Installation and operation

| Task | Guide |
| --- | --- |
| Host a private copy on your own Pages, Workers and D1 | [Build settings, routing, quotas and costs](docs/cloudflare.md) |
| Restrict sign-in to authorized Google identities | [Better Auth, cookies, revocation and local tests](docs/auth.md) |
| Enroll and run an unprivileged collector | [Agent setup, limits, probes and supervision](docs/agent.md) |
| Pair a server with help from an assistant | [Read-only plan, owner approval and revocation](docs/assistant.md) |
| Set up local or Google Drive storage, schedule and restore | [Backups, separate consent, encryption and failure handling](docs/backups.md) |
| Connect an adapter or receive alerts | [API contracts and webhook retries](docs/api.md) |

A Git-connected Pages project needs a static build from this root, `npm run build` with output `out`, and an `API` service binding to the private Worker. Publishing the frontend alone does not apply migrations or provide authentication. Each operator supplies their own domain or Pages address, allowlist, Worker secrets and Google client. All allowlisted operators share full access to that one installation. Use separate installations for independent data. The server rejects dashboard access until authentication is configured.

The Google web client requests identity scopes only. A separate rclone client on the host needs independent Drive authorization. A web-created folder is not automatically accessible under `drive.file`. Use a folder created by the same client or separately demonstrate the necessary grant. A root folder ID does not constrain OAuth access.

## Code map

* `app/` is a static Next.js App Router application using shared HeroUI cards, selects, listboxes, toggles, popovers, meters, chips and tooltips, with native dialogs, range inputs and data tables. The dark tokens and control styles live in `app/style.css`. The GSAP intro reveals the reported success and failure shares with one sweep. The percentage stays fixed. A page change briefly blurs the title only. Rapid navigation skips the next transition. Focus or a pointer press in the content finishes the entrance. Reduced motion skips the animations, and background refreshes leave the view in place.
* `lib/` holds data contracts, status rules, the time window, the browser API adapter and the separate sample source. React state, context and hash navigation keep views and filters small. Visible signed-in workspaces refresh every minute by default. Monitoring loads bounded history in five-minute windows or on manual refresh. Chart interaction runs locally. No client state library, polling SDK or chart runtime is required.
* `functions/api/` forwards same-origin requests to `worker/`. Better Auth uses D1 directly. A five-minute scheduled sweep detects silence and handles retries. By default the database retains samples for 48 hours and jobs and resolved alerts for 90 days. The UI starts with 100 events and up to 100 alerts.
* `agent/` runs on Node’s built-in APIs. Only the Drive transfer path needs an external rclone executable. The agent connects outbound and has no management listener, general-purpose command runner or Docker socket requirement. Backup bytes travel directly from host to vault.
* `scripts/local.mjs` uses Wrangler’s pinned local runtime and an intercepted OAuth provider from `tests/`. Neither the gateway nor the identity simulator ships to Pages or the production Worker.

## Verification

```sh
npm run check
npm test
npm run verify
```

`verify` checks both TypeScript applications, exports Next, compiles Pages Functions, bundles the Worker with a local dry run and runs the integration tests using those compiled artifacts in workerd. SQL migrations run against isolated local databases. Tests include signed simulated OAuth responses, independent sessions, enrollment and expiry, quotas, alert retries, real file round trips, corruption rejection, an online SQLite export and recovery of an older snapshot after loss of newer copies. The rclone local transport tests use a preinstalled executable on PATH or `.local/bin/rclone`. Check the test report for skips. Node may warn about its experimental SQLite API in tests.

Run `node tests/browser.mjs --demo-only` against the local review server to check signed-out startup, reload, refresh and access restrictions. The loopback gateway answers `GET /api/local/bootstrap` with a Demo marker when there is no session cookie. With a cookie it asks the Worker for the authorized dashboard, falling back to Demo only on 401. Direct anonymous requests to `/api/v1/dashboard` still return 401. Hosted builds use the protected API directly.

For an optional Chrome test use an installed Chrome and two terminals. Set `CHROME_BIN` if the default executable is unavailable. The additional local port runs a disposable in-memory workspace so the enrollment check can create and remove its own test project.

```sh
# Terminal 1, after npm run verify
PORT=3210 ALIGATOR_TEST_MODE=1 ALIGATOR_COMPILED=1 npm start
# Terminal 2
node tests/headers-browser.mjs
PORT=3210 node tests/dropdown-browser.mjs
PORT=3210 node tests/inventory-browser.mjs
PORT=3210 node tests/metrics-browser.mjs
PORT=3210 node tests/server-browser.mjs
PORT=3210 node tests/settings-browser.mjs
PORT=3210 node tests/browser.mjs --keyboard --states --enroll
PORT=3210 node tests/presentation.mjs
```

For an export built with the [optional font pair](#optional-self-hosted-fonts), append `--fonts` to the presentation test. It checks both loaded faces, chart text size and alignment of the gauge digits. The presentation test covers the gauge sweep, desktop and mobile navigation, rapid route changes, background refresh and reduced motion, including a preference change mid-transition.

### Limits of local verification

No real Google OAuth client, Drive access, VPS, production database, external notification receiver or Cloudflare deployment is supplied. Production CPU headroom, Linux service behavior and storage permissions require operator testing. The archive format has no independent security audit. Keep existing backups and an independently controlled copy. Storage capacity, transfer costs and third-party quotas can limit a free deployment.

## Design and licensing

### Optional self-hosted fonts

The intended pair is [Chubbo Bold](https://www.fontshare.com/fonts/chubbo) for headings and [Supreme Regular](https://www.fontshare.com/fonts/supreme) for the interface. Review the [ITF Free Font License](https://www.fontshare.com/licenses/itf-ffl) before downloading. Version 2.0, sections 01 and 02, allows self-hosting on your own site and restricts redistribution. Each operator should obtain the fonts directly. Keep the font files and exported site out of the public repository.

* For a local copy, run `npm run fonts` before starting Next.js or building. This optional command uses existing `curl` and `unzip` to retrieve both official archives and checks the SHA-256 hashes of the original WOFF2 files. It installs nothing on the system. Alternatively, copy the two unchanged files from each archive's `Fonts/WEB/fonts` directory to `public/fonts/Chubbo-Bold.woff2` and `public/fonts/Supreme-Regular.woff2`.
* Pages can build from Git with `npm run build`. A missing or empty `public/fonts` uses system fonts for both styles, with no preloads, external requests or local font dependency. Test this export with `node tests/headers-browser.mjs --system-fonts`. An incomplete, modified or unexpected font directory fails the build before Next can publish its contents.
* To self-host the chosen pair, supply both original licensed webfonts privately at build time. An operator who accepts the terms and has `curl` and `unzip` can explicitly select `npm run fonts && npm run build` on their own Pages project. This optional step downloads the pinned assets from Fontshare. The default build never runs it. Review licensing and file changes before updating any pins.

### Artwork

Aligator uses its own [mascot](public/aligator.svg). The dashboard composition and navigation follow [Pluton's product UI](https://usepluton.com/). [Selected SVG glyphs](public/ui-icons.svg) from [Pluton contributors](https://github.com/plutonhq/pluton/blob/d1612e891ed07146a607f4252c53315befb09311/frontend/src/components/common/Icon/Icon.tsx) were reformatted as a local static symbol sheet with inherited colors. Those assets are distributed under the [Apache License 2.0](public/PLUTON-LICENSE.txt). Keep that license and attribution with redistributions. Aligator's own code uses the [MIT license](LICENSE).
