# Reporting API

Use the instance’s canonical HTTPS origin and the `/api/v1` prefix for every route below. The [TypeScript contracts](../lib/model.ts) and [input checks](../worker/validation.ts) define field names and bounds. Times are integer Unix milliseconds in UTC. Bodies with settings or reports must be UTF-8 JSON objects, at most 8 KiB, with `Content-Type: application/json`. Unknown input fields are rejected.

Reports travel from agent to instance. There is no remote execution, restore command, credential retrieval or backup-upload endpoint. Set collection limits, schedules and storage on the [agent](agent.md).

## Signed-in operator

Use the [Better Auth session cookie](auth.md) on the same origin. Mutations require a matching `Origin`. Every allowlisted operator administers the whole instance. IDs in paths are server-generated UUIDs. Successful responses use HTTP 200 unless marked otherwise.

| Method and path | Contract |
| --- | --- |
| GET `/dashboard` | Returns `{email, now, projects, pending, events, backupWindow, loadWindow, alerts, notifications, webhook, settings}`. Includes up to 100 latest jobs and 100 alerts, unresolved first. `webhook` is `missing`, `invalid` or `configured`. `notifications` indicates a valid HTTPS destination, independent of delivery preferences and success. |
| GET `/settings` | Same `{revision,values}` as dashboard.settings. See [preferences and validation](../lib/settings.ts). |
| PUT `/settings` | Send the full `{revision,values}`. Returns the new revision and values. A concurrent edit returns 409. Include `confirmPrune:true` when reducing either metadata window. The next scheduled sweep removes expired records. |
| GET `/status` | [Instance measurements](../lib/status.ts), including receipt counts within 24 hours and jobs per project in the last hour. Counts use retained data. Database size comes from D1 query metadata. The sweep marker is the latest scheduled timestamp that completed, including runs with a failed delivery attempt. Null means no recorded sweep. No account billing data is requested. |
| GET `/history` | Up to 100 jobs ordered by `at`, `projectId` and `id`, all descending. Optional `project` scopes the list. To continue after the last row, pass its values together as `before`, `beforeProject` and `beforeId`, keeping the same project filter. Passing `before` alone returns only strictly earlier timestamps. |
| GET `/projects/{id}/samples` | Last 24 hours of `{at,cpu,memory,disk}`, oldest first, capped at 1,920 recent points. |
| GET `/projects/{id}/uptime` | Last 24 hours of check counts grouped by `{name,kind}`. Each group has `up`, `down` and `unknown` counters. |
| POST `/projects` | Direct enrollment with the settings below. Returns 201 and `{id}`. |
| PUT `/projects/{id}` | Replace settings. Omit the fingerprint to preserve it. A different fingerprint replaces the credential and reactivates a revoked project. Returns `{id}`. |
| PUT `/projects/{id}/color` | Send only `{"color":"Sky"}` or `{"color":null}` for default. Allowed names are Iris, Sky, Turquoise, Lilac, Rose and Sand. The response echoes the saved color. Only authorized operators may change it. Project edits preserve the color. |
| POST `/projects/{id}/revoke` | Block the current bearer and stop alerting for this project. Keeps reports. Returns `{revoked:true}`. |
| DELETE `/projects/{id}` | Permanently remove the project, its reports and alerts. Returns `{removed:true}`. Neither revocation nor deletion stops the remote process or changes the vault. |
| POST `/enrollments` | Approve settings for [assisted pairing](assistant.md). Returns 201 and `{id,expires}`. A grant lasts ten minutes. Pending entries show the approving email, settings, expiry and first 12 fingerprint characters. |
| DELETE `/enrollments/{id}` | Cancel an unclaimed approval. Returns `{removed:true}`. If already claimed, revoke the project instead. |
| POST `/alerts/{id}/acknowledge` | Mark an unresolved incident seen and cancel pending webhook retries. Returns `{acknowledged:true}`. This does not resolve the underlying condition. |

**Project settings.** Supply `name` and `host` as trimmed, nonempty display labels up to 48 characters. `heartbeatSeconds` is an integer from 60 to 3,600. `backupHours` is the maximum expected age of a successful backup, 1–720 hours, or 0 to disable overdue alerts. These settings configure detection only. Both enrollment methods require `fingerprint`, the 64 lowercase hex digits printed by the agent. Compare it with the trusted console before approving it. Never paste the bearer into the dashboard.

Instance values include a display name, refresh interval, heartbeat and backup deadline defaults for new projects, disk warning percentage and webhook category preferences. The integer display thresholds `loadCpuPercent` and `loadMemoryPercent` accept 1–100 and default to 75 and 90 respectively. Saved legacy preferences acquire these defaults on read. Include both fields when writing settings. They do not trigger alerts. The metadata windows are 24–48 hours for samples by receipt and 31–90 days for jobs by event time and closed alerts by resolution. Saving a backup policy stores a reusable export only. No settings endpoint accepts credential material or a webhook URL.

## Agent requests

Enrollment is checked before reading the body and again in the D1 transaction that writes a report and checks for a replay. If revocation, deletion or fingerprint rotation commits first, even an exact retry from that old identity gets 401. Re-enrolling the fingerprint under another project cannot redirect an already validated request to that new project. A write committed before revocation remains part of the original history.

Send `Authorization: Bearer <agent-token>` directly over TLS to the configured origin. Omit browser cookies and `Origin`. Never follow redirects. The agent generates 32 random bytes and encodes them as unpadded base64url. The Worker hashes the resulting 43-character text with SHA-256 and selects the matching project. The client cannot specify a target project in a report.

* **POST `/enrollments/claim`** with `{}` consumes a live approval atomically. The result is `{paired:true}`. Repeating a claim for the same active credential is safe. An unapproved, expired or revoked identity cannot claim access.
* **POST `/events`** with one heartbeat or completed job returns `{accepted:true}`. The API validates the report and stores metadata. It cannot independently prove that the host, service or backup is healthy.

Use a fresh UUID `id` per event and preserve the entire serialized event for retries. Current ID checks compare stored JSON after parsing and serialization, so changing field order can cause a conflict. Timestamps more than 60 seconds in the future are rejected. The following examples are illustrative. Replace the timestamps and IDs when testing.

```json
{
  "id": "be51932e-be37-4ae5-8786-d4adc0f38f16",
  "at": 1798761600000,
  "type": "heartbeat",
  "cpu": 22.4,
  "memory": 54,
  "disk": 30,
  "uptimeSeconds": 86490,
  "docker": {
    "status": "ok",
    "at": 1798761590000,
    "containers": [{"name": "web-1", "state": "running", "health": "healthy"}],
    "truncated": false
  },
  "checks": [
    {"name": "Web", "kind": "container", "state": "up", "latencyMs": 18},
    {"name": "Queue", "kind": "service", "state": "unknown"}
  ]
}
```

Optional heartbeat field `network` carries [owner-enabled interface and socket data](agent.md#optional-network-inventory). An absent key means no report. Explicit null indicates an unavailable inventory. A report requires `platform` (linux, darwin, other), `arch` (x64, arm64, other), `addresses` (up to eight distinct IP literals or null), `listeners` (up to 24 distinct `{address,protocol,port}` tuples or null) and boolean `truncated`. A socket requires a plain IP literal, tcp or udp, and an integer port from 1 to 65535. Empty lists represent no matches. A partial report cannot establish absence. Reachability fields are rejected. The samples endpoint never returns this inventory.

Optional heartbeat field `policy` contains only the [version 1 retention and schedule fields](agent.md#review-a-backup-policy-from-settings) loaded by the agent. Omit it when unknown. Heartbeats can be up to ten minutes old. The Worker accepts one new sample per project per 45 seconds by receipt time. CPU, memory and disk are percentages from 0 to 100. Host uptime is a nonnegative integer in seconds. Each metric can be `null` for unavailable readings. Include an array of zero to 24 uniquely named checks. Names use trimmed printable ASCII of 1–48 characters. Kinds are `http`, `tcp`, `container` or `service`. States are `up`, `down` or `unknown`. Optional `latencyMs` ranges from 0 to 60,000.

**Docker inventory.** Omit `docker` when unconfigured. The latest heartbeat exposes its [inventory](../lib/docker.ts) to signed-in operators. It does not open incidents or count toward uptime. Configure targeted checks for those signals.

* `status: "ok"` means collection succeeded, including an empty result. Its positive `at` timestamp must be within the 15 minutes ending at the heartbeat timestamp, inclusive. Send at most 12 containers and set the required boolean `truncated` when the list is incomplete.
* Each unique, case-sensitive name must match `^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$`. State is `running`, `paused`, `restarting`, `exited`, `created`, `removing`, `dead` or `unknown`. Optional `health` is `healthy`, `unhealthy` or `starting`. Omit it when unknown. Running alone does not establish health.
* For an older inventory, send only `{"status":"stale"}`. Use `{"status":"error"}` for failed collection or `{"status":"unsupported"}` for an unsupported source. Never include diagnostics, environment variables, labels, images or commands. Extra fields are rejected.

```json
{
  "id": "f8181e54-0bd6-4997-aaed-3ee03f446aed",
  "at": 1798761600000,
  "type": "backup",
  "snapshot": "example-20270101",
  "status": "failure",
  "bytes": 0,
  "durationMs": 18000,
  "error": "transfer"
}
```

Jobs can be up to seven days old. The Worker accepts up to 30 new jobs per project in a rolling hour, including both `backup` and `restore`. A restore drill also reports as a restore. Use the same `snapshot` as the backup for a matching test. Snapshot labels contain 1–96 letters, digits, underscores, dots or hyphens. `bytes`, `durationMs` and optional inventory fields `retainedBytes` and `retainedCount` are nonnegative safe integers. Successful jobs use `status: "success"` and omit `error`. Failures require a fixed code from [failureHints](../lib/model.ts). Never send raw stderr, URLs, paths, keys or file contents.

Successful backup jobs with a retained byte or snapshot count may include `capacity` with exactly `scope` (drive or filesystem), `totalBytes` and `availableBytes`. Either amount can be null or a nonnegative safe integer. Available cannot exceed a known total. See [measurement scope](backups.md#optional-capacity-report). The dashboard uses the latest inventory, without filling gaps from previous jobs.

**Errors and retries.** Application errors return `{error:string}`. Handle 400, 413 and 415 as input problems, 401 or 403 as authorization problems, 404 as a missing resource and 409 as a conflict. Repeated reports with the same ID and payload within the acceptance window are idempotent. A changed payload conflicts within the same project and event table. Ingestion 429 includes `Retry-After: 60`. Back off on throttling, network failures and server errors, including 503. A failed response may follow a successful database write. Retry the original job, never repeat the backup just to resend its report. The supplied agent queues jobs and replaces missed heartbeats with fresh samples.

## Reading the results

* A project's `backup` is the latest attempt, `success` the latest successful backup and `restore` the latest restore of any snapshot. `verification` is the most recent restore at or after the latest successful backup with that same snapshot ID. A missing match means untested. A successful drill checks file reconstruction. Application recovery and current vault availability still need separate checks. `inventory` is the latest backup report carrying `retainedBytes`, `retainedCount` or both. Each missing field is unknown. Older measurements are never combined with a newer report.
* `loadWindow[projectId]` contains 28 intervals aligned with the backup bins. Each is `null` when no numeric CPU or memory readings remain, or `{cpu,memory,cpuCount,memoryCount}` with separate percentage peaks and non-null sample counts. A missing metric has a null peak and zero count. Peaks may come from different heartbeats. The lower bound is the selected sample retention measured from `now` using event time. A 60-second positive clock tolerance applies to the last interval. Only retained samples contribute. The UI flags an interval if either observed peak meets its current threshold. Disk fullness is a distinct alert.
* `backupWindow[projectId]` contains 28 chronological six-hour bins with `{ok,failed,bytes}` for backups only. It covers the last seven days including the start boundary and allows 60 seconds of clock skew in the latest bin. The calculation is independent of the 100-job history page. `bytes` sums reported source sizes for successful backups, excluding failed attempts, restores and retained storage totals. A bin with `ok=0` returns zero bytes and has no successful size observation. Two zero counts mean no observed runs.
* Check availability is `up / (up + down)` over observed results. Unknown results and missing intervals are excluded. With no known results the percentage is unavailable. Local probes cannot establish public reachability. `uptimeSeconds` measures time since host boot.
* A heartbeat becomes stale after three expected intervals since the last sample or project creation. A fresh sample with a down or unknown check is degraded. Missing heartbeats can indicate a reporting problem. A failed latest backup takes precedence over overdue status. Otherwise the deadline runs from the last success or project creation. A deadline of zero still allows explicit failure alerts.

## Alert delivery

One restore incident covers the project. If verification of the latest successful backup failed, that failure takes priority. A later drill of an older snapshot cannot clear it or replace its error. A passing test of the current snapshot clears the failure. The latest restore failure on any snapshot still raises an alert when there is no failed current verification. A new backup starts untested. The incident is computed from retained reports, so always check the verification for the exact snapshot before recovery.

Events and settings changes prompt reevaluation. A five-minute scheduled sweep detects silence, expires records and handles delivery. Conditions include stale heartbeats, disk use at or above the configured threshold (90% by default), down or unknown checks, overdue backups and the latest backup or restore failing. There is one open incident per project and reason, with check names distinguishing service incidents. Staleness replaces disk and check alerts. Revocation clears active alerts. Resolution means the condition no longer matches the current reports. It may also reflect stale or removed evidence.

With no `ALERT_WEBHOOK`, alerts stay in the dashboard. A configured HTTPS receiver gets a JSON POST for newly opened incidents with `{id,project,opened,reason,title,detail}` and `Idempotency-Key` set to the incident ID. Project and check labels may be sensitive. Use a private, unguessable endpoint and protect its logs. There is no separate message signature or provider-specific formatting.

The backup category covers overdue backups and failed backups or restore tests. Health covers missing heartbeats, disk warnings and check failures. Muting a category pauses queued retries until re-enabled and prevents new incidents from queuing in the meantime. Already in-flight sends may complete. Dashboard detection remains active. Each sweep attempts up to five due notifications. The timeout is four seconds, redirects are not followed and only 2xx succeeds. Failed sends retry after roughly 5, 10, 20 and 40 minutes before stopping. Acknowledgement and resolution cancel pending sends. The receiver should deduplicate by ID because a lost reply can cause duplicates. There is no guaranteed delivery, automatic recovery message or historical resend when enabling the webhook.
