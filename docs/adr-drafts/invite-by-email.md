# ADR draft: invite a person by email

Status: draft, for solid-kit's decision record (the ADRs are kept there; this one is written here because the code is). Date: 2026-12-11.

## Context

A collective owner, signed in to a backoffice on another origin of the same site, wants to bring a person in by typing their email address. Stock CSS 7.3.0 cannot do it: an account is created by whoever types a password into CSS's own pages, and the only mail it sends is a reset link that lives 15 minutes, and only for a login that already exists.

The contract with the backoffice is: `POST /.account/invite/` with `{ email, collective }`, answers 201 `{ webId, pod }`, 400, 401, 403, 409 `{ "error": "exists" }`, 429, and `provider.json` offering `"invite": { "endpoint": "<absolute URL>" }` only on an instance that can send mail and allows a backoffice to call.

The ideas board a member is sent to after joining (`apps.integrator`, `INTEGRATOR_URL`) is now HyperActive, `hyperquest.html`, the Hypers ideas board; the env name and the provider.json key keep their old name because they are contracts.

## Decision

A fourth component, `invite/`, with one `InviteHandler`, a plain HTTP handler placed in `BaseHttpHandler` in front of the identity provider (an `Override` of its list, written at start by `start/invites.js`). It checks, in this order and before writing anything: the request's Origin is in `INVITE_CORS_ORIGINS` (403), the `css-account` cookie names an account (401), the body is JSON with a well-formed email and an https URL on this server (400), the account owns a pod whose root the collective URL lies inside (403, compared on the pod root's trailing slash, so a look-alike host prefix does not match), the account is under its hourly limit (429, `INVITE_PER_HOUR`, default 20, in memory), the address has no login yet (409; after the limit, so nobody can go on asking which addresses have an account). What is at the collective URL is not checked: whoever can make a pod can make a collective in it, so the limit counts per account. An email address must be one CSS's own sign-in form accepts.

Then it creates the account, a password login with a random 256-bit password that nobody sees, and a pod named after the email's local part (made a valid DNS label, a number appended while the name is taken or reserved), and sends one mail.

### Which reset-link route, and why

The link is the stock reset page's, `/.account/login/password/reset/?rid=<token>`, with `&collective=<collective URL>` added. The token is a record in the stock `ForgotPasswordStorage`, written by the invite handler itself with a 7-day life, so the stock `ResetPasswordHandler` consumes it (one use, then deleted) and the stock page sets the password.

Rejected:

- **Change `BaseForgotPasswordStore`'s ttl to 7 days.** One config line, but every "forgot your password" link would then live a week, which weakens a mail that is meant to be used within minutes. The per-record ttl of `WrappedExpiringStorage.set(key, value, ms)` gives the invite its own lifetime without touching that.
- **An invite-only token store and password page.** More code, a second place where a password is chosen and where its rules could drift from the stock page's. Nothing the contract needs.

The one overlay change on the page is `reset.html.ejs`: with `?collective=` in the address and a backoffice in `provider.json`, a successful reset sends the person there with the same parameter. Without them the page behaves as stock; every stock id and hook stays.

### Half-made invitations

A failure after the login exists (disk full, SMTP down) must not leave a person nobody mailed and nobody can invite again. A marker per address (the hash of the address, in the server's key-value storage) is written once the login exists and deleted after the mail left. An invitation for an address with a marker resumes where it stopped: same account and login, the pod it already has, a fresh token (the one made for a failed mail is deleted at once). An address with a login and no marker is 409: no reset link goes to an address that signed up by itself. One exception: if the mail failed and the person then got in through "forgot your password", the marker is still there, and a second invitation mails them a link. It reaches only their own address. A marker whose login is gone (the account was deleted) is dropped and the invitation starts afresh. A mail failure answers 502 `{ "error": "mail" }`, a pod failure 500; both are retried by sending the same request.

## Consequences

- The invite route exists only with `SMTP_HOST` set; `provider.json` lists `invite.endpoint` when `INVITE_CORS_ORIGINS` is set too, so a backoffice offers the feature only where it works.
- The CORS allow-list is the control that keeps a page on another pod of the same site from inviting in a visitor's name, since the account cookie is sent to the whole site. `INVITE_CORS_ORIGINS` empty means no page may call.
- Where anyone can sign up, anyone can send invitations from the server's mail address, up to the limit for each account. Sign-ups have to be limited at the gateway.
- The link stays valid for its 7 days even if the person sets a passphrase another way first ("forgot your password"). Stock links behave the same for 15 minutes. Whoever can read the mailbox could ask for a fresh link anyway; what remains is a mail that was forwarded, or a link kept in a gateway's access log.
- The rate limit is in memory: a restart empties it. Acceptable for an hourly abuse brake; a persistent counter if it ever has to be a quota.
- The `BaseHttpHandler` override restates stock's list; a CSS bump compares it with `config/http/handler/default.json`, like the consent override.
- An invited person who never opens the mail keeps an account with a pod, a login and a dead link after 7 days. They can ask for a new link with "forgot your password"; the owner's retry is 409 because the marker is gone.
