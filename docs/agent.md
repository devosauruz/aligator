# Run an agent

Each project pairs one agent credential with one instance. A single agent can monitor several services and back up a directory of prepared exports. All connections start on the agent. The dashboard cannot start processes, run shell commands, change schedules or restore onto a server.

For a guided workflow with a temporary owner approval, see [pairing with an assistant](assistant.md). The steps below cover manual enrollment.

## Try it entirely on your computer

With the [local app](../README.md) running, use its local test sign-in and open the instance workspace. Fixtures and your local D1 database are separate. In another terminal, from this repo, make a disposable source and initialize a new agent.

```sh
base=$(mktemp -d)
config="$base/agent/config.json"
mkdir "$base/export"
printf 'restore me\n' > "$base/export/example.txt"
node agent/cli.mjs init --config "$config" --endpoint http://127.0.0.1:3100 --local-http
```

Register the printed fingerprint when adding a project. Use a 300-second heartbeat and leave the backup deadline disabled for a one-shot test. Use a fresh private temporary directory each time. Adjust the port for a custom local server.

```sh
node agent/cli.mjs heartbeat --config "$config"
node --input-type=module - "$config" "$base" <<'JS'
import { readFileSync, writeFileSync } from 'node:fs'
const [, , config, base] = process.argv
const data = JSON.parse(readFileSync(config))
data.backup = {
  source: base + '/export',
  stateDir: base + '/state',
  destination: base + '/vault',
  keep: 3
}
writeFileSync(config, JSON.stringify(data, null, 2))
JS
node agent/cli.mjs init-key --config "$config"
node agent/cli.mjs backup --config "$config"
node agent/cli.mjs list --config "$config"
```

Check the dashboard before verification. The new snapshot should be untested. Copy its ID from the list into `snapshot`. The ID is safe to display.

```sh
snapshot='replace-with-snapshot-id'
node agent/cli.mjs verify --config "$config" --snapshot "$snapshot"
node agent/cli.mjs restore --config "$config" --snapshot "$snapshot" --destination "$base/restored"
cmp "$base/export/example.txt" "$base/restored/example.txt"
```

The drill writes a full private temporary copy and checks the restored bytes. The explicit restore leaves a new directory for inspection. Neither proves the application can import those files. This example uses an encrypted local directory on the same machine. There is no off-site copy. Remove the test project and the disposable directory when finished.

## Enroll a server on an operator-controlled instance

1. Configure the [instance and operator allowlist](auth.md). Review the code before use. Copy only `agent/` to a trusted read-only location. Node.js 22.19+ is sufficient for local vaults and monitoring. Drive additionally requires [rclone and separate Google authorization](backups.md).
2. Use an unprivileged dedicated account with read access only to the prepared export. Keep writable state outside the repo and source in a trusted parent owned by the agent account, without group or public write permissions. Avoid sudo, container sockets, membership in the Docker group and database administrator credentials. Keep service, monitoring and backup credentials distinct. Never pass secrets via CLI arguments, enable HTTP debug logs or capture authorization headers.
3. As that account, choose an **unused** directory under the existing parent. Use the exact HTTPS origin of **your own Pages app** without a trailing slash. Replace these example paths and host.

```sh
config=/var/lib/aligator/monitor/config.json
node agent/cli.mjs init --config "$config" --endpoint https://monitor.example.org
```

4. Enter the printed 64-character fingerprint in the signed-in dashboard. Confirm it through your trusted server console. Align the heartbeat interval with the agent. Set the maximum age of a successful backup slightly longer than the schedule plus expected runtime, for example 26 hours for a daily job that finishes within two hours. Zero disables overdue detection. These thresholds never configure the agent.
5. Test one `heartbeat`. Configure read-only probes, then run `node agent/cli.mjs run --config "$config"` once per project under supervision. Wait at least 45 seconds between manual heartbeats and daemon startup. Stop and restart only this agent after editing config. Keep the server clock synchronized.

The bearer is 32 random bytes encoded as base64url. Only the agent's private `.identity.json` stores the raw value. The instance stores its SHA-256 fingerprint. Reports send the bearer over [certificate-verified HTTPS](https://nodejs.org/api/https.html) to the enrolled origin with no redirects. The explicit `--local-http` exception works only for `127.0.0.1`. Never use it for real data or real credentials. A stolen bearer can forge that project's events. It cannot read dashboards, request backups or decrypt snapshots. It does not attest to the honesty of a compromised host. Protect the agent account, endpoint DNS, TLS termination, backups and instance administrators accordingly.

Use `digest` to redisplay the fingerprint. To rotate, stop the agent, run `rotate --config "$config"`, replace the project fingerprint in the dashboard, then restart. The previous bearer is accepted until the dashboard change. If the host is compromised, replace the fingerprint using a clean host and separately revoke storage credentials. Re-enroll from a new private directory to change origins. Never move one instance's outbox into another.

## Configuration

The config file and identity must be owned by the invoking user with no group or other permissions. Use mode 0600 and directories 0700. This example is opt-in. Remove any checks that do not exist. Omit `backup` and `schedule` to run monitoring alone.

```json
{
  "endpoint": "https://monitor.example.org",
  "heartbeatSeconds": 300,
  "diskPath": "/srv/exports",
  "timeoutMs": 1500,
  "concurrency": 1,
  "checks": [
    { "name": "Web container", "kind": "container", "port": 8080, "path": "/ready" },
    { "name": "Queue worker", "kind": "service", "unit": "worker.service" },
    { "name": "HTTP API", "kind": "http", "port": 9200, "path": "/health" },
    { "name": "Database socket", "kind": "tcp", "port": 5432 }
  ],
  "backup": {
    "source": "/srv/exports",
    "stateDir": "/var/lib/aligator/backup",
    "destination": "/var/lib/aligator/vault",
    "keep": 7,
    "maxBytes": 536870912,
    "reserveMiB": 512,
    "readKiB": 4096,
    "bandwidthKiB": 512
  },
  "schedule": {
    "hourUtc": 2,
    "everyHours": 24,
    "jitterSeconds": 900,
    "verifyEveryDays": 7
  }
}
```

Create the backup key once, escrow it separately, run a manual backup and rehearse a restore before enabling the schedule. Choose a suitable off-host destination for genuine loss protection. See [backup format, limits and Drive setup](backups.md).

### Review a backup policy from Settings

Download the policy from your own instance and transfer the file to the intended host through a trusted channel. It contains retention and timing only. It is unsigned and can be applied to any configured project, so check the target config, preview the file and protect it from edits before applying. Use absolute paths. The agent user must own the regular file. The CLI rejects symlinks, group or public write permissions and files larger than 4 KiB.

```sh
policy=/var/lib/aligator/aligator-policy.json
node agent/cli.mjs policy --config "$config" --file "$policy"
```

The preview reads the existing private config and shows the current and proposed settings. It makes no changes. A valid version 1 file looks like this.

```json
{
  "version": 1,
  "keep": 7,
  "schedule": { "hourUtc": 2, "everyHours": 24, "jitterSeconds": 300, "verifyEveryDays": 7 }
}
```

Use integers within the timing limits below and keep 2–90 snapshots. Omit `verifyEveryDays` to disable automatic drills. Set `"schedule": null` to turn off both scheduled jobs and drills. All other fields are required. Review the cost of more frequent transfers and the disk space needed for full restore drills. **Lowering retention can remove older snapshots on subsequent successful backups.** Check the [retention safeguards](backups.md) first.

Once satisfied, allow any job to finish, avoid concurrent config edits and apply the same file explicitly.

```sh
node agent/cli.mjs policy --config "$config" --file "$policy" --apply
```

This atomically replaces the private config with changes to `backup.keep` and `schedule` only. Neither command opens the vault, reads credentials, contacts the dashboard or runs a backup. The config must already define a backup source, state directory and destination. Syntax checks cannot establish that the key, permissions, storage or restore process work.

Restart only the Aligator agent to load changes. Review the dashboard's separate backup deadline if the interval changed. Normal heartbeats report the effective version 1 policy, with defaults filled in (keep 7, interval 24 h, jitter 300 s, no scheduled drill). A missing schedule reports `null`. Monitoring-only or incomplete backup setups omit the policy. This is a report of the loaded configuration, independent of any backup or restore evidence. Paths, key material and storage credentials stay local.

### What each check means

* On Linux, CPU is a short 250 ms sample across cores, with idle and I/O wait treated as idle. Memory uses `MemAvailable` from [procfs](https://docs.kernel.org/filesystems/proc.html). Disk is the share of filesystem blocks unavailable to this user on one local path. Uptime is host uptime in seconds. Failed metric reads return null. On macOS the local test uses Node CPU counters and free memory. Containerized agents may see host-wide figures.
* A port alone tests a TCP connection. A port plus path issues a single unauthenticated HTTP GET and requires 2xx. Only `127.0.0.1` is used. No redirects, query strings, arbitrary hosts, headers or commands. Pick an existing cheap, side-effect-free readiness path. An open port says little about application correctness. A refused connection, timeout or unsuccessful response counts as down. A container check reflects the endpoint or unit you mapped to that container. These probes measure local availability.
* A `service` or `container` can instead name one existing systemd `.service`. The agent reads LoadState and ActiveState via [systemctl show](https://www.freedesktop.org/software/systemd/man/latest/systemctl.html). Inactive and failed units are down. Unavailable units, transitions and permission errors can return unknown. Active does not guarantee readiness.
* The API receives check names, kinds, states and network latencies. Configured probe paths, ports, unit names, response bodies and file contents stay local. The optional network inventory below separately reports local binds. Choose non-sensitive, unique printable ASCII labels of 1–48 characters.

### Optional network inventory

Inventory is off by default. Only the owner of the host should enable it. On an already paired agent set the top-level config key `"networkInventory": true` and reload the agent on its next authorized start. Omit the key or set it to `false` to stop reporting. The dashboard, pairing assistant and policy importer cannot switch it on.

* Each enabled heartbeat includes a platform and architecture category plus up to eight distinct local IPv4/IPv6 interface addresses. The agent filters internal, link-local, scoped and unspecified addresses. Private, container and VPN addresses can still be sensitive. There is no public IP lookup.
* On Linux the agent reads only the local socket tables `/proc/net/tcp{,6}` and `/proc/net/udp{,6}` in its own network namespace. It limits each table to 16 KiB plus one overflow byte and six reads. Up to 24 distinct TCP listeners or unconnected UDP bindings are reported. UDP binds can be temporary. Peer addresses, processes, interface names, MACs and command lines are excluded. No socket is opened for collection. No additional privilege, Docker access or package is required. A container may only see its own namespace. Keep the feature off if that scope is inappropriate.
* Local binds, including wildcards, give no reliable evidence of external reachability. Routing, NAT, firewall policy and forwarding are outside this report. External status stays **Unknown**. Aligator never scans hosts or contacts those ports for this inventory. Existing explicitly configured health checks are separate.
* A complete empty list means no matching entries were observed. Unsupported or unreadable sources return unavailable. Partial reads are flagged. If the combined 8 KiB budget is exceeded, the agent sends an unavailable network report first to preserve checks and Docker inventory.
* The enrolled credential authorizes writes to one project. All allowed operators of that instance can read the data in the latest heartbeat. Older samples remain in D1 until expiry (24–48 hours plus sweep delay) or project removal. A stale or revoked report is historical. Protect D1 copies and use separate instances for unrelated operators.

### Optional Docker inventory

By default the agent sends no Docker inventory. To add it, an **already authorized operator** can publish a small local file from a separate account. The agent only reads that file. Keep the agent out of the Docker group, away from the socket and unable to edit the operator's job or code. If this separation is impractical, use the loopback checks above.

1. Choose a dedicated directory on a local filesystem outside all backups and private agent state. Its owner should be the producer. Use mode 2750 with a dedicated read-only group shared with the agent. The setgid bit lets the file inherit that group. The helper publishes `docker-inventory.json` atomically with mode 0640. Use 0700 for a single-user fixture and the helper writes mode 0600.
2. Review which container names are safe to disclose to the instance. The following Linux example uses the local daemon and the 13 most recently created containers in [Docker’s container listing](https://docs.docker.com/reference/cli/docker/container/ls/). Narrow it with an existing label filter when needed. Check the executable paths, socket and support for `.HealthStatus` before enabling this job. Run it from the producer’s own scheduler, for example every five minutes. Never run it from the agent service.

```sh
out=/var/lib/aligator-inventory
helper=/opt/aligator/agent/docker-export.mjs
if rows=$(/usr/bin/timeout -k 1s 5s /usr/bin/docker --host=unix:///var/run/docker.sock \
    container ls --last 13 --format '[{{json .Names}},{{json .State}},{{json .HealthStatus}}]' 2>/dev/null)
then
  printf '%s' "$rows" | /usr/bin/node "$helper" --ok "$out"
else
  /usr/bin/node "$helper" --error "$out"
fi
```

3. Add `"dockerInventoryPath": "/var/lib/aligator-inventory/docker-inventory.json"` at the top level of the agent config, then restart only the agent. Check the next heartbeat. Removing the key disables collection.

The helper never invokes Docker. It trusts the producer to use `--ok` only after a successful listing. **Check the exit code before passing the rows.** A failed command piped directly to the helper can look like an empty success. A confirmed empty listing means zero matching containers. For a known unsupported host or CLI, publish `--unsupported` instead. Keep tracing disabled. No commands, labels, ports, IDs, logs or environment variables are required.

The agent reads at most 4 KiB of JSON plus one overflow byte. A valid report carries the collection time, up to 12 unique names, lifecycle state and optional Docker health. The thirteenth row marks a partial list. Names must match `^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$`. Invalid rows, unsupported name formats, unsafe files, missing files and future timestamps yield an error without names. Reports older than 15 minutes are stale. Older records are never refreshed by a heartbeat. Docker health can be absent and a running container may fail its readiness probe. Configure checks separately for uptime and alerts.

The local tests use synthetic input and a loopback receiver. The operator command, access permissions across distinct accounts and a real Docker daemon require separate verification on the intended host.

### Resource and timing limits

| Setting | Default | Allowed |
| --- | --- | --- |
| Heartbeat | 300 s | 60–3600 s |
| Checks per interval | 0 | 0–24 |
| Per-check timeout | 1500 ms | 100–3000 ms |
| Concurrent probes | 1 | 1–4 |
| Backup interval | Disabled until configured, then 24 h | 1–720 h |
| Start time | Required with schedule | UTC hour 0–23 |
| Host-specific delay | 300 s maximum | 0–1800 s |
| Full restore drill | Disabled | Every 1–90 days after a successful backup |

The worst-case check budget must fit half an interval. Start small, for example 600 s, one concurrent probe, a 2 MiB/s source read limit and 256 KiB/s transfer limit on a busy host. On larger hosts measure first, then adjust the limits. Allow space for a full encrypted spool and a separate plaintext drill. Set `timeoutSeconds` high enough for the chosen transfer budget. CPU sampling and file transfers still compete for resources. Test the intended schedule on representative copies before enabling it.

The scheduler checks every 30 seconds. Slots are aligned to the configured UTC hour on 1970-01-01 plus multiples of the interval, with a stable per-host delay. New or changed schedules start at the next slot. The agent records the next slot before work, never queues overlapping scheduled runs and skips catch-up more than one hour late. Review the local log and backup deadline after interruptions. The first successful scheduled backup gets a drill if enabled. Later drills depend on elapsed time since the last scheduled drill. Each new snapshot stays untested until it has its own successful restore.

### Supervision and failure handling

An example systemd service is below. Adapt executable locations and writable directories to the host. Confirm the service account, code, trusted PATH and private parent already exist. [systemd sandboxing](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html) and [resource controls](https://www.freedesktop.org/software/systemd/man/latest/systemd.resource-control.html) vary by host. This example has not been started on a Linux server.

```ini
[Unit]
Description=Aligator backup and monitoring agent
After=network-online.target

[Service]
User=aligator
Group=aligator
ExecStart=/usr/bin/node /opt/aligator/agent/cli.mjs run --config /var/lib/aligator/monitor/config.json
Environment=PATH=/usr/local/bin:/usr/bin:/bin
Restart=on-failure
RestartSec=60
KillMode=mixed
TimeoutStopSec=30min
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectHome=true
ProtectSystem=strict
ReadWritePaths=/var/lib/aligator
Nice=10
CPUQuota=20%

[Install]
WantedBy=multi-user.target
```

* Heartbeats are fresh samples. A failed delivery waits for the next interval. After three missed intervals the dashboard marks the agent stale. This can indicate an agent, network or API failure as well as host downtime.
* Job metadata is written to the private `outbox/` before delivery. Each request times out after eight seconds. Each pass sends up to three pending events, oldest first. The daemon retries on heartbeat ticks with exponential backoff from 30 seconds to one hour plus jitter, honoring bounded Retry-After. UUIDs survive retries. Run `flush` manually for one pass. Rejections and events over seven days old remain as `.failed` for review. Review before removing these records. They count toward the 512-record cap. If persistence fails, the agent logs a warning and attempts immediate delivery once.
* A one-shot operation exits 1 on failure or 2 for telemetry trouble after an otherwise successful operation. Check the JSON job result before repeating an upload. The CLI emits sanitized metadata only. Do not enable runtime HTTP tracing, TLS key logs or proxy request logging.
* SIGTERM stops new timers and allows current work to finish. A hard stop, full disk or crash can prevent the result from being recorded. Check local state and [backup recovery procedures](backups.md) before restarting. Keep backup deadlines enabled to catch missed jobs independently of explicit failure events.
* `--offline` on backup, verify or restore suppresses reports, including retries. It does **not** change the storage target. Use a local destination and no rclone config to remain completely offline.
