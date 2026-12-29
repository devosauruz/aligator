# Back up and restore a project

Use one dedicated, unprivileged agent account, one private state directory and one backup key per source. The host reads a prepared export and sends encrypted files directly to storage. The Worker only receives an event with the snapshot ID, timing, sizes, result and a bounded failure code. It cannot start a restore or read the archive.

## Run a complete local drill

From the checkout with Node 22.19+ on macOS or Linux, the following uses disposable files and the local directory adapter. It creates no Google or Cloudflare connection.

```sh
umask 077
lab="$(mktemp -d)"
mkdir "$lab/source"
printf 'example\n' > "$lab/source/receipt"
config="$lab/config.json"
cat > "$config" <<EOF_CONFIG
{
  "backup": {
    "source": "$lab/source",
    "stateDir": "$lab/state",
    "destination": "$lab/vault"
  }
}
EOF_CONFIG
node agent/cli.mjs init-key --config "$config"
node agent/cli.mjs backup --offline --config "$config"
id="$(node agent/cli.mjs list --config "$config" | node -p 'JSON.parse(require("node:fs").readFileSync(0,"utf8"))[0]')"
node agent/cli.mjs verify --offline --config "$config" --snapshot "$id"
node agent/cli.mjs restore --offline --config "$config" --snapshot "$id" --destination "$lab/recovered"
cmp "$lab/source/receipt" "$lab/recovered/receipt"
```

Remove the temporary lab when finished. The `--offline` option disables reporting to the Worker. **A remote destination still uses the network.** The absolute destination and absence of an rclone config above keep the transfer local. Run `node --test tests/backup.test.mjs` for fault injection, corruption, retention, permissions and a real rclone round trip when the executable is available on PATH or in `.local/bin`.

## Configure a host

Add these fields to the [agent configuration](agent.md) and substitute paths for your host. Keep the host's enrollment fields. Omit `schedule` while testing. Omit `rcloneConfig` for a local directory. The destination parent must exist, and the source, state and local vault must be separate.

```json
{
  "backup": {
    "source": "/srv/exports/project",
    "stateDir": "/var/lib/aligator/project/backup",
    "destination": "/mnt/private-vault/project",
    "minBytes": 1,
    "maxBytes": 1073741824,
    "keep": 7,
    "readKiB": 8192,
    "entriesPerSecond": 256,
    "bandwidthKiB": 1024,
    "reserveMiB": 256,
    "timeoutSeconds": 3600
  },
  "schedule": {
    "hourUtc": 3,
    "everyHours": 24,
    "jitterSeconds": 600,
    "verifyEveryDays": 7
  }
}
```

1. Grant read-only access to a **stable, application-consistent export**. Use an existing application-native dump, or a snapshot mounted separately. Avoid live database files, Docker volumes under active writes, the root filesystem and credentials. This agent does not execute hooks, pause containers, create database users, remount disks or guarantee point-in-time consistency. It checks file and directory metadata while reading, which cannot detect every cross-file change.
2. Run `init-key` once. It creates a 32-byte random key in `backup.stateDir/key` with mode 0600 and refuses to overwrite it. Keep a tested offline copy separately from both host and storage. No escrow exists. To rotate, start a new state directory and vault, then keep the old key for old snapshots. Do not rotate by overwriting the key.
3. Run a manual `backup`, then `verify` against its exact ID. Omit `--offline` on an enrolled host to report results. Restore into a new directory, compare the files and test your application's own import process on isolated infrastructure before enabling a schedule. A successful byte-level restore cannot prove that an application starts or a database export is logically complete.
4. Start the agent's `run` command with the schedule enabled. Space jobs across hosts and leave the dashboard's backup deadline enough margin for jitter, transfer and retries. A successful scheduled backup triggers a drill if one is due. Omit `verifyEveryDays` for manual drills only.

### Ownership and consistency

| Path | Owner and permissions |
| --- | --- |
| `source` | The application or export process owns the prepared files. Give the agent read and directory traversal rights only, for example via a dedicated read-only group. |
| `stateDir`, enrollment directory | Agent-owned 0700 in a trusted private parent, with private files 0600. Keep these outside the source and repository. |
| Local vault | A separate agent-writable path. Use private storage with hard-link support. A copy on the same host cannot protect against host loss. |
| `rcloneConfig` | Absolute path to an agent-owned 0600 regular file inside an agent-owned 0700 directory. Keep it separate from all source files. |
| Restore parent | Trusted, private and writable by the restoring user. The target itself must be absent. |

The export process must finish successfully **before** the agent reads its files. Prepare an export outside the source, check its exit status, validate it, then publish it atomically on the same filesystem and avoid replacing it during capture. Keep the export creation time and application version with the dump. A fresh backup can still contain a stale export. Monitor the exporter separately. `minBytes` catches unexpected shrinkage when set for a known dataset, but cannot detect stale or logically incomplete exports.

For SQLite, use a completed [online backup](https://sqlite.org/backup.html) to capture a consistent view of an active database. The local test creates a disposable WAL database, exports it, adds another transaction to the original, backs up the export, restores it and checks both `PRAGMA integrity_check` and the expected rows read-only. For PostgreSQL, [pg_dump](https://www.postgresql.org/docs/current/app-pgdump.html) can provide a consistent single-database export for small deployments. Plan cluster-wide objects, point-in-time recovery and consistency across services separately. Keep DB credentials out of Aligator. Review untrusted dumps and [test imports](https://www.postgresql.org/docs/current/app-pgrestore.html) in an isolated database with no production access. PostgreSQL and real service imports have not been exercised here.

### Limits and workload

| Setting | Default | Accepted range and effect |
| --- | --- | --- |
| `minBytes` | 1 byte | 1–`maxBytes` minimum source size for a new capture |
| `maxBytes` | 1 GiB | 1 byte–64 GiB per uncompressed snapshot, also enforced on download |
| `readKiB` | 8,192 | 64–1,048,576 KiB/s target for source reads, local vault copies, restore writes and read-back |
| `entriesPerSecond` | 256 | 10–4,096 path entries/s during capture and restore |
| `bandwidthKiB` | 1,024 | 64–1,048,576 KiB/s rclone transfer cap |
| `reserveMiB` | 256 | 16–1,048,576 MiB free-space floor checked before staging writes and restore |
| `timeoutSeconds` | 3,600 | 30–86,400 seconds per rclone command |
| `keep` | 7 | 2–90 recent snapshots, plus the last successful local drill or restore if older |

Start small on shared hosts, for example 2,048 KiB/s reads, 512 KiB/s transfer and 128 MiB export cap. On larger hosts raise limits after measuring latency, available disk and egress. One job holds a per-state lock. One rclone process runs at a time with one transfer, one checker, one Go execution thread target, a 2 transactions/s limit and bounded retries. Pacing allows small bursts and up to one 8 MiB local transfer part at a time. Pacing cannot hard-cap CPU, memory or IOPS. Use the [systemd CPU quota example](agent.md#supervision-and-failure-handling) where supported. Reserve checks do not allocate or guarantee space. Prefer a dedicated staging filesystem, resource limits and low I/O priority. Keep writes off the production volume.

For a sizing example, one isolated local run on ARM64 macOS with Node 22.23.5 backed up and verified a synthetic 64 MiB file at a 64 MiB/s read target. The Node process reached about 148 MiB peak RSS and used about 0.54 CPU-seconds in total. This excludes a separate rclone process, service load and real network activity. Measure your own peak with representative data before scheduling. If memory is tight, keep the host in monitoring-only mode and perform backup work on a suitable separate machine with access to an authorized export.

**Each snapshot is a full copy with no dependency on other snapshots.** A restore requires its encrypted index, all corresponding parts, the key and compatible code. Only a drill tests that specific copy. There is no incremental chain, compression or deduplication. Unchanged files are encrypted and uploaded again. Resume only applies to a single capture in progress.

Budget at least one extra copy on the host for encrypted staging, two for a drill (download plus recovered files), and additional overhead for metadata and file allocation. The local directory adapter also needs vault capacity. For 1 GiB at 1 MiB/s, allow at least 17 minutes each way plus API, retry and disk overhead. A 64 GiB export at that rate takes over 18 hours each way. Split large workloads or use a purpose-built incremental tool when full copies are impractical.

The agent refuses all-empty inputs, links, special files, cross-device entries and control characters in names. It handles up to 25,000 paths, 48 levels, 3 MiB of path names and an 8 MiB index. Keep each vault well below 32,000 objects and the 8 MiB rclone listing limit. Each snapshot needs one index plus one object per 8 MiB of data, rounded up. On Linux it traverses open parent directory descriptors through `/proc/self/fd`. Only use trusted sources and parent directories. The macOS test path lacks Linux directory pinning.

## Optional capacity report

Set `"reportCapacity": true` inside the existing `backup` object only if the owner approves. Omission or `false` leaves capacity collection off. It is independent of network inventory and is never set by a dashboard policy. A successful backup samples capacity after rotation. A failed measurement leaves the missing field unavailable and does not retry or invalidate the backup. An unreported value is distinct from zero. This is a point-in-time reading, refreshed with the next inventory.

* The existing reported size counts matching encrypted backup records. It can include parts of an incomplete upload. It excludes trash and unrelated files. The project share is computed only across reported backup bytes.
* Local destinations use `statfs` at the vault. Total is block count times block size and available is the blocks usable by an unprivileged process times block size. This describes the filesystem, including other files. It does not reserve space or guarantee a writable quota.
* The existing Drive adapter uses a single bounded `rclone about --json` command with the already configured private Drive remote, a five-second timeout, one attempt and an 8 KiB output limit. Only explicit safe integer `total` and `free` fields are used. No broader grant is requested. A provider can omit either quantity. Drive storage may be shared with other services, folders or accounts. The quota is not the capacity of the selected folder. Drive replies were tested with injected fixtures only.
* Aligator does not infer account use from backup bytes or compute free space by subtraction. A shared destination can appear on multiple rows, so no combined quota is shown. No paths, remote names or OAuth details are added to the report. Quota fields travel in the authenticated job and its private retry queue and are subject to job retention. Operators with access to that instance can read them.

## Connect Drive after authorization

Drive consent is independent from dashboard sign-in. Aligator never provisions OAuth apps, accounts or grants. After authorization, an upload creates a key-specific namespace under your configured folder. Follow [Google's scope guidance](https://developers.google.com/workspace/drive/api/guides/api-specific-auth) and [rclone's Drive backend setup](https://rclone.org/drive/#making-your-own-client-id).

1. Use a dedicated Google account or isolate by application/host where appropriate. In a Google Cloud project you control, enable the Drive API, configure the OAuth audience and consent screen, declare only `https://www.googleapis.com/auth/drive.file`, and create a **Desktop app** OAuth client specifically for this workflow. An external app in Testing can lose refresh access after seven days. Review publishing and verification requirements before relying on unattended jobs.
2. On a trusted workstation use a current official rclone and a fresh private config, for example `rclone --config "$HOME/private/rclone.conf" config` in an existing 0700 directory with `umask 077`. Create a remote called `vault`, choose Google Drive, supply this client's details interactively and explicitly choose **drive.file**. The default full Drive grant is too broad. Leave the root ID blank initially. Approve only the intended account, client and file-level consent in the browser. Avoid command arguments, shell history, screen recordings, debug dumps and pasting secrets into chat. Use a private terminal because rclone's setup can display credentials.
3. Use [rclone's headless setup](https://rclone.org/remote_setup/) to securely transfer only that dedicated config to the host. Protect it with mode 0600 in a 0700 directory, writable by the dedicated user for refresh. Treat it as a bearer credential. This adapter needs a plain rclone INI file in a protected location and strips inherited rclone environment overrides. Use filesystem encryption for secrets at rest. Never add the file to this repository.
4. Create a **new, uniquely named folder through that exact remote**, for example `rclone --config /private/rclone.conf mkdir vault:project-archive-01`. Use a fresh config for each host when grants require separation. Set `backup.destination` to `"vault:project-archive-01"` and `backup.rcloneConfig` to `"/private/rclone.conf"`. Remote names use letters, digits, underscores and hyphens. Choose simple ASCII folder names. A remote requires a named subpath. Start with a disposable export and test upload, listing, verification and restore before touching real data.

**An existing folder created in the Drive website is not automatically available to this client.** A root folder ID is a navigation setting, never an OAuth restriction or grant. The ordinary rclone `drive.file` workflow sees files and folders created by its client. Aligator has no Google Picker flow. Keep the existing web folder separate unless access has been independently established. Do not silently broaden scope if a folder is missing. Moving to another client ID or revoking access can make old files invisible to rclone. Preserve the original recovery configuration and an independent copy.

The agent checks the config before starting a job and before each rclone command, including local rclone transfers and optional quota reads. Use a normalized absolute path without `.` or `..` components. The file and its immediate directory must meet the ownership and mode requirements above. The agent rejects hard-linked files, symlinked files and symlinked private directories. Higher directories must be owned by root or the agent. Shared writable ancestors require the sticky bit. The agent permits root-owned aliases directly under the filesystem root, such as macOS `/var`, and passes the resolved path to rclone.

The agent opens the file without following its final link and rechecks the private directory’s identity between commands. This allows rclone to replace the file when refreshing a token. Keep every ancestor trusted and audit any additional filesystem ACLs. The checks cover POSIX ownership and mode bits. The child process opens the path independently, so these checks cannot prevent a privileged process or another process with the same user ID from changing it during use.

For a named remote, the adapter also checks for `type = drive` and `scope = drive.file`. These checks cannot prove the scope of an existing token. Inspect actual consents and use a fresh dedicated client. Any agent with that authorization may modify or delete accessible files, including files of other jobs sharing the client. Separate folders and encryption keys alone cannot prevent deletion. Keep a second, independently controlled copy.

### Capacity and cost

Google includes [up to 15 GB shared across Drive, Gmail and Photos](https://support.google.com/googleone/answer/9312312). For four hosts each exporting 250 MB daily, using decimal units and excluding overhead, retries and incomplete uploads, budget the following.

| Usage | Calculation | Amount |
| --- | --- | --- |
| Seven recent snapshots each | 4 × 250 MB × 7 | 7 GB |
| One older tested snapshot each | 4 × 250 MB | Up to 1 GB extra |
| Simultaneous uploads before pruning | 4 × 250 MB | Up to 1 GB extra |
| VPS egress over 30 days | 4 × 250 MB × 30 | 30 GB |
| One restore drill per host | 4 × 250 MB | 1 GB downloaded |

Each encrypted part adds 28 bytes plus a separate encrypted index per snapshot. Drive retention uses [Trash](https://rclone.org/drive/#deleting-files), which can continue consuming account space. At this rate even several more days of trashed snapshots may exhaust free capacity. Monitor real storage, review deleted objects separately and check VPS bandwidth charges. The agent never empties account-wide Trash.

[Drive API limits](https://developers.google.com/workspace/drive/api/guides/quotas) list 1,000,000 units/minute/project and 325,000 units/minute/user/project, a pending 1 TiB daily project egress limit, and a 750 GB daily upload limit for Workspace users. Quotas depend on method and account. Recheck before setup. Use the no-cost Standard tier and review higher tier billing changes before opting in. A quota failure leaves an error for review. No storage purchase or fallback to broader access is automatic.

## Integrity, retention and recovery

- **Format.** The agent packs regular file contents into 8 MiB records and stores an encrypted index of relative paths, byte lengths, per-file and per-record SHA-256 digests. Each record uses [Node's AES-256-GCM](https://nodejs.org/docs/latest-v22.x/api/crypto.html#cryptocreatecipherivalgorithm-key-iv-options) with a new 96-bit random IV, a 128-bit tag and authenticated version, snapshot and object name. The index uses the same protection. The format is project-specific and has no independent audit. Storage can see timing, object sizes, IDs and a stable key-derived namespace. Keep a copy of the compatible recovery code.
- **Transfer.** [Immutable rclone copies](https://rclone.org/docs/#immutable) and [one-way checks](https://rclone.org/commands/rclone_check/) compare available transport hashes and sizes. The commit index goes last and is read back. A successful transfer is separate from a restore test. A lost connection can leave a completed remote index despite a reported failure. Review `list` before retrying. It lists index IDs and does not prove integrity.
- **Resume.** Retry `backup` within an hour of capture with the same source path and destination. The agent checks the sealed local staging files and resumes that snapshot at object boundaries. Files that changed after capture are included only on a fresh run. A later attempt drops the old local staging copy and starts fresh. Uncommitted remote fragments may need manual review. An individual interrupted part may be sent again. A stale lock after process death requires checking the PID in `stateDir/lock/pid`, confirming no agent or child is running and removing only that stale lock. Inspect abandoned `upload-*`, `download-*` and especially plaintext `drill-*` directories privately after a crash.
- **Retention.** A local `history.json` binds the writer to its original source path, destination and key. Start a separate state directory and key for a different source or destination. The agent checks the presence and sizes of replacement objects before pruning. Only recorded uploads can displace older copies. It authenticates each old candidate's index and deletes only its exact part names and index. It prunes up to four snapshots per successful job. The local `verified.json` pin preserves the last successful restore from this state directory. A drill of an older copy moves that pin. Keep one writer per vault and key.
- **Failed jobs.** A failed data transfer never invokes pruning. A failed prune can leave a partial index for retry and produces a failure, even if the new upload committed. A missing replacement part, inconsistent inventory or corrupted index blocks normal rotation. Pause scheduled jobs, preserve evidence and verify backups individually. Use a new state directory, key and destination to continue safely if the old inventory cannot be repaired. Untracked copies after interruptions or lost local history require separate review. `retainedCount` counts index files. `retainedBytes` totals matching stored records, including abandoned fragments but excluding Trash and unrelated account data.
- **Restore.** Use `list`, select an ID, and run `restore` into a **new** directory with a trusted private parent. The code downloads encrypted records, authenticates them, reconstructs files with restrictive permissions, syncs them and hashes the written files again. It refuses existing destinations. Wait for completion before accessing output. A failed restore attempts to remove the incomplete directory. A killed process can leave plaintext. `verify` does the same disk round trip in temporary storage and removes it. File ownership, permissions, timestamps, ACLs, sparse layout and extended attributes are not restored. Validate data and reapply metadata separately before any planned cutover.
- **After host loss.** On a clean machine, recover the original key at `stateDir/key` (0600 under 0700), use a separate 0600 config with the original destination and matching limits, and recover the dedicated rclone configuration if applicable. Omit `source` and the schedule. Do **not** run `init-key`. Run `list`, then `verify --offline` and `restore --offline` with the ID and a new location. If Drive client access is lost, recover the encrypted namespace intact through an authorized independent method and point a local directory config at its parent. A lost key makes these copies unusable.

### Select and verify an older snapshot

Use the ID of a known successful job from before the incident. Match it against `list` and the UTC capture time encoded in the ID. Never rely on the newest item simply being present. Adjust paths and replace the example ID before use. The commands below suppress dashboard reports. They still download from the configured storage.

```sh
config=/private/recovery/config.json
node agent/cli.mjs list --config "$config"
id='replace-with-an-older-id'
node agent/cli.mjs verify --offline --config "$config" --snapshot "$id"
node agent/cli.mjs restore --offline --config "$config" --snapshot "$id" --destination /private/recovery/output
```

In this example use a separate state directory such as `/private/recovery/state`. Proceed to restore only after a successful check. `restore` also performs the verification, so running both commands downloads the snapshot twice. Inspect the recovered export timestamp, expected files and application-level checks before planning any cutover. On failure preserve the suspect objects and select another ID. The automated host-loss test removes the original source, agent backup state and every newer snapshot, then lists, verifies and restores the older version with only its own objects and the recovered key.

The rclone test uses the local filesystem adapter with an isolated empty configuration. It interrupts a job by withholding the binary, places one of two encrypted parts in the destination, and confirms the incomplete upload is absent from the index list. A retry through the real binary keeps that part unchanged and restores the staged version despite later source edits. This tests object-level resume and does not exercise Google's transport, consent, quotas or token refresh.
