# solid-css-overlay

A stock [Community Solid Server](https://github.com/CommunitySolidServer/CommunitySolidServer)
with our identity pages baked in, published as an image a collective runs
without building anything:

```
solidproject/community-server:7.3.0            stock, one upstream fix (css-patches/)
  └─ ghcr.io/nicolasdb/solid-css-overlay:7.3.0-13
       the pages (welcome, log in, sign up, consent, account, create pod, .md),
       the "pod" skin, a secure config, pods as subdomains, three components
       (pod-name-guard, account-admin, login-hint)
         └─ an instance: compose.yml + .env + overlay/ (its skin and words)
```

plus `ghcr.io/nicolasdb/solid-mcp-connector:7.3.0-13`, the MCP connector an
instance runs next to it for its agents.

Every instance stays a plain Solid server: a WebID from another provider works
there, only without this overlay's extras.

## What the image changes, and what it does not

| | |
|---|---|
| **Pods are subdomains** | `https://<name>.<server host>/`, WebID `https://<name>.<server host>/profile/card#me`. The default for every new instance. |
| **Pod names are checked** | `PodNameGuard` (`pod-name-guard/`) refuses, with a 400 the form shows, a name that cannot be a hostname (`open_fab`, 64+ characters, a hyphen at either end) and reserved names (`www`, `mcp`, `api`, …: `config/instance.json`). CSS alone checks only that the name is not empty. The form runs the same check first. |
| **The app can say which WebID it wants** | An app that sends the standard OIDC `login_hint=<WebID>` gets that WebID preselected on the consent page, when it is one of the signed-in account's WebIDs (`login-hint/`). Any other hint changes nothing, and nothing is granted for it: the person still presses Authorize. Stock CSS ignores the hint. |
| **Accounts can be listed and deleted** | From the server's terminal: `scripts/admin.sh` opens a TUI that lists every account, then sorts, filters, selects and deletes them with their pods. The pod names come free again. Stock CSS does neither. [`docs/admin/`](docs/admin/README.md) |
| **Authentication is stock** | DPoP and Bearer only. pocpod0's `UnsecureWebIdExtractor` is not in the image. |
| **The welcome page** | Ours, or the vertical's from its design-system repo, put at the root at every start (`start/welcome.js`). |
| **The root is public read only** | The root `.acl` written on first start (`overlay/root/.acl`) lets the public read the root, not write to it. Stock gives the public Read, Write, Append and Control there. First start only: an older instance fixes its own, [`docs/root-acl.md`](docs/root-acl.md). |
| **The README a new pod starts with** | Ours: what is in the pod, what is public, how sharing and agents work, no Databrowser. Or the vertical's, from the same repo. |
| **CSS itself** | Untouched, with one temporary exception. Files are added where stock CSS already looks (`templates/`), plus one config and four components (solid-kit ADR 012 says why the second, ADR 016 why the third, `docs/adr-drafts/invite-by-email.md` the fourth). |
| **One upstream fix, until CSS releases it** | CSS 7.3.0 stops every hour or so when it cleans up expired login sessions (CSS issue #2297). The image replaces one stock file with the upstream fix (PR #2298), nothing more: [`css-patches/`](css-patches/), [solid-kit ADR 014](https://github.com/nicolasdb/solid-kit/blob/main/docs/adr/014-temporary-upstream-patch-css-lock-wrapper.md). It goes away with the first CSS release that has the fix. Check a server: `docker exec <container> cmp /opt/css-patches/2297-lock-wrapper/LockingResourceStore.js /community-server/dist/storage/LockingResourceStore.js` prints nothing when the fix is live. |

`config/suffix.json` keeps pods as folders (`https://<server>/<name>/`), for an
instance that already has pods that way. **An instance never switches between
the two**: with the file backend, subdomain mode reads the folder `data/alice/`
as `alice.<host>` and moves the root to `data/www/`, so every existing WebID,
ACL and link would point at something else.

## Install from scratch

On a VPS with Docker and a gateway container (Caddy or nginx) on a Docker
network the instance joins. `docs/handoff-mapsofmaking.md` is this section
applied to one VPS, step by step.

1. **Choose the server's address**, once: it is in every WebID. It needs a host
   of its own, since pods are its subdomains: `https://pod.mapsofmaking.org/`
   gives `https://openfab-bxl.pod.mapsofmaking.org/`. (The bare domain works
   too, if nothing else lives on it.)
2. **DNS**: `pod` and `*.pod` (A, and AAAA if the VPS has IPv6) to the VPS.
   Check: `dig +short A anything.pod.<domain>` answers the VPS's address.
3. **An API token for the DNS host**, for the wildcard certificate (below).
4. **The instance**, CSS first. It is a checkout of this repo at the tag it
   runs, used from `instance-template/`: its compose stays in its own repo,
   and an update is a `git checkout`. **The checkout is never edited**: what
   the instance adds there (`.env`, `email.env`, `mcp-connector/`) is git-ignored, and its
   own look lives in another repo (step 8). One checkout per function, named
   after the instance (Maps of Making: `mom-pods`, `/srv/mom-pods`).
   ```sh
   git clone --branch v<version> https://github.com/nicolasdb/solid-css-overlay /srv/<instance>   # the latest release, e.g. v7.3.0-13
   cd /srv/<instance>/instance-template
   cp .env.example .env                       # every value; the comments say what
   mkdir -p mcp-connector && echo '{}' > mcp-connector/identities.json && touch mcp-connector/.env
   chown 1000:1000 mcp-connector/identities.json mcp-connector/.env   # the connector runs as uid 1000
   chmod 600 mcp-connector/identities.json mcp-connector/.env         # it refuses a looser mode
   docker compose pull && docker compose up -d css
   ```
5. **The gateway**: `instance-template/Caddyfile.tmpl` for Caddy,
   `instance-template/gateway-vhost.conf.tmpl` for nginx; fill the
   placeholders, add it to the gateway's config, reload.
6. **Check**:
   - `https://pod.<domain>/` shows the welcome page; sign up, create a pod;
   - `curl -sI https://<pod>.pod.<domain>/ | grep -i pim` shows
     `<http://www.w3.org/ns/pim/space#Storage>; rel="type"`;
   - a pod named `open_fab` is refused;
   - `scripts/check-overrides.sh '' https://pod.<domain>` is OK.
7. **The connector** (skip without agents: it runs only when `.env` says
   `COMPOSE_PROFILES=connector`, so a plain `docker compose up -d` starts CSS
   alone, and `provider.json` then does not offer it). It boots with no
   identities, serving `/onboard/` only.

   **An agent is a WebID in its owner's pod, linked to its owner's account**
   (solid-kit ADR 010, point 7). The owner is a person or a collective (a
   collective has its own account and pod); the agent has no account or pod
   of its own, and works where it was granted access. CSS makes client
   credentials only for a WebID linked to the account asking, and the
   connector's mint gate checks the same link, so revoking is one place.
   The backoffice does all of this from one button. By hand, as the owner:
   1. In the owner's pod, write the agent's profile document,
      `profile/<name>` (Turtle, readable by everyone), with
      `<#me> a foaf:Agent; solid:oidcIssuer <https://pod.<domain>/>.`
   2. On the account page (`/.account/`), **link** `…/profile/<name>#me`: it
      links at once, being in a pod of this account.
   3. Still there, make **client credentials** for that WebID; copy the
      secret, shown once.
   4. On the VPS, the agent's slug and its entry in
      `mcp-connector/identities.json` (`identities.example.json` in the
      connector shows the fields):
      ```sh
      docker compose run --rm --no-deps mcp-connector node scripts/gen-slug.js
      ```
   Then `COMPOSE_PROFILES=connector` in `.env` and `docker compose up -d`;
   its URL is `https://mcp.pod.<domain>/mcp/<slug>`. The slug is a bearer
   credential: whoever has the URL acts as the agent.

8. **The instance's own look** (optional; without it, the generic pages and
   the "pod" skin): it comes from **its vertical's design-system repo**
   (solid-kit ADR 011): the kit skin in `skins/kit/`, shared with the
   backoffice, and the pods' own words in a folder `pods/`, started from
   `overlay-template/`. That folder's `compose.override.yml` mounts them; the
   checkout's `.env` loads it:
   ```sh
   git clone <the design-system repo> /srv/<vertical>-design-system
   # in /srv/<instance>/instance-template/.env:
   COMPOSE_FILE=compose.yml:/srv/<vertical>-design-system/pods/compose.override.yml
   DESIGN_SYSTEM=/srv/<vertical>-design-system
   ```
   then `docker compose up -d`. Nothing is built; a change of look is a commit
   there, `git pull`, `docker compose up -d --force-recreate css` (a plain
   `up -d` keeps the old container and files). `overlay-template/README.md`
   has the details.

### What this instance offers: `/.well-known/css/provider.json`

Written by the image at every start (`start/describe.js`), from its version
and the instance's environment, and served on the server's host (solid-kit
ADR 010). Apps read the WebID's `solid:oidcIssuer`, fetch this, and offer what
it lists; stock CSS has no such file, which means "nothing beyond Solid".

```json
{ "software": "solid-css-overlay", "version": "7.3.0-13", "layout": "subdomain",
  "capabilities": { "account": { "path": "/.account/" },
                    "onboard": { "path": "/onboard/" },
                    "connector": { "url": "https://mcp.pod.example.org/" } } }
```

- `layout`: `suffix` when `CSS_CONFIG` is `config/suffix.json`, else
  `subdomain`. The same start writes `scripts/pod-layout.js` for the pages,
  which a suffix instance no longer mounts.
- `onboard` and `connector` are listed only with the connector profile on
  (`COMPOSE_PROFILES=connector`), the connector's URL from `MCP_PUBLIC_BASE`.
  A capability not listed is not offered.
- `register` is listed only with `OPEN_REGISTRATION=true` in the instance's
  `.env` (ADR 010 amendment, point 9): `{ "path": "/.account/", "podNames":
  "<layout>" }`. It says an app on the same site may create accounts here; it
  does not open anything (CSS always lets anyone sign up), so turn it on once
  the gateway rate-limits `/.account/` (point 11). No entry, no creation
  offered: the app sends the person to the provider's own sign-up page.
- `apps.backoffice` is listed only with `BACKOFFICE_URL` set (https, ADR 010
  amendment, point 12): `"apps": { "backoffice": { "url": "https://backoffice.example.org/" } }`.
  Beside `capabilities`, not in it: an app next to the server, not something
  the server does. The stock welcome page then turns "Create an account" into
  "Start here" to it, and an account page with no pod points to it (not while
  an app is waiting for the sign-in). A welcome page an instance mounts from
  its design-system repo gets neither: it names its apps itself.
- `invite` is listed only when the instance can send mail (`SMTP_HOST`), has a
  backoffice (`BACKOFFICE_URL`) and lets one call (`INVITE_CORS_ORIGINS`):
  `"invite": { "endpoint": "https://pod.example.org/.account/invite/" }`, an
  absolute URL. See "Invite a person by email" below. No entry, no invitation
  offered.
- **A public contract**: fields are only ever added, never renamed or removed.
  It grants nothing: the connector keeps `ONBOARD_CORS_ORIGINS`.
  `scripts/check-overrides.sh` checks it is served and agrees with
  `pod-layout.js`.

### Email: "Forgot your password?"

Without a mail server, CSS cannot send the reset link: the page answers
"No email server is configured." and a forgotten password locks its owner
out of their pod for good. To send it, in `instance-template/`:

```sh
cp email.env.example email.env && chmod 600 email.env   # then fill it
docker compose up -d css
```

`SMTP_HOST`, `SMTP_PORT` (587), `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`; the
example has Resend's values. Its own file, not `.env`, because it holds a
password; Compose reads it only if it exists. At every start the image
(`start/email.js`) writes CSS's sender from them, the stock
`BaseEmailSender`, or stock's "no email server" when `SMTP_HOST` is empty.
The start log says which: `[solid-css-overlay] email: ...`. `SMTP_HOST` set
with a value missing stops the start, so a broken sender is seen at deploy,
not by someone locked out.

- **STARTTLS only** (587, 2587): stock CSS passes host, port and login to
  nodemailer and nothing else, so implicit TLS (465) cannot be set.
- `EMAIL_FROM`'s domain must be one the SMTP service may send for (SPF and
  DKIM in its zone).
- The values are in the container's environment: `docker inspect` shows
  them to whoever may run it (the `docker` group is root-equivalent anyway).
- The mail is `overlay/templates/identity/password/reset-email.html.ejs`;
  the link works 15 minutes, once (stock). CSS answers the same whether the
  email has an account or not.

### Wildcard certificate (DNS-01)

`*.pod.<domain>` can only be issued through a DNS challenge: the gateway writes
a TXT record in the domain's zone, so it needs an API token for the DNS host,
not access to the server. Being admin of the domain is enough; the VPS can be
anywhere. For a domain at **OVH**:

1. **The token**, at <https://eu.api.ovh.com/createToken/> (endpoint `ovh-eu`),
   with these rights only, so it can touch this one zone's records and nothing
   else (replace the domain):
   ```
   GET    /domain/zone/mapsofmaking.org/record
   POST   /domain/zone/mapsofmaking.org/record
   GET    /domain/zone/mapsofmaking.org/record/*
   PUT    /domain/zone/mapsofmaking.org/record/*
   DELETE /domain/zone/mapsofmaking.org/record/*
   GET    /domain/zone/mapsofmaking.org/soa
   POST   /domain/zone/mapsofmaking.org/refresh
   ```
   Validity: unlimited, or the certificate stops renewing when it expires. It
   gives three values (application key, application secret, consumer key):
   they go on the VPS only, never in a repo or a chat.
2. **Caddy**: stock Caddy has no DNS module. `gateway-caddy/Dockerfile` builds
   the same Caddy with `caddy-dns/ovh`; the gateway's compose builds from it
   instead of pulling `caddy`. The four values reach the container as
   environment variables, from an env file next to the gateway's compose
   (`chmod 600`, git-ignored):
   ```sh
   OVH_ENDPOINT=ovh-eu
   OVH_APPLICATION_KEY=…
   OVH_APPLICATION_SECRET=…
   OVH_CONSUMER_KEY=…
   ```
   `Caddyfile.tmpl` uses them. Caddy then gets and renews the wildcard by
   itself, and serves `mcp.pod.<domain>` from it too (Caddy 2.10 and later).
   Check: `docker exec <caddy> caddy list-modules | grep ovh`.
3. **nginx**: certbot's `certbot-dns-ovh` plugin, with the same values in
   `/root/.secrets/ovh.ini` (`chmod 600`):
   ```ini
   dns_ovh_endpoint = ovh-eu
   dns_ovh_application_key = …
   dns_ovh_application_secret = …
   dns_ovh_consumer_key = …
   ```
   One certificate for both names:
   ```sh
   docker run --rm -v /etc/letsencrypt:/etc/letsencrypt -v /root/.secrets:/secrets:ro \
     certbot/dns-ovh certonly --dns-ovh --dns-ovh-credentials /secrets/ovh.ini \
     --dns-ovh-propagation-seconds 120 \
     -d pod.mapsofmaking.org -d '*.pod.mapsofmaking.org'
   ```
   Renewal runs the same plugin (`certbot renew`, same volumes): the http-01
   webroot renewal other sites on the gateway use cannot renew a wildcard.

Another DNS host: the matching `caddy-dns/*` module or `certbot-dns-*` plugin,
same shape.

### The welcome page

It is the root container's `index.html`: the server's home page, where a
vertical lists its family of apps. It comes from the `pods/` folder of the
vertical's design-system repo (`pods/welcome/index.html`, mounted by its
`compose.override.yml`), or, without one, the image's generic page, which
names no app.

Stock CSS writes it into the data on first start only. Since 7.2.0-10 the
image puts it there again at **every start** (`start/welcome.js`, which logs
what it did). A new image version reaches the server with the usual update; a
new page in the design-system repo with `git pull` there and
`docker compose up -d --force-recreate css` (a plain `up -d` keeps the
container). Before, it was copied in by hand with `docker compose cp`.

It is the instance's page, not a document people edit: one changed through
Solid is replaced at the next start. Edit it in the design-system repo.

Why not served from the image at every start (`static-root.json`): CSS 7.2
matches static files on the path alone, ignoring the host, so with subdomain
pods `GET /` on **every pod** answered the welcome page, Turtle requests
included, and no app could read a pod's root. Checked against the image,
2026-10-14.

## Updating an instance

One command on the VPS, from 7.2.0-11:

```sh
/srv/<instance>/instance-template/update.sh <version>     # e.g. 7.3.0-13
```

`instance-template/update.sh` checks first and changes nothing if a check
fails: the checkout has no edits, the tag exists, and the live welcome page
would not be lost. A page copied in by hand is saved and the script asks.
Then it checks out the tag, sets `CSS_OVERLAY_VERSION` in `.env`, pulls,
recreates the containers and waits until they are healthy and the server
says it runs the new version. If any of that fails, it goes back to the
version it started from the same way. `-y` skips the question, and stops
instead of losing a welcome page. The data volume is never touched. Its
header has the first run, on a checkout older than the script.

An update never changes the root `.acl`: CSS writes it on first start only.
An instance created before the read-only root (#47) fixes it once by hand,
[`docs/root-acl.md`](docs/root-acl.md).

By hand, it is: `git fetch --tags && git checkout v<new>`, the same version
as `CSS_OVERLAY_VERSION` in `instance-template/.env`, then
`docker compose pull && docker compose up -d --force-recreate`. `git diff v<old> v<new> --
instance-template/` shows what changed in the compose and the gateway
templates (a gateway template is copied, so it is updated by hand), and
`git diff v<old> v<new> -- overlay-template/` what changed for the
design-system repo's `pods/` folder. A new stock CSS gives `7.x.y-1`; a new overlay on the same stock, `-n+1`
(`CHANGELOG.md`). A design-system repo that mounts its own copy of a generic file
diffs it against the new version first.

**Trying a version before the others get it.** A release starts as a
pre-release tag on its PR's branch, `v<version>-rc.<n>` (`v7.2.0-10-rc.1`),
which publishes both images as `<version>-rc.<n>`. One instance runs it
first, pod.nicolasdb.eu, updated as above
(`update.sh 7.2.0-11-rc.1`). Once it holds there, the PR is merged and `main` tagged
`v<version>`, which every other instance (Maps of Making, ...) takes. A
pre-release tag never goes on `main`, and an instance other than the trial
one never runs one. Going back is `update.sh <previous version>`.

## Accounts and pods: what CSS does and does not do

Checked against the CSS 7.2.0 source, 2026-10-21. How long sign-ins last,
and why people are asked again: [`docs/faq.md`](docs/faq.md).

**An account with no login is removed after 30 minutes.** Signing up makes
the account first and the email/password second. If nobody adds a login
within 30 minutes (someone closes the page halfway), CSS removes the account
by itself (`BaseLoginAccountStorage`, 1800 s). It is the only deletion CSS does.

**CSS 7.2 cannot delete an account or a pod.** Its account API deletes:
- a login, never the last one;
- client credentials;
- a WebID link;
- a pod owner.

Nothing in stock deletes the account or the pod, so a pod name, once taken,
stays taken.

**The image adds listing and deletion, from the server's terminal** (since
7.3.0-4, solid-kit ADR 012). From the instance's checkout:
```sh
scripts/admin.sh            # TUI: list, sort, filter, select, delete
```
Being able to run it is the permission (ssh and docker): there is no admin
password and no admin list. Tutorial, how-to, reference and explanation are in
[`docs/admin/`](docs/admin/README.md). Self-service "Delete my account", the
right to erasure, comes next (`ROADMAP.md`).

**Resetting a test instance** deletes every account and pod at once, in
`instance-template/`:
```sh
docker compose down -v && docker compose up -d
```
Still the quickest way to start a test instance over; one account at a time
is `scripts/admin.sh` above. It removes the `<INSTANCE_NAME>_css-data` volume and the connector's audit
volume. The welcome page is rewritten on the next first start. Put
`mcp-connector/identities.json` back to `{}` too: its agents' accounts are
gone. **Never on an instance with real accounts.**

### Invite a person by email

A collective owner signed in to the backoffice invites a person by typing an
address. The backoffice (another origin, same site) POSTs `{ "email",
"collective" }` to `/.account/invite/` with the account cookie, and the server
sends that address one mail with a link to
`<backoffice>/?collective=<collective URL>`.

The server creates nothing. On that page the person chooses a username and a
passphrase, which makes their account and pod, or signs in if they have an
account; then they ask to join, and the owner accepts them as usual. The
server never looks up whether the address has an account, so the owner cannot
learn it.

Answers: `202 {}`, `400`, `401`, `403` (not the owner of a collective at that
address), `429 { "error": "account" | "address" | "server" }` (which limit),
`502 { "error": "mail" }` (the mail did not go; it counts for the hour, and
for the other limits too unless the mail server was never reached or refused
the sign-in). The component is `invite/`; the
decision and what was rejected, `docs/adr-drafts/invite-by-email.md`.

Configuration, in the instance's `.env` (`instance-template/.env.example`).
The route exists only with the first three set:

- `SMTP_HOST` and the other mail settings (`email.env`).
- `BACKOFFICE_URL`: the backoffice the mail links to, https.
- `INVITE_CORS_ORIGINS`: the backoffice origins allowed to call, comma
  separated, `https://host` with no path. A start with a malformed origin
  fails with the reason.
- `INVITE_PER_HOUR`: invitations one account may send per hour, default 20.
- `INVITE_PER_DAY`: invitations the whole server may send per day, default 200.
  One account may send a quarter of it.

An instance that mounts its own copy of `config/instance.json` or `suffix.json`
adds the import `css:config/identity/handler/invite.json` to that file itself (the
one `CSS_CONFIG` names); without it the route stays off.

One address gets at most 3 invitations a day, whoever sends them and whatever
its `+tag`. The counts
are on disk, under hashed names, and expire by themselves.

**Who can invite**: the account that owns the pod, when `collective.ttl` or
`config.ttl` at its root declares a collective. Where anyone can sign up,
anyone can write such a file, so the limits above are what protects the
server's mail address. Limit the route and the sign-ups at the gateway as well:
`gateway-vhost.conf.tmpl` has a limit for the route; stock Caddy has none.

## Working on the image

```sh
docker build -t solid-css-overlay:dev .
(cd test && npm ci)                                  # the smoke run's browser
test/try-local.sh 3123                               # subdomain pods
node test/smoke.mjs http://localhost:3123 test/shots/subdomain
POD_LAYOUT=suffix test/try-local.sh 3124             # folder pods
POD_LAYOUT=suffix node test/smoke.mjs http://localhost:3124 test/shots/suffix
# The invite journey runs only with mail: start the sink, then both servers with
#   SMTP_HOST=127.0.0.1 SMTP_PORT=2587 SMTP_USER=u SMTP_PASS=p EMAIL_FROM=smoke@example.org
#   INVITE_CORS_ORIGINS=http://localhost:<port> BACKOFFICE_URL=https://backoffice.invalid/
#   TRY_NETWORK=host
# and each smoke run with SMOKE_SINK=http://127.0.0.1:2599. Without SMOKE_SINK it is skipped.
node test/smtp-sink.mjs &
(cd pod-name-guard && npm ci && npm test)
(cd account-admin && npm ci && npm test)
(cd login-hint && npm ci && npm test)
(cd invite && npm ci && npm test)
(cd mcp-connector && npm ci && npm test)
scripts/check-overrides.sh                           # stock templates we replace, unchanged?
```

Behind a proxy that re-signs TLS: `docker build --secret id=npm_ca,src=<ca.crt> …`.
Where published ports do not answer (some sandboxes): `TRY_NETWORK=host`.
Then **look at the screenshots** in `test/shots/`: a check passes on a page
that is still wrong.

The skin audit (contrast, complete slot set) lives in solid-kit:
`npm run audit -- --skin skins/pod/skin.css`.

| Path | What |
|---|---|
| `Dockerfile` | stock CSS + everything below |
| `config/instance.json`, `config/suffix.json` | the two configs; the comments say why each line differs from stock |
| `overlay/` | the pages: `main.html.ejs`, `main.css`, `pod-ui.js`, `pod-layout.js`, `templates/identity/**`, `templates/pod/base/README$.md.hbs` (a new pod's README), `welcome/`, `doc-view/` (generated from solid-kit, `SOURCE`) |
| `skins/pod/` | the default skin |
| `pod-name-guard/` | component 1: pod names that make valid hostnames |
| `account-admin/` | component 2: list accounts, delete one with its pods (solid-kit ADR 012) |
| `login-hint/` | component 3: the consent page's client info plus the app's OIDC `login_hint`, to preselect that WebID |
| `invite/` | component 4: `POST /.account/invite/`, a collective owner invites a person by email (`docs/adr-drafts/invite-by-email.md`) |
| `admin/admin.js`, `scripts/admin.sh` | the account admin's terminal tool, and its launcher on an instance |
| `upstream-baseline.sha256`, `scripts/check-overrides.sh` | the stock templates `overlay/` replaces, hashed |
| `test/` | `try-local.sh` (runs the image) + `smoke.mjs` (a real browser, both layouts) + `smtp-sink.mjs` (a local catch-all mail server for the invite journey) |
| `instance-template/` | what an instance runs from (its checkout): compose, `.env.example`, `email.env.example`, `update.sh`, the Caddy and nginx gateway templates |
| `overlay-template/` | what the `pods/` folder of a vertical's design-system repo starts from (ADR 011) |
| `start/` | the image's entrypoint: writes `provider.json`, `pod-layout.js`, the email sender, the admin route, the invite route and the welcome page, then runs stock CSS |
| `gateway-caddy/` | Caddy + the OVH DNS module, for the wildcard certificate |
| `docs/` | `admin/` (account admin: tutorial, how-to, reference, explanation), `collectives/` (a collective's own account, WebID on its domain, pod), `faq.md` (sign-in lifetimes, consent), install briefs for one VPS (`handoff-mapsofmaking.md`, `handoff-pocpod0.md`) |
| `ROADMAP.md` | planned features: self-service erasure (the right to erasure), smaller items, what the next stock CSS (8.0) will ask |
| `mcp-connector/` | the connector's source and image |
| `skills/css-instance/` | the method, for Claude Code; never required |
