# ADR draft: invite a person by email

Status: draft, for solid-kit's decision record (the ADRs are kept there; this one is written here because the code is). Date: 2026-12-11, rewritten 2026-12-28 after the review on solid-css-overlay#83.

## Context

A collective's owner can already copy an invitation link (`<backoffice>/?collective=<collective URL>`) and send it by hand. The person who opens it creates an account and a pod on the backoffice's sign-up page, or signs in, and asks to join. What is missing is typing an email address and having the server send that link.

Stock CSS cannot do it: the only mail it sends is a password reset, for a login that already exists.

The first version of this draft created the account, a login with a random password, a pod named after the address and a public WebID as soon as the owner pressed Invite, and mailed a 7-day link to set the password. The review found that this made an account for someone who had not agreed to anything, put part of their address in a public web address, left all of it behind if they ignored the mail, and told the owner whether an address already had an account.

## Decision

A fourth component, `invite/`, with one `InviteHandler`: `POST /.account/invite/` with `{ email, collective }` sends one mail with the invitation link, and creates nothing. The person makes their own account, with a username and a passphrase they choose, on the sign-up page that exists already.

- **Consent.** Nothing exists for the person until they act. A mail that is ignored leaves only a hashed counter that expires within a day.
- **Nothing told about an address.** The server never looks up whether the address has an account. The answer (202), the mail and the work done are the same either way. The mail says both what to do without an account and with one.
- **No secret in the mail.** The link is the public one, with no token, so a forwarded mail or a link kept in an access log gives nobody access to anything. Joining is still the person's request and the owner's acceptance.

### Who may invite

The account behind the `css-account` cookie, when `collective` is `collective.ttl` or `config.ttl` at the root of a pod it owns and the file there declares a collective (`sc:Collective`, or the vocabulary before it). The description names no owner WebID: running a collective is signing in as the account whose pod holds it (ADR 006 §10), so the pod's owner is the owner.

The request's Origin must be in `INVITE_CORS_ORIGINS`: the account cookie is sent to the whole site, so the allow-list is what keeps a page on another pod from inviting in its visitor's name.

### Limits

Where anyone can sign up, anyone can make a pod and write such a file. The check above stops accidents, not abuse; the limits are what protects the server's mail address and the people written to:

- 20 an hour per account (`INVITE_PER_HOUR`);
- 200 a day for the whole server (`INVITE_PER_DAY`), because accounts are free to make, and a quarter of it (50) per account, so one account cannot use up everyone's day;
- 3 a day to one address, whoever sends them and whatever its `+tag`.

They are kept in the server's storage, so a restart does not empty them. The nginx template also limits the route per caller.

### Where the route is on

Only with mail (`SMTP_HOST`), a backoffice for the mail to link to (`BACKOFFICE_URL`) and at least one allowed origin. `provider.json` lists `invite.endpoint` under the same condition.

## Rejected

- **Create the account at invite time** (the first version): above.
- **A token in the mail, holding the address and the collective, and a page of the server's own that creates the account from it.** It would prove that the person reads that mailbox. It would also be a second sign-up page beside the backoffice's, with its own passphrase rules, half-made accounts and expiry to look after. Sign-up does not verify addresses today; if it should, that belongs in sign-up, for everyone.
- **Answering 409 for an address that has an account**: it tells any owner who has an account on the server.
- **Sending it from the backoffice**: it is a page with no server and no mail credentials.

## Consequences

- An invited person is on no roster and has no access until they ask to join and the owner accepts. The owner sees nothing between the invitation and the request.
- The person can sign up with another address than the one invited. Nothing links the two.
- An owner who hits the limit for an address learns that it was invited three times that day, possibly by someone else. It says nothing about an account.
- The `BaseHttpHandler` override restates stock's list; `scripts/check-overrides.sh` fails when stock changes `config/http/handler/default.json`.
- Stock Caddy has no rate limit, so an instance behind the Caddy template has the server's own limits only.

## Open

Whether an owner inviting people fits how collectives are set up now is a product decision, not settled here.
