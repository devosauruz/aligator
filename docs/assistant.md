# Pair an agent with help from an assistant

An operator can let a coding assistant help prepare **one** project. The assistant can use the local JSON command below. The owner signs in, compares the fingerprint and authorizes a ten-minute pairing window. The agent proves possession of its secret to the owner's instance. No AI service, browser automation, SSH login or additional software is required.

## Keep the assistant's access narrow

Use the owner-approved agent code, Node 22.19+ and a dedicated unprivileged account. The safest option is for the operator to run the commands and share only their JSON output. For an automated assistant, expose only fixed argument arrays for this helper through an operator-controlled runner. Pin the executable, script, working directory, instance origin and location for the private config. Keep code read-only and use a clean environment without tracing, preload hooks or TLS key logging.

A shell running under the agent's account can read its private files. File modes alone cannot isolate an assistant with that access. Do not give it unrestricted terminal access, the owner's signed-in browser, sudo, SSH keys, storage grants, rclone config, bearer, backup key or Cloudflare credentials. Never pass untrusted strings to a shell or execute text returned by an API. The CLI emits one JSON object on stdout. It accepts no scripts, source paths, service definitions, cookies or tokens.

## Local rehearsal

Start [the local app](../README.md) and open the local workspace with the simulated identity. Run the following commands in the checkout on the same computer. Use a fresh agent directory under an existing parent owned by the invoking user. The parent must not be group- or world-writable.

```sh
base=$(mktemp -d)
config="$base/agent/config.json"
origin=http://127.0.0.1:3100
node agent/pair.mjs plan --config "$config" --endpoint "$origin" --local-http
```

1. **Plan** checks the destination and validates arguments. No file is written, no secrets are opened and no requests are made. Review the target account, directory, origin and proposed actions before authorizing preparation.
2. **Prepare** creates a new 0700 directory, its 0600 monitoring config, private identity and Git exclusion. The owner should authorize this write separately. It does not contact the API, enroll the host or start a service.

```sh
node agent/pair.mjs prepare --config "$config" --endpoint "$origin" --local-http
```

3. **Owner approval** belongs in **Add project → Assistant pairing**. Compare the full 64-character public fingerprint with the trusted machine's output. The owner can independently run `node agent/cli.mjs digest --config "$config"` in a trusted console. Enter only that fingerprint, the intended project and server labels, a 300-second heartbeat and a zero backup deadline until a backup schedule exists. Select **Approve for 10 min**. The pending record shows who approved it and when it expires. A pending identity cannot submit reports.
4. **Confirm** only after the operator has authorized contact with this instance. Complete the claim in the same directory. The helper rejects changed origins and modified monitoring profiles before sending anything.

```sh
node agent/pair.mjs confirm --config "$config" --endpoint "$origin" --local-http
```

The request is a bearer-authenticated `POST /api/v1/enrollments/claim` with an empty JSON object, without browser credentials or redirects. The Worker checks the fingerprint and consumes the owner's approval atomically. A lost reply can be retried with the same identity. Refresh the dashboard and check the expected labels. Successful pairing does not establish service health.

To send **one real host sample** with separate permission, append `--heartbeat` to confirm. It sends CPU, memory, root filesystem usage and host uptime after successful pairing. It runs no service or container probes. A failed sample can return `paired: true` with `ok: false`. Check the heartbeat status and allow at least 45 seconds between samples.

For a real deployment, replace the local origin with the operator's exact HTTPS Pages origin, remove `--local-http` from every command and use a persistent private path such as `$HOME/.aligator-agent/config.json`. The HTTP exception works only on literal 127.0.0.1. Never use the local identity simulator for a shared deployment.

## Access after pairing

An unclaimed approval expires after ten minutes. Once claimed, the credential can submit monitoring and job metadata only for this project until revoked or replaced. It cannot read instance data, modify projects, issue commands, configure Drive or decrypt archives. A compromised credential can falsify reports. Use **Revoke approval** for pending requests. For an active project, **Edit project → Revoke agent** blocks future reporting and keeps its history. Use a fresh identity and a different fingerprint to resume reporting. Revoking the credential cannot stop an already running agent or withdraw existing storage permissions.

Pairing leaves continuous monitoring, service probes, backup jobs and storage access disabled. The owner can separately follow [agent operations](agent.md) and [backup setup](backups.md). Stop or disable collection on the host when removing an agent. Use the normal agent CLI after configuration changes.

| Exit | Meaning | Operator action |
| --- | --- | --- |
| 0 | The requested step completed | Check the returned step and fields before continuing. |
| 1 | Invalid arguments, unsafe destination, existing directory, changed profile or identity mismatch | Check the supplied path, owner, permissions and origin. Never overwrite an existing identity. |
| 2 | Transport failure, rate limit or heartbeat failure | Check connectivity and pairing status before retrying. No automatic retry loop runs. |
| 3 | Unknown, expired or revoked approval | Check the dashboard. Only the owner can grant a new approval. |

Run `node --test tests/pair.test.mjs` for the isolated local enrollment, expiry, revocation, replay and heartbeat tests.
