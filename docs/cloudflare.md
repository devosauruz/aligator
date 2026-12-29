# Run one private instance on Cloudflare

Use one Cloudflare account for Pages, the Worker and D1. Each installation has its own database, identities and origin. Pages serves the public Next.js static export. Only `/api/*` runs through the [Pages routing rules](https://developers.cloudflare.com/pages/functions/routing/) in `public/_routes.json`. The [Pages Function](../functions/api/%5B%5Bpath%5D%5D.ts) passes the original request to a private Worker using a [service binding](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/). That preserves host, cookies and OAuth redirects without a cross-origin API.

The Worker owns authentication, metadata and an alert sweep. D1 stores project settings, agent fingerprints, sign-in records, sessions, recent samples, backup results and alerts. Backup bytes, keys and rclone credentials stay on the agent-to-storage path. There is no server-side Next.js runtime or separate dashboard VPS.

## Check locally first

Use the Node version in `.nvmrc`, install the locked dependencies with `npm ci` and run `npm run verify`. This checks TypeScript, builds Next.js into `out/`, compiles Pages Functions and runs a Worker dry run. The integration tests load those generated bundles into local workerd with a service binding, isolated D1 databases and intercepted Google and webhook requests. The local development server uses a simulated identity. Never expose it on a shared network.

This checks code and bundling. It cannot inspect your Pages project settings, test production CPU headroom or verify a real Google client. A successful static build alone says nothing about sign-in or database readiness.

Test the public Git build without ignored files, particularly `public/fonts`, `.env*` and `.dev.vars*`. After the locked dependencies are available, use `npm run build`, `npm run pages:check` and `node tests/headers-browser.mjs --system-fonts`. The default build uses system type on an empty checkout. To preserve the local pair on your own domain, review the [font setup](../README.md#optional-self-hosted-fonts) first.

The browser test serves the exported HTML with the static rules from `out/_headers` on loopback. It invokes the sign-in button against a stub and checks same-origin POST, PUT and DELETE requests. With `no-referrer`, Chrome must omit `Referer` and send the correct `Origin`. Keep Worker origin enforcement enabled. This test does not emulate the Cloudflare edge, HTTPS cookie delivery or the Google redirect chain.

## Configure the hosted installation

The following steps change a Cloudflare account. Use them only when authorized to connect and release your own instance.

1. **Choose a single production origin.** Use the exact HTTPS Pages origin or one custom domain, without a path or trailing slash. Use this same origin for Google, the browser and agents. Leave previews disconnected or give staging its own Worker, D1, secrets, client and allowlist. A preview with a production binding could send its own requests to the private Worker.
2. **Prepare D1.** Create an empty database in your account. Copy `worker/wrangler.jsonc` to the ignored `worker/wrangler.instance.jsonc`. Set unique Worker and database names and replace the all-zero database ID. Keep the binding name `DB`, migration directory, compatibility date, Node compatibility, five-minute Cron Trigger and disabled public endpoints. On upgrade, back up the database and review [pending migrations](https://developers.cloudflare.com/d1/reference/migrations/) on a separate instance first. Preserve any local config edits when the template changes.
3. **Release the API independently.** Verify Wrangler is authenticated to the intended account. The commands below target that remote database and publish the private Worker. Set `database` to the configured database name before running them.

```sh
config=worker/wrangler.instance.jsonc
database=your-instance-database
./node_modules/.bin/wrangler d1 migrations list "$database" --remote --config "$config"
./node_modules/.bin/wrangler d1 migrations apply "$database" --remote --config "$config"
./node_modules/.bin/wrangler deploy --config "$config"
```

4. **Configure Worker secrets** using the dashboard or interactive `./node_modules/.bin/wrangler secret put NAME --config "$config"`. Follow [operator sign-in](auth.md) for `AUTH_ORIGIN`, `AUTHORIZED_EMAILS`, `BETTER_AUTH_SECRET`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Optionally supply `ALERT_WEBHOOK` for a trusted [JSON receiver](api.md#alert-delivery). Keep secrets out of Pages build variables, Git and logs. Do not attach public Worker routes or enable preview URLs. Check the scheduled trigger appears on this Worker.
5. **Configure Pages** from the repository root. Use the [Next.js static export](https://developers.cloudflare.com/pages/framework-guides/nextjs/deploy-a-static-nextjs-site/) preset or equivalent, build command `npm run build` and output directory `out`. Use the committed [.nvmrc](../.nvmrc) or set the matching [NODE_VERSION](https://developers.cloudflare.com/pages/configuration/build-image/). Set the Pages Functions compatibility date to `2026-09-01`. Check the production branch, especially for an existing Git-connected project. Changes on that branch can automatically release Pages and its Function. They do not migrate D1 or publish the separate Worker.
6. **Bind production only.** In the Pages project's production settings, choose [Bindings → Add → Service binding](https://developers.cloudflare.com/pages/functions/bindings/#service-bindings). Name it `API`, select the private Worker and redeploy Pages for the binding to take effect. Keep `functions/` at the repo root. Uploading only static files omits the API bridge. Keep API responses out of caches and use fail-closed Functions routing on quota exhaustion.

## Verify after release

An anonymous `GET /api/v1/dashboard` should return JSON and HTTP 401. A 503 suggests missing bindings, secrets or schema. A 403 can indicate the wrong origin. HTML usually means the Function did not run. Test one allowed and one denied identity, then sign out and confirm access ends. Pair a disposable [agent](agent.md), check that reports appear and exercise a missing heartbeat and recovery. Confirm the Cron Trigger runs and the receiver actually records a test alert before relying on notifications.

Keep an independent way to check this instance. If Cloudflare or your account is unavailable, the same failure may prevent alerts. Protect D1 exports like credentials. A point-in-time restore can revive revoked sessions, agent fingerprints and pending alerts. Reconcile access, rotate compromised secrets and check the delivery queue before reopening restored data.

## Free-plan budget

Published limits checked 29 December 2026. Quotas are shared with other projects on the account. Recheck the linked plans before rollout.

| Resource | Free allowance and implications |
| --- | --- |
| [Pages builds](https://developers.cloudflare.com/pages/platform/limits/) | 500 builds per month. Preview builds also use build capacity. |
| [Pages Functions](https://developers.cloudflare.com/pages/functions/pricing/) and [Workers](https://developers.cloudflare.com/workers/platform/limits/) | 100,000 dynamic requests per day across the account. Static assets bypassing Functions are free. Allow 10 ms of CPU per HTTP or Cron invocation, 128 MB of memory and five Cron Triggers per account. This installation uses one. |
| [D1 usage](https://developers.cloudflare.com/d1/platform/pricing/) and [limits](https://developers.cloudflare.com/d1/platform/limits/) | 5 million rows read and 100,000 written per day. Up to 10 databases, 500 MB per database, 5 GB total. Free Time Travel covers seven days. |
| [Paid Workers](https://developers.cloudflare.com/workers/platform/pricing/) | Starts at USD 5 per account per month, with metered overages. Free exhaustion can interrupt requests or database queries. Daily quotas reset at midnight UTC. Storage limits require cleanup or a plan change. |

**Example budget.** Three or four agents at 300 seconds send 864–1,152 heartbeats per day. Add 288 scheduled sweeps, job reports, retries and sign-ins. A continuously visible dashboard at one refresh per minute adds about 1,440 reads of the dashboard endpoint each day. Monitoring also requests history. Even allowing two Worker invocations per incoming API request for planning, request count is usually less restrictive than CPU or D1 rows.

### D1 operating budget

Use a **300-second agent heartbeat and five-minute dashboard refresh** to start with three or four servers. For a lighter workload, set both to ten minutes. Aligator ships with a 300-second heartbeat expectation and a one-minute dashboard refresh. Change the refresh in Settings → Instance. Set the actual heartbeat on each host and match its project expectation. Changing defaults only affects new projects. Three missed intervals trigger stale status, so at five minutes allow about 15 minutes plus up to one five-minute sweep for detection. At ten minutes allow about 30 minutes plus the sweep.

The following are local D1 measurements and projections, not Cloudflare account usage. The fixture had four projects, 48 hours of evenly spaced readings ending one second before 08:24 UTC and three checks per sample. The dashboard load query covers all four hosts. Monitoring requests 24 hours of samples and uptime for one project. The last column assumes one Monitoring tab, always visible, refreshing every five minutes (288 rounds per day).

| Agent interval | Heartbeats/day | Sample writes/day including expiry | Load rows/read | Sample + uptime rows/read | Three queries/day |
| --- | ---: | ---: | ---: | ---: | ---: |
| 60 s | 5,760 | 34,756 | 4,427 | 1,441 + 10,081 | 4,593,312 |
| 300 s | 1,152 | 7,108 | 1,355 | 289 + 2,017 | 1,054,368 |
| 600 s | 576 | 3,652 | 971 | 145 + 1,009 | 612,000 |

Read estimates use D1 `meta.rows_read` for [load bins](../worker/window.ts) and the [two monitoring queries](../worker/index.ts). Write estimates use half the rows written by the 48-hour sample insert plus one day of expiry, including indexes and hourly summary triggers. Real cleanup batches, split hours, missing data and clock alignment can change these counts. The Worker normally keeps samples for 48 hours and jobs and resolved alerts for 90 days. The sweep runs 288 times a day. Budget separately for dashboard history, sessions, reports, reconciliation, retries, other queries and other applications in the account. Optional Docker and network inventories also increase storage. Monitor D1 rows, database size, CPU time and errors in Cloudflare before increasing frequency. Settings → Worker & limits only shows instance measurements.

For one visible tab, multiply load rows by `86400 / refreshSeconds`. At one-minute sampling and one-minute refresh, the load query alone projects **6,374,880 reads/day**, above the documented 5 million free reads. At five-minute sampling with the same refresh it projects 1,951,200 before other queries. Monitoring refreshes its history when a refresh crosses a five-minute time bucket, on project changes and on manual refresh or retry. Each visible tab adds work. If minute sampling is necessary, avoid continuous Monitoring at that rate and remeasure with a longer refresh interval. Even at five-minute refresh the first row leaves little room for other queries.

D1 charges no separate transfer fee for reads. [Vault capacity and bandwidth](backups.md#capacity-and-cost) depend on the VPS and storage provider. Budget for encrypted uploads, retention, Trash, test downloads and full restores. Paid storage, network overages, notification providers and a custom domain can all add costs independently.
