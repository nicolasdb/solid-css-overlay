# solid-pod-agent

Connects an AI agent to a Solid Pod: authenticate as the agent's own WebID,
read/write resources, and manage WAC (Web Access Control) permissions.

See `SKILL.md` for the overview and `references/architecture-and-checklist.md`
for the design rationale and things worth deciding before this touches real
Pod data (identity model, WAC vs ACP, backups, notifications, multi-user
scaling, etc.) — read that before deploying.

## Setup

```bash
npm install
cp .env.example .env
# then fill in SOLID_OIDC_ISSUER / SOLID_CLIENT_ID / SOLID_CLIENT_SECRET
```

Getting the client id/secret (Community Solid Server). An agent is a WebID
in its owner's pod, linked to its owner's account, never an account of its
own (solid-kit ADR 010, point 7: CSS makes client credentials only for a WebID
linked to the account asking, and `/onboard/mint` checks the same link). Until
2026-10 this said "create a dedicated account for the agent", which needed a
password nobody uses and put revocation in a second place.
1. In the owner's pod (a person's or a collective's), write the agent's
   profile, `profile/<name>`, readable by everyone, with
   `<#me> a foaf:Agent; solid:oidcIssuer <https://<server>/>.`
2. On `<your-css-instance>/.account/`, logged in as the owner, **link**
   `…/profile/<name>#me` (it links at once: it is in a pod of this account).
3. Open **Client credentials**, name the token, pick that WebID, generate.
   Copy the `secret` now — the server won't show it again.

Then have the Pod owner (Nicolas, or a Singelijn student) grant that WebID
scoped WAC access on the containers the agent should touch.

## A collective's procedures and skill

`procedures/` holds the instructions a collective's agent follows (pull,
confrontation) and a member's agent follows (contribution), written against
this connector's tools; `skills/collectif/` is the generic skill that loads
them. Both moved here from solid-kit on 2026-10-16, so they ship with the
connector they call. The pull itself now runs as code for collectives in the
new layout ("A collective's pull", below); what is next:
[`docs/collective-pipeline.md`](docs/collective-pipeline.md).

## Use directly (Node)

```js
const { getAgentSession, closeSession } = require("./src/auth");
const podClient = require("./src/podClient");
const wacManager = require("./src/wacManager");

const session = await getAgentSession();
const notes = await podClient.listContainer("https://pod.example/notes/", session);
await podClient.writeFile("https://pod.example/notes/today.md", "# ...", "text/markdown", session);
const access = await wacManager.listAgentsWithAccess("https://pod.example/notes/", session);
await closeSession(session);
```

Try it end-to-end with `npm run example` (edit `TARGET_CONTAINER` in
`src/example-usage.js` first).

## Use as an MCP server (Streamable HTTP)

```bash
npm run mcp
```

Starts an HTTP server (default `http://127.0.0.1:3939/mcp`) exposing
`solid_read_resource`, `solid_write_resource`, `solid_append_resource`,
`solid_delete_resource`, `solid_list_container`, `solid_get_permissions`,
`solid_grant_access`, `solid_revoke_access`, `solid_set_public_access`,
`solid_prepare_upload`, and a collective's graph (`graph_query`,
`graph_ingest`, below) as MCP tools over `StreamableHTTPServerTransport`.
This replaces the earlier stdio transport: stdio only works for a
locally-spawned process, and Claude.ai's remote-connector infra needs to
reach the server at a public URL instead (claude.ai's own code sandbox
cannot reach a Pod directly — `403 host_not_allowed`).

Config via env vars:
- `PORT` — default `3939`. Rejected at startup if not an integer in 1–65535.
- `HOST` — default `127.0.0.1`. Binding `0.0.0.0` (needed behind nginx in a
  VPS deploy) disables the SDK's automatic DNS-rebinding protection for
  localhost — set `ALLOWED_HOSTS` to restore it.
- `ALLOWED_HOSTS` — comma-separated `Host` header allowlist, passed straight
  to the SDK. Unset by default (fine on loopback, where protection is
  automatic). Required when `HOST` is `0.0.0.0`; the VPS deploy story sets
  its value.
- `OXIGRAPH_URL` — default `http://oxigraph:7878` (the compose service).
  Never a public address: Oxigraph has no access control of its own.

### A collective's graph

`src/collectiveGraph.js`. The collective's agent loads the Turtle under its
pod's `depots/` and `confrontations/` into Oxigraph (`graph_ingest`: one
named graph per document, named by its pod address, replaced on each
ingest). The collective's agent, a member, or an agent a member declares
with `acl:delegates` (in their profile, or in an extended profile the profile links with `rdfs:seeAlso` / `foaf:isPrimaryTopicOf` inside its own `pim:storage`; `src/memberDelegates.js`), asks it read-only (`graph_query`), over the folders it can read on the pod at
that moment. The query is parsed and regenerated before it is sent; `SERVICE`
and updates are refused, because `SERVICE` escapes the dataset restriction.
`scripts/verify-collective-graph.js` pins all of it against a throwaway
local Oxigraph (usage in its header).

### A collective's pull

`src/collectivePull.js`, `src/snapshot.js`, `src/pullScheduler.js`:
[`procedures/procedure-pull.md`](procedures/procedure-pull.md) steps 0 to 6
as code, acting as the collective's agent (`sc:agent`), with no model in the
path (solid-kit ADR 006 §8). Built for collectives in the new layout only
(entry file `collective.ttl`, ADR 006 §10). A `config.ttl` collective stops
at step 0 ("layout before: pull stays manual until the collective moves") and
nothing is written.

What a pass does:

- **0.** Loads the collective. Stops, writing nothing, when it declares no
  agent or no `sc:feature sc:Sharing`, when it is in the layout before, when
  a property is given in both `sc:` and `hs:`, or when the identity is not
  its `sc:agent`.
- **1.** Needs `collective/snapshots/` to exist (the agent never creates the
  collective's structure). Reads the roster and
  `collective/snapshots/sources.ttl`, creating it when absent.
- **2.** Lists the inbox (`ldp:inbox`) and reads each item not yet processed.
  Only `as:Announce` items count, and nothing in the inbox is ever written
  or deleted. An `as:target` must name this collective: its IRI, its former
  address (the same fragment in `config.ttl` in the same folder), or an IRI
  its description declares `owl:sameAs`. Anything else is
  `not-for-this-collective`. An actor on the roster, or declared by a listed
  member with `acl:delegates`, makes `as:object` a followed source, credited
  to the member. Any other actor waits as `pending-human`. Either way the
  announcement is marked processed. A re-share of the same folder links its
  announcement to the existing source.
- **3.** For each followed source: `member-removed` when the roster no longer
  lists the member, `member-left` when the member's profile (extended
  profile included) no longer declares `org:memberOf` the collective. An
  unreadable profile is reported, and the source is pulled as before.
  A `member-left` source goes back to `followed` (and is pulled in the
  same pass) once the profile declares `org:memberOf` again: someone
  invited by email is on the roster before they press join, and may share
  first. `member-removed` never resumes on its own: the collective
  decided it.
- **4.** Lists each followed folder, going down only into listed, readable
  subfolders. A file URL is its own element. A file's key is the listing's
  `modified` and `size`, or else a HEAD's ETag. An unchanged key means
  nothing is read. A changed key means a GET of the raw bytes and a SHA-256:
  - Same hash as the last snapshot: only the key is updated.
  - Otherwise: the bytes go to
    `collective/snapshots/<nick>/<file-slug>/<YYYY-MM-DDTHHMM>/<original name>`
    with the source's `Content-Type`, then `provenance.ttl`, last.

  Both PUTs carry `If-None-Match: *`, so an existing resource is never
  overwritten (a 412 is reported). `sources.ttl` is updated after each file,
  with `If-Match`.
- **5.** 401/403 on a source: `access-revoked`; 404: `source-gone`; a file
  missing from the listing: `removed-at-source`. None of these is retried.
  A 401 first triggers one re-login and retry, because client-credentials
  tokens expire after about 10 minutes.
- **6.** Returns the report below.

**No read receipts** (since 2026-12-18). The pull writes nothing on a
member's pod. Its trace of a read is the snapshot's `provenance.ttl`, and
the notifier will name the member and the file. Who read a pod, and who
tried, is the provider's log to keep (EPIC9), not the reader's: on MoM's
first pass no member had an `access-log/`, so every receipt failed. A
member's file is read (GET) only when its key changed, so an unchanged
folder costs one listing. `solid_read_resource` still writes its
best-effort receipt until EPIC9 replaces it.

**Interrupted snapshots**: before a snapshot is written, the file's entry in
`sources.ttl` gets `sc:pendingSnapshot <folder>`, cleared once
`provenance.ttl` is written. The next pass checks only those folders:

- a complete one is adopted;
- one holding the file but no `provenance.ttl` is reported once as
  `interrupted-snapshot`, and never completed or deleted;
- an empty one is forgotten.

**Terms written** (`sc:` = `https://w3id.org/solid-collective/vocab#`, ADR
006 §10's English names, reserved, not yet in `vocab.ttl`): `source`,
`member`, `status`, `announcement`, `processed`, `element`, `file`,
`lastKey`, `lastSnapshot`, `sourceKey`, `declaredBy` (read), `via`. Not
in §10's table, new here: `sc:sha256`, `sc:pendingSnapshot`, and the
statuses `pulled`, `pending-human` and `not-for-this-collective`. A
`sources.ttl` written by hand in `hs:` and French is read too. A subject
that gives one property under both names stops the pass.

**Triggers**: the `collective_pull` tool (argument: the collective's address)
runs a pass for the identity calling it. The schedule runs one every
`COLLECTIVE_PULL_INTERVAL_MS` for each collective listed in
`COLLECTIVE_PULL_COLLECTIVES`, as the loaded identity whose WebID is that
collective's `sc:agent` (none: logged once, skipped). Both share one lock per
collective: a second caller gets the running pass's report. Each pass logs
one line of counts.

An announcement does not trigger a pass. It adds a source, once per shared
folder (step 2): nothing in the inbox says that a file was added or
changed, and no message is expected per file. Files added to a followed
folder later need no announcement: the next pass lists the folder and finds
them (step 4). Change notifications (ADR 006 §4, the webhook trigger) are
not built, so the schedule is the only trigger besides the tool; once they
are, the schedule stays as the catch-up for missed ones. On MoM a pass runs
every 5 minutes, so a new file reaches the channel within about 5 minutes.

**The report** is the notifier's input (below); fields are only
added, never renamed. One exception, before any consumer existed:
`receipts` went with the read receipts (2026-12-18). In code, `onPullReport(callback)` and
`lastReport(address)` (`src/pullScheduler.js`) give it:

```js
{
  collective, agent,              // IRIs
  startedAt, finishedAt,          // ISO times
  stopped: null | { step, reason },
  announcements: {
    processed,                    // count, this pass
    pendingHuman: [{ announcement, actor, object, reason }],
    notForThisCollective: [{ announcement, actor, object, target }],
  },
  newSnapshots: [{ member /* nick */, memberWebId, sourceFile, snapshotFolder, file, contentType, size, sha256, change /* "new" | "changed" */ }],
  unchanged,                      // files whose key or bytes had not changed
  statusChanges: [{ source, member, file? /* a file's status */, from, to, at, reason }],
  anomalies: [{ kind, message, ...context }],  // key-absent, interrupted-snapshot, too-large, snapshot-exists, member-without-nick, ...
  notes: [{ kind, message, ...context }],      // not errors: former-address, snapshot-recovered
}
```

**The notifier** (`src/pullNotifier.js`, overlay#88) tells the collective's
channel what each pass brought in, with no model in the path: one message
per pass, POSTed to a Hermes webhook route in direct delivery
(`deliver_only`), which posts it as is. It names each new snapshot's
member and file, new or changed, and each announcement waiting for a
person; never a line of a file. The member hears of the pull through that
same message. A pass with nothing new sends nothing; more than 5 lines end
in "… et N de plus". Anomalies stay out for now: several recur on every
pass and need a dedup first. Routes come from `COLLECTIVE_PULL_NOTIFY`
(below), never from `collective.ttl`, which is public. Each POST is signed
with Hermes's generic V2 HMAC (`X-Webhook-Timestamp` in epoch seconds,
`X-Webhook-Signature-V2` = hex HMAC-SHA256 of `<timestamp>.<body>`). A
429, a 5xx or a network error is retried twice (15 s, then 60 s); Hermes
answers 502 while Matrix is still connecting after a restart. Delivery
never holds the pull. Each outcome goes to the journal (`tool: notify`).

On the Hermes side, a route in the listening profile's `config.yaml`
(under multiplexing, the default profile; the route names the profile
that delivers, and is POSTed at `/p/<profile>/webhooks/<route>`):

```yaml
platforms:
  webhook:
    enabled: true
    extra:
      port: 8644
      routes:
        mom-team-matrix:
          profile: bernard
          secret: ${MOM_TEAM_WEBHOOK_SECRET}
          signature: generic
          deliver: matrix
          deliver_only: true
          prompt: "{text}"
          deliver_extra: { chat_id: "!<room id>" }
```

Not built yet ([`docs/collective-pipeline.md`](docs/collective-pipeline.md)):
derived text (B), the webhook trigger (C), the settle delay of ADR 006 §3,
`as:Undo`.

### Who am I

`solid_whoami` (`src/profile.js`): the WebID this connector acts as, plus the
profile's `pim:storage`, `solid:oidcIssuer` and `foaf:name`. It resolves no
collective and no role (a skill does that from `config.ttl`), writes nothing,
and leaves no read receipt. `scripts/verify-whoami.js` checks the parsing
offline, and a running server when given its URL and the expected WebID.

The server is stateless: each POST `/mcp/<slug>` gets its own transport/server
pair, so there's no session ID and no SSE stream. `GET`/`DELETE /mcp/<slug>`
return `405` accordingly. `GET /healthz` returns `{"ok":true}` for health
checks (deliberately no WebID and no identity count — this endpoint is
unauthenticated).

### Per-person endpoints (Story 8.3)

Claude.ai's *Add custom connector* only exposes a URL and OAuth client
id/secret — no way for it to inject per-request identity headers (verified
absent 2026-07-30). So each team member gets **their own URL path** bound to
their own AGENT credential: `POST /mcp/<slug>`, where `<slug>` is a long,
random, unguessable string — never a person's name, never committed, never
pasted into a shared channel.

**The honest trade-off:** part of the protection here is the *secrecy of the
URL* on top of the WAC token. Anyone who obtains a slug can act as that
person until it's rotated. That is why slugs are CSPRNG-generated
(`crypto.randomBytes`, ≥22 URL-safe chars — see `npm run slug`), why the
identities file is gitignored, and why an unknown/malformed slug gets a
generic 404 that reveals nothing (no hint whether it's a near-miss, how many
identities exist, or any WebID).

**Bare `/mcp` (Story 8.2's single shared endpoint) has been removed.** It
would have kept exactly the shared-identity shape this story exists to
eliminate. If you want the old single-identity behavior, configure it as one
entry in `identities.json`.

Config lives in `identities.json` (gitignored) next to `package.json`, keyed
by slug:

```bash
cp identities.example.json identities.json
chmod 600 identities.json
npm run slug   # generate a slug for each person
# then edit identities.json — one entry per person
```

Each entry needs `clientId`, `clientSecret`, `webId`, and `label` (see
"Getting the client id/secret" above — do this once per person, against
*their own* Solid account, never a shared one). All identities log in once
at boot with `keepAlive: true`; if **any** fails, the whole process refuses
to start and names the failing identity's *label* (never its slug or secret)
in the error.

**Adding a person (primary route, Story 7.9):** they sign in to the backoffice
themselves, open **You → Your agents**, and on an agent click **Connect to
AI**, then **Make the connector URL** (solid-backoffice 0.2+). No config edit, no restart, no operator —
the backoffice's `/onboard/mint` endpoint (mounted here, proxied in via
`pod.nicolasdb.eu/onboard/`, `hetzner-gateway` repo) mints the CSS credential,
generates the slug, and writes `identities.json` itself, atomically and
validated against the same rules boot uses. Picked up by the lazy identity
path (8.6.1) on that person's very next request — no restart.

**The mint gate (Story 7.12):** `/onboard/mint` only mints against a WebID
the caller's account has actually **linked** (`controls.account.webId`),
matching CSS's own `CreateClientCredentialsHandler` (`isLinked`), not pod
ownership — a WebID merely sitting under a pod you own but never linked is
refused before any CSS call is made. Two things must both be true for a
WebID to mint and then actually authenticate: it must be **linked** to the
account (mint gate), and its profile document must be **publicly
dereferenceable** (the resource server fetches it anonymously for
`solid:oidcIssuer` — a private document fails authentication with an opaque
error at token-use time, not at mint time). The backoffice's **Agent
identities** flow (You → Your agents → New agent) guarantees both when it creates an
identity; a hand-made WebID document does not unless you check both
yourself.

**Revoking a person (primary route, Story 7.9):** same screen, "Revoke" — a
UI action, not a file edit. Removes the WAC grant, deletes the CSS
credential, evicts the in-memory session, and tombstones the row (kept, not
deleted, so the record that a grant existed is never lost). See
`src/onboardRouter.js` for the three-step ordering and why it's ordered that
way (revocation is an *authorization* act, not a credential-deletion act —
see the story's Dev Notes on why deleting a CSS credential does not kill an
already-issued token).

**The manual path still works** (config edit + restart) for anything the UI
doesn't cover yet, or when you'd rather not go through a browser:
- *Add*: mint a client-credentials token for their WebID, generate a slug
  (`npm run slug`), add an entry, restart.
- *Remove*: delete their entry, restart.
- *Rotate (a slug leaked)*: generate a new slug, move the same
  `clientId`/`clientSecret`/`webId`/`label` under it, delete the old entry,
  restart, and tell the person their connector URL changed.

`identities.json` is now a **read-write** bind mount in `docker-compose.yml`
(it was read-only through Story 8.6.1) — the mint/revoke endpoints write it
in place. If you're editing it by hand while the connector is running,
prefer the UI path where possible; a hand-edit racing an in-flight
mint/revoke is not covered by `identityRegistry.js`'s in-process write
serialization (that only serializes writes *within this process*).

Startup logs one line per identity with the authenticated WebID — never a
slug, client id, or secret. Grep a boot log to confirm this yourself,
including on a forced-failure path (e.g. a deliberately wrong secret).

The Solid login for every configured identity happens once at process
startup (`keepAlive: true`) and is reused for every request to that
identity's slug — not re-done per call.

Local verification (a real MCP client handshake, not just curl):

```bash
npm run mcp &
node scripts/verify-http.js http://127.0.0.1:3939/mcp/<a-configured-slug>
```

This runs `initialize` → `tools/list` → one read-only `tools/call`
(`solid_list_container`) against the running server using the SDK's own
`Client` + `StreamableHTTPClientTransport`. Connect via `127.0.0.1`, not
`localhost` or a LAN IP — the DNS-rebinding protection rejects a mismatched
`Host` header otherwise.

To prove isolation between two identities (not just assert it), configure
two slugs and run:

```bash
node scripts/verify-isolation.js <slugA> <slugB> <a-resource-url-only-B-can-read>
```

This has A read its own resources, has B write+read a private resource, then
confirms A is **denied** on that same resource with 8.2's actionable error
text (not a stack trace) while still reaching its own resources fine.

**Public exposure (TLS, nginx, systemd, rate limiting, Anthropic IP
allowlist, audit journal) is a separate VPS-deploy story (8.4) — do not
point this straight at the internet off the back of local verification
alone.** Note for that story: slugs live in the URL path, so nginx/systemd
access logs will capture them by default — that turns a routine access log
into a credential store, so 8.4 needs deliberate log filtering.

## Deploying on a VPS

Split below by [Divio](https://docs.divio.com/documentation-system/) quadrant:
**Reference** (facts to look up), **How-to** (steps for a known task), and
**Explanation** (why it's built this way). Don't mix them back together when
editing — a fact and its rationale can live in different sections and link
to each other instead.

### Reference

Env vars (`mcp-connector/.env`, never committed):

| Var | Default | Notes |
|---|---|---|
| `PORT` | `3939` | Rejected at startup if not an integer in 1–65535. |
| `HOST` | `127.0.0.1` | `0.0.0.0` in the VPS container; disables the SDK's automatic DNS-rebinding protection. |
| `ALLOWED_HOSTS` | unset | Required once `HOST=0.0.0.0`. Live value: `solid-mcp.nicolasdb.eu,mcp-connector:3939,mcp-connector` — public hostname **first**, the compose healthcheck reads element 0. |
| `AUDIT_LOG_PATH` | `/app/audit/journal.jsonl` | Inside the container, on the `mcp-audit` named volume. |
| `AUDIT_LOG_MAX_BYTES` | `10485760` (10 MiB) | Active file rotates to a single `.1` backup past this size. |
| `COLLECTIVE_PULL_COLLECTIVES` | unset | Comma-separated collective addresses (`…/collective.ttl` or its IRI) this connector pulls on a schedule. Unset: no scheduled pull (the `collective_pull` tool still works). |
| `COLLECTIVE_PULL_INTERVAL_MS` | `300000` | Time between scheduled passes; `0` switches the schedule off. Rejected at startup if not a whole number. |
| `COLLECTIVE_PULL_MAX_BYTES` | `52428800` (50 MiB) | Files larger than this are reported, not snapshotted. Rejected at startup if not a positive integer. |
| `COLLECTIVE_PULL_NOTIFY` | unset | Where each pass's message goes: `<collective> <route URL> <secret>`, entries separated by `;`. The secret is the Hermes route's HMAC secret: a secret, never logged. A malformed entry is skipped with a warning. Unset: no message. |

File/volume/path facts:
- `identities.json` — server-authored on the VPS (excluded from `make
  vps-push`'s rsync, never round-trips through the repo), one entry per
  person (`clientId`, `clientSecret`, `webId`, `label`), must be owned by
  uid 1000.
- `mcp-audit` — named Docker volume, not a bind-mount (a bind-mount under
  the repo path would be deleted by `rsync --delete-after`). Journal line
  shape: `{ts, label, tool, resource, outcome}` — never a slug, client id,
  secret, or token.
- nginx vhost: `hetzner-gateway/nginx/conf.d/11-solid-mcp.conf` — **separate
  repo**, not `pocpod0/infra/` (which has no nginx content at all). TLS on
  `solid-mcp.nicolasdb.eu`, `access_log off`, `limit_req`, IP allowlist.
- Allowlist: Anthropic outbound `160.79.104.0/21` (not the `/23` inbound
  range), `127.0.0.1`, `172.16.0.0/12` (Docker bridge), this host's own
  public IP. Everything else: `deny all` → 403.

### How-to

**Deploy a code change:**
```bash
make vps-push      # pocpod0 repo: syncs mcp-connector/, guards identities.json + node_modules
make vps-deploy    # rebuilds + restarts mcp-connector via docker compose
```
nginx/TLS changes are a **separate** repo and deploy: `hetzner-gateway`'s
own `make vps-deploy` (rsync + `nginx -t` + restart).

**Add / rotate / remove a person:** see "Per-person endpoints" above —
mint client credentials against their own Solid account, generate a slug
(`npm run slug`), edit `identities.json` on the VPS directly (it's
server-authored, not pushed from a checkout), restart.

**Connect an on-host client (Hermes, or any MCP client on the same
Docker daemon) — use the internal path, not the public URL:**
```yaml
services:
  hermes:
    networks: [default, gateway]

networks:
  gateway:
    external: true
```
```
http://mcp-connector:3939/mcp/<slug>
```

### Explanation

- **Docker compose, not systemd.** The brief assumed a systemd unit; the
  VPS has no host `node`/`npm`, every other service on the box is already a
  container, and nginx already routes to containers by name over the
  `gateway` network. A systemd unit would mean installing and maintaining a
  host Node toolchain for one process — decided against with Nicolas
  2026-07-31, recorded as a deliberate brief deviation.
- **The IP allowlist is nginx-level, not a UFW firewall rule.** UFW opens
  443 for the whole host, shared with `pod.nicolasdb.eu` and four other
  vhosts — restricting it there would take all of them down. Per-`server`-
  block in nginx is the only layer that can restrict just this vhost.
- **The internal path bypasses nginx entirely, on purpose.** Hermes and any
  other on-host container reach `mcp-connector:3939` directly over the
  `gateway` Docker network — no TLS termination, no allowlist entry needed
  per client, and critically, **no slug ever reaches an access log**,
  since nginx is never in the request path. This is why AC6 required
  proving the internal path live, not just asserting the network exists.
- **`entrypoint.sh` + `gosu`, not a one-off `chown`.** Docker creates a
  fresh named volume root-owned by default, which EACCES's every audit-
  journal write from the non-root `node` user the container runs as. A
  manual `chown` fixes it once; `entrypoint.sh` (`chown -R node:node
  /app/audit` as root, then `exec gosu node "$@"`) fixes it on *every* boot,
  so the volume self-heals after any future recreate instead of silently
  breaking again.

## Installing as a Claude skill

This folder follows the Claude Skill format (`SKILL.md` + `src/` + `references/`).
If you want Claude itself to have this available in future HyperScope
sessions, it can be saved as a skill directly from here.
