# Changelog

Versions are `<stock CSS version>-<n>`: a new stock release starts at `-1`, a
new overlay on the same stock adds one. A tag `v<version>` publishes both
images (`.github/workflows/build.yml`).

## Unreleased

- **Deleting an account is refused when it would take something else** (#80).
  With folder pods, deleting an account that owned the server's base URL
  emptied the first pod beside it before stopping. The server now checks every
  pod of the account before the first deletion, and each again just before its
  own. It answers 409, naming what is in the way, when a pod is the base URL
  or in `.internal/`, holds or lies inside a pod that is not the account's, or
  is, holds or lies behind a symbolic link. It also refuses when another
  account's record is damaged or gives no list of pods. With several accounts
  on one command or in the TUI, all are checked first, and one refusal deletes
  none.
- **A pod name taken while its old account is being deleted is left alone.**
  When the old pod's folder was already gone, someone could take the name
  during the deletion, and their new pod was deleted. What stays possible:
  `docs/admin/reference.md`, "What a deletion refuses".
- **`scripts/admin.sh delete … --dry-run`** says how many resources would go
  from each pod and what would be refused, and changes nothing. The TUI shows
  the same numbers before it asks. An option the tool does not know is an
  error.
- **An account whose pod folder is gone can be deleted** (it answered 500).

## 7.3.0-16 — 2026-12-30

- **A useful page when a shared address is not public.** Stock said "Not
  logged in", with links to a list of Solid apps and to server recipes. The
  page now says the address is shared with certain people only, and gives two
  cases: shared with your account, "Sign in to open it", a button to the
  instance's backoffice (`BACKOFFICE_URL`, `?open=<this address>`; without
  one, words and no button); no account or not sure, ask the person who sent
  the link. A private file, a private folder and an address where nothing
  exists read the same. Its header is the server's name only: "Your pod" and
  the link to the welcome page are not for a visitor. The status stays 401,
  and JSON and Turtle answers are stock's. The other stock page with a link to
  the apps list, a sign-in step opened outside a sign-in, lost it too, and an
  error page no longer ends on an empty "Technical details". Three more stock
  templates in `upstream-baseline.sha256`.

## 7.3.0-15 — 2026-12-18

- **Connector: the pull tells the collective's channel what came in**
  (`src/pullNotifier.js`, #88). One message per pass with something new
  ("mom-team · 1 dépôt / • nicolas : « brief.md », nouveau"), POSTed to a
  Hermes webhook route in direct delivery, HMAC-signed (generic V2), no
  model in the path. Routes in `COLLECTIVE_PULL_NOTIFY`, never in
  `collective.ttl`. The report's `newSnapshots` entries gain `change`
  (`new` or `changed`).
- **Connector: the pull writes no read receipts.** It POSTed one into the
  member's `access-log/` for each file read; on MoM's first pass no member
  had that folder, so every one failed. Logging who reads a pod is the
  provider's job (EPIC9); the pull's trace is each snapshot's
  `provenance.ttl`, and the report no longer has `receipts`. The pull now
  writes nothing on a member's pod. `solid_read_resource` keeps its
  best-effort receipt for now.

## 7.3.0-14 — 2026-12-16

- **Connector: a `member-left` source resumes** when the member's profile
  declares `org:memberOf` the collective again, with no new announcement.
  Someone put on the roster by an email invitation before pressing join, who
  shared first, was stuck in `member-left`. `member-removed` still never
  resumes on its own.

- **Connector: the collective's pull runs as code** (solid-kit ADR 006 §8,
  `collective-pipeline.md` A). It covers collectives in the new layout only
  (`collective.ttl`); a `config.ttl` collective stops at step 0 and nothing
  is written. `procedure-pull.md` steps 0 to 6 run as `sc:agent`, with no
  model in the path:
  - announcements are read from the inbox, which is never written or
    deleted. `as:target` must name this collective, or its former
    `config.ttl` address;
  - membership is checked on both sides;
  - each followed folder is listed, and a file is read only when its key
    changed. It is snapshotted only when its SHA-256 changed: exact bytes,
    the source's `Content-Type`, `If-None-Match: *`, then `provenance.ttl`;
  - errors become statuses (`access-revoked`, `source-gone`,
    `removed-at-source`, `member-removed`, `member-left`).

  It writes `collective/snapshots/sources.ttl` in ADR 006 §10's English
  terms under `sc:`, adding `sha256`, `pendingSnapshot`, `pulled`,
  `pending-human` and `not-for-this-collective`. One read receipt is written
  per member file whose bytes are read; a listing writes none.

  There are two triggers: the `collective_pull` tool, and an opt-in schedule
  (`COLLECTIVE_PULL_COLLECTIVES`, `COLLECTIVE_PULL_INTERVAL_MS`, default
  5 min). They share one lock per collective. The size cap is
  `COLLECTIVE_PULL_MAX_BYTES` (50 MiB). The pass's report has a stable shape
  for the notifier to come (`onPullReport`).

- **Gateway Dockerfile: the OVH module is pinned** (`caddy-dns/ovh@v1.1.0`,
  #82). Unpinned, xcaddy took v1.1.1, which requires Caddy 2.11.9, and the
  build against `CADDY_VERSION=2.11.4` failed. Not in either image; for the
  gateways that copy this file.

## 7.3.0-13 — 2026-12-09

- **Consent: the WebID the app asks for is preselected** (`login-hint/`, a
  third component). An app that sends the standard OIDC `login_hint=<WebID>`
  on the authorization request gets that WebID preselected on the consent
  page, over the one this browser chose last, but only when it is one of the
  signed-in account's WebIDs, compared whole. Any other hint, or none, and the
  page behaves as before. Nothing is granted for it: the person still presses
  Authorize. The hint is never shown. `LoginHintClientInfoHandler` extends
  stock `ClientInfoHandler` and adds `loginHint` (an http(s) URL only) to
  its answer; both configs wire it with an `Override` of the stock
  `ConsentHandler` list. Smoke checks both cases.

## 7.3.0-12 — 2026-12-05

- **Consent: the logo no longer leads home** (#73; pick-webid too). During an OIDC
  interaction (`/.account/oidc/…`) the top-left mark is plain branding, not a
  link to the server home, which abandoned the sign-in the app started. Other
  pages keep the link. The login page is unchanged (its address does not say
  whether an interaction is running).
- **Consent: agents fold when the person's card is on another host** (#71).
  The page also reads `<pod>/profile/about.ttl` for each pod of this server
  among the listed WebIDs, and counts `<listed> acl:delegates <listed>` there,
  the subject on any host. Same bounds, no cookies, only this server asked.

## 7.3.0-11 — 2026-12-04

- **Connector: a collective's new layout is read beside the old one** (#69,
  solid-kit ADR 006 §10, proposed). An entry file named `collective.ttl`
  keeps the collective's folders under `collective/`; `graph_ingest` and
  `graph_query` then use `collective/snapshots/` and
  `collective/confrontations/`. A `config.ttl` keeps `depots/` and
  `confrontations/` at the root. One layout per collective, told by the
  entry file's name. A `config.ttl` holding only
  `<#name> owl:sameAs <collective.ttl#name>` is a forwarding note left by a
  move: followed once, never a chain.

- **Welcome: "Start here" opens the backoffice on its sign-up form** (#68,
  #66). The link carries `?start=signup`; a backoffice that does not know it
  shows Sign in, as before. One click less for a newcomer.

- **`creation.md` v1.3** (#67, mom-team practice run on pod.mapsofmaking.org):
  the common agent is advised before the collective's description, and the
  first description declares Sharing.

- **`collectif` skill v2.2, `creation.md` v1.2** (#64), from the OpenFab
  and Syntonie practice run: profiles read with their extended profile;
  questions before the `config.ttl` draft, written once and naming only what
  exists; every file created and pasted, never a template uploaded;
  `members.ttl` as the default roster; the roster's own rules checked by the
  person (the agent cannot read an `.acl`); the common agent chosen before
  the first share; accepting gives every declared agent Read on the roster.
  Procedures aligned on reading a profile and the roster's name, rules
  unchanged (`mcp-connector/procedures/README.md`).

## 7.3.0-10 — 2026-11-27

- **Connector: `acl:delegates` is also read from a member's extended profile**
  (#60, solid-kit ADR 002 amendment). A tier-1 WebID card is a static file no
  app can write, so the delegation lives in `profile/about.ttl` in the pod.
  The reader check now follows `rdfs:seeAlso` and `foaf:isPrimaryTopicOf`
  from the card, one level, only into documents inside a `pim:storage` the
  card declares; an unreadable linked document is ignored
  (`src/memberDelegates.js`).

- **Docs: the shorter path for a collective's WebID** (`docs/collectives/how-to.md`).
  Two paths now: no pod yet (register on the server's page, link, create the
  pod with "A WebID I already have elsewhere": every rule names the WebID;
  Syntonie, 2026-11-26) and a pod already there (OpenFab). The profile follows
  solid-kit ADR 002's amendment (preferences file, type index, links to the
  extended profile `profile/about.ttl`), with how to create it; removing an
  old WebID; "Failed to fetch" in troubleshooting.

## 7.3.0-9 — 2026-11-24

- **Docs: how a collective gets a WebID on its own domain and a pod**
  (`docs/collectives/how-to.md`), written from OpenFab's setup on
  pod.syntonie.be: backoffice sign-up, link the WebID, add it as pod owner,
  name it in every `.acl`, sign in as it; troubleshooting and the shorter
  path. The explanation now says what a pod owner gets: the `.acl` files,
  not the data.

- **A slow start is not a failed update** (instance-template). CSS took
  about 2 minutes to listen on pod.syntonie.be (2 GB VPS), the healthcheck
  gave it 40 s + 10 retries, and `update.sh` rolled a sound 7.3.0-8 back.
  `start_period` is now 180 s and `update.sh` waits up to 360 s. A
  checkout picks it up with its next `update.sh`.

## 7.3.0-8 — 2026-11-24

- **The "Link a WebID" page says what it is** (#54). Stock CSS titles it
  "Create account"; the overlay's copy says "Link a WebID from elsewhere",
  explains the proof step (a line added to the WebID's document, then
  removed) and the login-provider line shown after linking. First used to
  link `https://id.openfab.be/profile/card#me` on pod.syntonie.be.

## 7.3.0-7 — 2026-11-23

- **A fresh instance says where to start** (#51). With `BACKOFFICE_URL`
  in `.env` (https, the instance's solid-backoffice), `provider.json` lists
  `apps.backoffice` (an addition, ADR 010 point 12), the stock welcome page's
  first button becomes "Start here" to it, and an account page with no pod
  says the backoffice sets up the pod and WebID. Before, someone who signed up
  from the welcome page landed on an empty account page with no next step
  (pod.syntonie.be, 2026-11-23). Unset, nothing changes. Instances with their
  own welcome page (Maps of Making, pod.nicolasdb.eu) keep it as it is; they
  get the account page line once they set `BACKOFFICE_URL`. CI's subdomain
  smoke run sets it and checks both pages and the descriptor; the folder run
  checks they say nothing without it.

## 7.3.0-6 — 2026-11-23

- **The server no longer stops every hour** (CSS issue #2297). Stock CSS
  7.3.0 stalls on a lock when it cleans up expired login sessions, then
  crashes with `TypeError: callback is not a function`. The image now carries
  exactly the upstream fix, PR #2298 (open, not released), in
  `css-patches/`: the only change to CSS itself, temporary, decided in
  solid-kit ADR 014. The build fails if the stock file is not 7.3.0's. CI
  runs `test/lock-wrapper.cjs` on the image (must pass) and on stock (must
  fail). A weekly workflow (`upstream-fix-watch.yml`) opens an issue when a
  CSS release has the fix, so the patch can be dropped.

- **The root container is public read only** (#47). The image now writes
  `overlay/root/.acl` (public `acl:Read` on the root, `accessTo` and
  `default`) where stock CSS took its root `.acl`, which gave the public
  Read, Write, Append and Control: scanners had posted probe files into two
  live roots. A template file, no config or code change. **New data volumes
  only**: an existing instance replaces its root `.acl` by hand once,
  `docs/root-acl.md`. CI checks it (`test/root-acl.sh`, both layouts).

## 7.3.0-5 — 2026-11-18

On stock CSS 7.3.0. **The connector reads collectives in the new vocabulary**
(solid-kit ADR 006 §7, amended 2026-11-17). An instance updates the image;
nothing to change in `.env` but the version. The pages and the server are
unchanged: only the connector image differs.

- **`sc:` and `hs:`** (#43). A collective's `config.ttl` is read in
  `https://w3id.org/solid-collective/vocab#` as well as the old
  `https://pod.nicolasdb.eu/hyperscope/vocab#`; `hs:bundleFolder` is now
  `sc:suggestedFolder`. A property given in both namespaces is refused,
  naming both, rather than one picked.
- **The agent is optional.** A collective with no `sc:agent` and no
  `sc:feature sc:Sharing` is membership only: `graph_ingest` and
  `graph_query` refuse it with that reason. An old `hs:` config still needs
  its `hs:agent`, as before.
- **Not in the image, copied by hand** (#42, #43, #44): the `collectif` skill
  v2.1 with its new `creation.md` (a third role, greeting, and a creation
  branch for a collective that does not exist yet), and the procedures pull
  v3, confrontation v4, contribution v4, which stop on a membership-only
  collective. Upload the skill where your agents load it; copy the procedures
  into a collective's `principles/` by ceremony.
- Tests: 14 new cases in `mcp-connector/test/collectiveGraph.test.js`
  (both namespaces, mixed duplicates, no agent).

## 7.3.0-4 — 2026-11-03

On stock CSS 7.3.0. **The image's second component** (solid-kit ADR 012). An
instance updates the image; nothing to add to `.env`.

- **List every account and delete one with its pods, from the server's
  terminal** (#17). Stock CSS does neither, so a pod name once taken stayed
  taken and test rounds could only be cleaned by wiping the volume.
  `scripts/admin.sh`, run from the instance's checkout, opens a TUI in the css
  container (`admin/admin.js`): list, sort, filter, select, delete, with the
  number of accounts typed to confirm. `list` and `delete … --yes` do the same
  without the TUI. Docs: `docs/admin/` (tutorial, how-to, reference,
  explanation).
- **How it deletes** (`account-admin/`, route `POST /.account/admin/accounts/`):
  the pods' contents go through the resource store, each pod root through the
  data accessor under the write lock (the store refuses a root storage, and a
  root left behind keeps the name taken), then the account record with its
  logins, WebID links and client credentials.
- **Who may: whoever runs a command on the server.** `start/admins.js` writes a
  fresh random token at every start, readable by the container only; the tool
  reads it there. The first draft listed admin login emails (`ADMIN_EMAILS`),
  never released: CSS does not verify a login's email, so a listed address
  nobody had used yet made whoever signed up with it first an admin.
- **The connector's agents** for a deleted account are removed from
  `identities.json` by `scripts/admin.sh` (new `removeIdentitiesFor`).
- **Gateway templates** answer 404 for `/.account/admin/` from outside. An
  existing gateway does not need it (the token protects the route), but add it
  when you next touch the vhost.
- **An instance that mounts its own copy of `config/instance.json`** (more
  reserved names, overlay-template) adds one line to its `import` list, after
  the email one, or the tool answers 404:
  `"css:config/identity/handler/account-admin.json",`
- **Tried end to end on Maps of Making** (as 7.3.0-4-rc.1): 9 test accounts
  listed and deleted from the TUI over ssh. The server stayed healthy, and the
  deleted pods now answer like names that never existed.
- Smoke (both layouts): a throwaway account with a pod is listed by the tool
  run inside the container and deleted by it. Its login no longer works, its
  pod name is taken again, and a guessed token from outside is refused.

## 7.3.0-3 — 2026-11-03

Overlay only, on stock CSS 7.3.0. An instance updates the image; nothing to
change in `.env` but the version. 7.3.0-2 was tagged before this change
reached main: an instance can go straight from 7.3.0-1 to 7.3.0-3.

- **New pods' profiles carry `pim:storage` and the Type Index links, for real.**
  7.3.0-1 put the two Type Index links under stock's `linkStorage` condition,
  which nothing in CSS 7.3.0 sets: no pod got them (Maps of Making home added
  them itself, insert-only). Stock never writes `pim:storage` for the same
  reason. The profile template now writes all three unconditionally: a WebID
  made here always lives in its own pod, and `pim:storage` is how apps find its
  storage. Smoke: a fresh pod's profile, read straight from the account flow,
  carries all three, and its public index reads without signing in. Pods made
  under 7.3.0-1 keep their profiles (apps patch the links in).

## 7.3.0-2 — 2026-11-03

Overlay only, on stock CSS 7.3.0. An instance updates the image; nothing to
change in `.env` but the version.

- **Consent keeps the account's agents apart** (#25). A WebID that another
  WebID of the account declares as its agent (`acl:delegates` in its public
  profile, as the MCP connector writes it) moves to a closed "Your agents"
  list under the person's own WebIDs; it is not removed. Only this server's
  profiles are read, at most 12, 3 s in all, without cookies; a profile that
  cannot be read moves nothing. Smoke: an agent linked to the test account is
  listed apart; with the card unreadable, nothing moves.

## 7.3.0-1 — 2026-11-03

Stock CSS 7.3.0 (#30). An instance updates the image; nothing to change in
`.env` but the version. Pods made before keep what they have: the new pod
files below come with pods made from this image on.

- **CSS 7.3.0.** Runs on Node 24 (the guard is built and tested in the stock
  image, so it moved with it). Upstream changes that matter to instances:
  pod quota now works in subdomain mode (was silently unlimited), write locks
  hold while a request body is still arriving, and **a WebID's profile can be
  repaired** from the account (`recoverWebId`): it is regenerated from the pod
  templates, the old one backed up beside it.
- **Merged into the overlay:** the consent page's "repair it first" line and the
  account page's "Repair a WebID in one of your pods" link (stock ids kept,
  hidden when the server can't repair), set apart from the main choice.
- **New pods are findable by type.** A new pod starts with a public Type Index
  (`settings/publicTypeIndex.ttl`, readable by anyone), a private one
  (`settings/privateTypeIndex.ttl`) and a preferences file (`settings/prefs.ttl`,
  naming the private index), all private but the public index. The profile
  (`pod/base/profile/card$.ttl.hbs`, now an override, in the baseline) links the
  public index and the preferences file, so apps never have to write the
  profile to add them; a profile repaired by 7.3's recovery keeps the links.
  Both layouts, WAC and ACP. Asked by Maps of Making home (mom-home#14,
  decision 2026-11-03).

## 7.2.0-13 — 2026-11-02

An instance updates the image; nothing to change in `.env` but the version.
`register` stays unlisted until the instance sets `OPEN_REGISTRATION=true`.

- **`register` in the descriptor.** With `OPEN_REGISTRATION=true` in the
  instance's `.env`, `provider.json` lists
  `"register": { "path": "/.account/", "podNames": "<layout>" }` (solid-kit
  ADR 010 amendment, point 9), which Maps of Making home (Epic 14, story 14.3)
  reads before offering to create a pod. Off by default; an instance turns it
  on after rate-limiting `/.account/` at its gateway. `check-overrides.sh`
  checks the entry agrees with the account path and the layout.

## 7.2.0-12 — 2026-10-31

An instance updates the image; nothing to change in `.env` but the version.
Released without a pre-release trial (the change is words and the update
script); Maps of Making takes it first.

- **Passphrase, not password**, on every page and in the reset mail: log in,
  sign up, forgot, reset, the account page. A few ordinary words beat one
  clever password, and the word says so. Labels only: field ids, names and
  routes stay `password` (CSS's own). The reset mail's plain-text part is
  written by CSS, not a template, and still says "password".
- **`update.sh` no longer rolls back a good update on a long log.** Its last
  check read `docker logs … | grep -q` under `pipefail`: `grep -q` stops at the
  first match, `docker logs` dies of SIGPIPE, and the check failed although
  the server ran the new version. A small test instance never showed it; on
  Maps of Making (2026-10-31) a healthy 7.2.0-11 went back to 7.2.0-9. Both
  `grep -q` after a pipe now read to the end. An instance on 7.2.0-11 updates
  next time with this copy:
  `git show main:instance-template/update.sh > /tmp/update.sh && bash /tmp/update.sh <version>`.

## 7.2.0-11 — 2026-10-27

The image is unchanged; an instance gets a way to update itself.

- **`instance-template/update.sh <version>`**: one command replaces the
  update typed by hand (fetch, checkout, `.env`, pull, recreate, checks).
  It changes nothing if a check fails (an edited checkout, no such tag, no
  image), saves a welcome page copied in by hand and asks before it goes,
  waits until the containers are healthy and the server says it runs the
  new version, and goes back to the version it started from if not.
  Tried on a 7.2.0-10 instance: an update, a tag with no image (went back),
  a hand-made welcome page (saved, stopped), an edited checkout (stopped),
  a design-system page replacing the generic one.
- First run on an instance older than the script: its header, or the
  handoffs' "Updating to 7.2.0-11".

## 7.2.0-10 — 2026-10-27

The first version tried on one instance before the others: pre-release tags
(`v7.2.0-10-rc.1`), run on pod.nicolasdb.eu first (README, "Updating an
instance"), where it held through that server's move from pocpod0's own CSS
to the image (`docs/handoff-pocpod0.md`). An instance updates the image;
nothing to change in `.env`.

- **The welcome page is put back at every start** (`start/welcome.js`), from
  the image or from the vertical's design-system repo (`pods/welcome/`). It was
  written on first start only, and every new page had to be copied in by hand
  with `docker compose cp`. The root page is the instance's: one edited
  through Solid is replaced at the next start. On an instance that copied in
  a page of its own by hand, that page goes: put it in the design-system
  repo first.
- **A new pod's README is ours** (issue #13): what is in the pod, what is
  public and why, how sharing and agents work, the account. Stock sent people
  to the Databrowser. It names no app: the server's home page lists them. A
  vertical replaces it from `pods/pod/README.md.hbs`. Pods made before keep
  theirs. Checked by `check-overrides.sh` like the other stock templates.
- **Pre-release tags publish**: `v<version>-rc.<n>` publishes both images as
  `<version>-rc.<n>`, checked against this file's `## <version>` entry.
- **A change of look needs `docker compose up -d --force-recreate css`**, not
  `up -d`, which keeps the container and the files mounted before the
  `git pull` (docs only; it was already so).

## 7.2.0-9 — 2026-10-25

An instance updates the image; `email.env` is optional. Without it nothing
changes.

- **"Forgot your password?" can send its link.** The image imported stock
  `identity/email/default.json`, which has no sender, so the page answered
  "No email server is configured." and nobody could reset a password
  (Maps of Making #15). Both configs now import `identity/email/overlay.json`,
  written at every start by `start/email.js` from `SMTP_HOST`, `SMTP_PORT`,
  `SMTP_USER`, `SMTP_PASS` and `EMAIL_FROM`: the stock `BaseEmailSender`
  when set, stock's "no email server" when not. They come from
  `instance-template/email.env` (git-ignored, optional, `email.env.example`),
  apart from `.env` because it holds a password. `SMTP_HOST` set with a value
  missing stops the start. STARTTLS only (587): stock CSS cannot be told to
  use port 465.
- **The reset mail says what it is**: who asked, a "Choose a new password"
  link, 15 minutes, and "ignore this mail" if you did not ask. Stock said
  "Click here" and nothing else, which reads like phishing.

## 7.2.0-8 — 2026-10-25

For a small shared host. An instance updates the image; `.env` may add
`CSS_MEM_LIMIT`, nothing else to change.

- **The connector waits for CSS**: `depends_on: css: service_healthy`. Started
  beside a CSS not up yet, every identity's login got a 502 and the log
  said "0 identities". This covers `docker compose up`; after a dockerd
  restart or a reboot, an identity skipped at boot still logs in at its
  first request, as before.
- **The start log says so**: "none of the N identities logged in at boot,
  each is retried at its first request", no longer "no active identities
  configured", which read as broken and sent us to restart a connector
  that was recovering anyway.
- **CSS has a memory limit**: `mem_limit` 512m in `instance-template/compose.yml`,
  `CSS_MEM_LIMIT` in `.env` to change it. Until now only the connector had
  one, so a leak in CSS could take a small host down, other stacks included.
  An instance gets it with the next tag, or at once with
  `docker update --memory 512m --memory-swap 1g <instance>-css` (no restart).

## 7.2.0-7 — 2026-10-24

Words, no behaviour change. An instance updates the image and nothing else.

- **Consent says what its checkbox does**: "Let this app stay signed in",
  not "Remember this app, so it doesn't ask again". The box only decides
  whether the app gets a refresh token (`offline_access`, 24 h in stock
  CSS); CSS has no way to skip consent, so the old words promised what
  never happened.
- **`docs/faq.md`**: how long each sign-in lasts in stock CSS, and why
  people are asked to sign in or consent again, and why an agent's "last
  used" lags by up to 5 minutes.
- **The connector names today's backoffice**: its start log and README
  say "You → Your agents → Connect to AI", not the old backoffice's
  "People & apps".

## 7.2.0-6 — 2026-10-24

The overlay's side of solid-kit ADR 010 (a provider says what it offers) and
ADR 011 (an instance's look comes from its vertical's design-system repo):
items 5, 6, 7 and 9 of the Maps of Making install brief.

- **`/.well-known/css/provider.json`**: what this instance offers, written at
  every start by the new entrypoint (`start/describe.js`, then stock CSS):
  version, pod layout, and `account`, plus `onboard` and `connector` (its
  public URL) when the connector profile is on. A public contract, fields
  only added; `check-overrides.sh` checks it. The publish job bakes the
  version in.
- **The pod layout is the image's to say**: the same start writes
  `pod-layout.js` from `CSS_CONFIG`. A suffix instance no longer mounts its
  own copy.
- **The consent page names where the app runs** when it signs in with a
  Client ID Document (its `client_id` is a URL: the server fetched it and
  redirects only to its `redirect_uris`), large, above the name the app gives
  itself. Otherwise it says the app did not say where it runs, and marks the
  name unchecked. The header's server host is larger and darker. The smoke
  run covers both cases (CI now runs it on the host network, so the server
  can fetch the test's Client ID Document).
- **One model of an agent**: a WebID in its owner's pod, linked to the
  owner's account (README step 7, the handoff, the connector's README).
- **The look comes from the design-system repo**: `overlay-template/` is the
  `pods/` folder of a vertical's design-system repo; the kit skin is mounted
  from its `skins/kit/`. `.env`: `DESIGN_SYSTEM` replaces `OVERLAY_DIR`.

## 7.2.0-5 — 2026-10-23

The bugs from the Maps of Making install brief (steps 6 and 7). Its design
items (a provider descriptor, one model of an agent, the app's origin on the
consent page) wait for solid-kit ADR 010.

- **mcp-connector boots with no identities.** An empty `identities.json`
  (`{}`, as the install creates it) threw "contains no identities", so a new
  instance's connector crash-looped and `/onboard/` could never mint a first
  agent: the 2026-08-12 deadlock again, by another path. It now boots and
  serves `/onboard/` only, as it already did with every identity revoked.
- **The connector is a Compose profile** (`COMPOSE_PROFILES=connector` in
  `.env`). Off by default: `docker compose up -d` starts CSS alone. "Delete the
  service" meant editing the checkout.
- **`scripts/check-overrides.sh`**: `main.css` was reported stock while ours
  (`curl | grep -q` under pipefail: SIGPIPE); the default stock image is fully
  qualified (podman refuses short names without a TTY); the last line names
  the failed part.
- **Create pod**: a name that cannot be an address shows the reason under the
  field, not `https://open_fab.<host>/`.
- **Ahead of stock**: `stock-watch.yml` also builds the overlay weekly on
  stock's unreleased images (`edge`, `next`) with the same checks as a tag,
  and opens an issue when one breaks. First run, by hand: 7.3 adds a
  "recover WebID" link to two pages the overlay replaces; 8.0's alpha does
  not load `PodNameGuard`. ROADMAP, "Next stock CSS".
- The `PodNameGuard` build stage is the stock image itself (was
  `node:18-slim`), so the component is tested on the Node it runs on.

## 7.2.0-4 — 2026-10-23

- **The welcome page is right on any instance as it stands.** It carried
  placeholders an instance had to replace: `pod.example.org` in the header,
  and an "Apps on this pod" row linking to `backoffice.example.org`. Maps of
  Making went live on 7.2.0-3 showing both. The header now shows the
  server's own host (from the browser: the page is not a template), and the
  apps section is an example in a comment, for an instance's own welcome
  page. The smoke run checks both.
- A server already running keeps its old copy (it is written into the data
  on first start): copy the new one in by hand (README, "The welcome page").

## 7.2.0-3 — 2026-10-22

The images are the same as 7.2.0-1's in content; this release changes how an
instance adds its own look, after a re-read of the Maps of Making install.

- **An instance's overlay lives in its own repo**, started from the new
  `overlay-template/`: its files and the `compose.override.yml` that mounts
  them, versioned together. The checkout's `.env` loads it (`COMPOSE_FILE`,
  `OVERLAY_DIR`). Until now the overlay was git-ignored in the checkout
  (versioned nowhere), and turning it on meant uncommenting lines in the
  tracked `compose.yml`, which dirtied the checkout and would have stopped
  the next `git checkout v<new>`.
- `instance-template/compose.yml` no longer carries the commented mounts.
- Naming: one checkout per function; Maps of Making is `mom-pods`
  (`/srv/mom-pods`, `/srv/mom-pods-overlay`).

## 7.2.0-2 — 2026-10-21

The images are the same as 7.2.0-1's in content; this release versions the
template an instance runs from, after Maps of Making's VPS inventory.

- **An instance is a checkout at a tag** (`git clone --branch v<version>`),
  used from `instance-template/`, so its compose stays in its own repo and an
  update is a `git checkout`. What the instance adds there is git-ignored.
- **`name: ${INSTANCE_NAME}`** in `instance-template/compose.yml`: the volumes
  are `<INSTANCE_NAME>_css-data` etc., no longer named after the folder.
- **`gateway-caddy/`**: Caddy 2.11.4, alpine, the version Maps of Making's
  gateway runs; 2.10.2 would have downgraded it. Pin what the gateway runs.
- README "Accounts and pods": the 30-minute removal of an account without a
  login, that CSS 7.2 deletes no account and no pod, and resetting a test
  instance. `ROADMAP.md`: admin deletion and the right to erasure.
- `docs/handoff-mapsofmaking.md`: the inventory's facts (network `proxy`, the
  gateway in vps-infra, one recreate of the gateway, IPv6 after a check).

## 7.2.0-1 — 2026-10-20

First release: the overlay moves here from solid-kit `templates/css-instance/`
(at 2772945) and the MCP connector from pocpod0 (at 356647d).

- **Pods are subdomains** by default (`config/instance.json`). `config/suffix.json`
  keeps folder pods, for instances that already have them.
- **PodNameGuard**: a pod name must make a valid hostname and not be reserved;
  checked by the server (400) and, first, by the create-pod form.
- **Secure config**: stock DPoP/Bearer authentication only.
- **The welcome page** is written into the root on first start
  (`initialize-intro.json`), not served by `static-root.json`, which answered
  every subdomain pod's root with it.
- **Pages**: the create-pod address preview and the consent page's WebID
  display follow the pod layout (`overlay/pod-layout.js`).
- **The editorial register** (Solid Kit design system, solid-kit `design/`):
  page titles in the display serif, Newsreader 400 (`--font-display`, a new
  skin slot; a skin without it keeps its heading face), the eyebrow on the
  welcome page, `.hint` for help text (stock's `.checkbox-explanation` too).
  The welcome page's three ideas are topped by a hairline and numbered, as
  the kit's `.how-steps`, instead of ruled on the left.
- **The theme button** (solid-kit ADR 008, amended): one icon button cycling
  Light, Dark, Same as this device, in place of the three-word switch. Light
  is stamped in the HTML and clears the stored choice; `pod-ui.js` resolves
  "same as this device" (High contrast first, then dark) and follows it. The
  skin's `prefers-contrast` copy of High contrast is gone. Assets at `?v=2`.
- **Gateways**: `instance-template/Caddyfile.tmpl` beside the nginx template,
  and `gateway-caddy/` (Caddy + `caddy-dns/ovh`) for the wildcard certificate.
  The Caddy template also routes the connector (`mcp.<server host>`, and
  `/onboard/` on the server's host only); the nginx one does not yet.
- **mcp-connector**: the pod a URL belongs to is discovered (`src/podRoot.js`,
  solid-kit's rule), no longer read off the URL path; public address from
  `MCP_PUBLIC_BASE`.
