# Roadmap

Features every instance will get, not built yet. Each one says why it is
needed and the shape agreed so far. What CSS itself does and does not do
today: README, "Accounts and pods".

## Account and pod deletion, for admins

**Done (7.3.0-4, solid-kit ADR 012 and its amendment):** `scripts/admin.sh`,
a TUI run from the server's terminal that lists, sorts, filters, selects and
deletes accounts with their pods, and removes the connector's agents for them.
The permission is shell access on the server (a token the container renews at
every start), not a list of admin emails. Docs: `docs/admin/`.

What was learnt building it: the store refuses to delete a pod root (a root
storage, Solid §5.4) and CSS refuses to create a pod while anything is at its
base, so the root goes through the data accessor under the write lock
(`account-admin/src/AccountAdminHandler.ts`, header). One more CSS internal to
check at each bump.

**Left:** a `make` target on the VPS (vps-infra, not this repo: an instance's
checkout is never edited). A browser page for admins is not planned: it would
need its own answer to "who is this?" (ADR 012).

## Self-service erasure: the right to erasure

**Why.** A person must be able to have their data erased (GDPR art. 17). On a
CSS instance today, nobody can do it, not even an admin.

**Shape.** "Delete my account" on the person's own account page, on the same
deletion as above, limited to their own account and opened by their own
sign-in instead of the server's token. Where the button lives,
the overlay or solid-backoffice, is ADR 012's open question. The page says plainly what goes:
- their pods and everything in them;
- their WebID;
- the agents' access.

It asks for the password again before deleting.

## Invite by email: what is left

**Done (invite/, docs/adr-drafts/invite-by-email.md):** `POST /.account/invite/`
for a collective owner, one 7-day set-password link, resume after a failed mail
or pod. **Left:** the draft goes to solid-kit as an ADR once the backoffice side
(hyperscope chunk 3) has used it; a persistent hourly counter if the limit has
to be a quota (today it empties at a restart); a way for an owner to resend an
invitation after the 7 days (today the person uses "forgot your password").

## Smaller

- **The connector's routes in the nginx template**: `mcp.<host>`, and
  `/onboard/` on the server's host only. `Caddyfile.tmpl` has them.
- **Backups of the `css-data` volume**: every account and pod lives there. An
  instance has none until someone sets them up.

## Next stock CSS

Checked 2026-10-23 by building the overlay on stock's unreleased images
(`stock-watch.yml`, job `ahead`, now weekly). Nothing to do before a release;
this is what that release will ask.

**7.3: done** in 7.3.0-1 (2026-11-03, `CHANGELOG.md`): the "recover WebID"
link merged into the consent and account pages; the uncapped file locker
kept, and the hourly lock crash fixed by the upstream patch instead
(`css-patches/`, solid-kit ADR 014).

**8.0** (alpha.3, Docker `next`, Node 22; no release since March 2026). The
overlay does **not start** on it: `PodNameGuard.jsonld` refers to the
Components.js context of `@solid/community-server` `^7.0.0`. What an 8.0
image will need, no work before a release candidate:
- `pod-name-guard`: depend on `^8`, rebuild (its stage already uses the stock
  image's Node); check `IdentifierGenerator` and `BadRequestHttpError` are
  still exported;
- `login-hint`: the same, and check `ClientInfoHandler` and its wiring in
  `identity/handler/routing/oidc/consent.json` (both configs override the
  whole `ConsentHandler` list);
- `config/instance.json`: the `^8.0.0` context, and the authorization imports,
  which 8.0 reorganises around `@solidlab/policy-engine`;
- every replaced template, against 8.0's (its alpha's create-pod still lacks
  7.2's "link storage" option, so the alphas predate 7.2 and will move again).
