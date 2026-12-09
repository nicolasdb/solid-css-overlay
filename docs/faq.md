# FAQ

Questions people ask about an instance, answered against the CSS 7.2.0
source. The values below are stock CSS; the overlay changes none of them.

## Does CSS sign people out by itself?

There is no sign-out timer. Each sign-in has a lifetime, and when one ends
the user is asked again:

| What | Lasts | Set by |
|---|---|---|
| An app's access token | 1 h | `ttl.AccessToken`, `config/identity/handler/base/provider-factory.json` |
| An app's refresh token | 24 h | `ttl.RefreshToken`, same file; only if the app got one (below) |
| The sign-in at the provider, "Stay logged in" checked | 14 days | `BaseCookieStore`, `14 * 24 * 60 * 60` |
| The same, unchecked | until the browser closes | a session cookie |
| What a user agreed to on the consent page | 14 days | `ttl.Grant` |

An app that reloads signs in again silently (a `prompt=none` round trip) as
long as the sign-in at the provider is alive. So the user is asked again
when:

- the browser was closed and "Stay logged in" was unchecked at login;
- 14 days have passed;
- the site's data was cleared, or the app is opened in a private window.

## What does "Let this app stay signed in" on the consent page do?

It decides whether the app gets a refresh token. Unchecked, CSS refuses the
`offline_access` scope (`ConsentHandler.updateGrant`): the app has to come
back to the provider after an hour. Checked, it can renew itself for up to
24 hours.

It does not skip anything. CSS has no "don't ask again": every interactive
sign-in shows the choice of WebID and the consent page. Until 7.2.0-7 the
label said "Remember this app, so it doesn't ask again", which promised that.

## Why is one WebID already ticked on the consent page?

On an account with several WebIDs, the consent page is also where you choose
which one the app acts as. One is preselected:

- **The WebID the app asked for.** An app that knows who is signing in sends
  the standard OIDC `login_hint=<WebID>` (solid-kit-core does since 0.3.2).
  The image's third component, `login-hint/`, passes it to the page, which
  preselects it when it is one of this account's own WebIDs, compared whole.
  Any other hint is ignored. Stock CSS ignores the hint altogether (solid-kit
  ADR 016).
- **Otherwise, the WebID last authorized in this browser**, which the page
  keeps in the browser's storage.
- On an account with one WebID, that one.

Nothing is granted by the tick: you can choose another, and nothing happens
until you press Authorize.

Why the provider otherwise comes back with the last choice: CSS keeps one
grant per sign-in session and app, bound to one WebID. Choosing another WebID
replaces it, and nothing records "this app was accepted for that WebID". So a
silent sign-in (no page) returns the WebID chosen last, and switching to
another WebID of the same account shows this page once. Granting the hinted
WebID without the page would give an app a WebID it was never accepted for
(ADR 016).

## An agent is connected and used, but its card says "never used yet"

The connector writes "last used" in batches, at most once every 5 minutes
per agent (`LAST_USED_FLUSH_MS` in `mcp-connector/src/mcp-server.js`), so a
write to `identities.json` is not made on every request. Reload after a few
minutes.

## After a reload, an app lands on its home screen. Is that CSS?

Not CSS: the app. The silent round trip comes back to the app's redirect URL,
which has no fragment (OIDC refuses one), so an app with hash routes loses
where it was. The Inrupt library keeps the address from before the round trip
and hands it back with its `sessionRestore` event; an app has to listen for
it. solid-kit's `completeLogin` does (solid-backoffice PR #11).
