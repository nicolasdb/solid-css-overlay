# Reference

## `scripts/admin.sh`

Run from the instance's checkout. It calls the tool in the `css` container,
then cleans up the connector.

| Command | Does |
|---|---|
| `scripts/admin.sh` | the TUI |
| `scripts/admin.sh list [--json]` | every account: logins, pods, WebIDs |
| `scripts/admin.sh delete <email\|accountId>... --dry-run [--json]` | what would go from each pod, and what the server refuses; changes nothing. Exit code 1 if one is refused |
| `scripts/admin.sh delete <email\|accountId>... --yes [--json]` | deletes those accounts, without asking; none if one is refused or does not exist |

| Variable | Default | |
|---|---|---|
| `INSTANCE_DIR` | `instance-template/` next to the script | where `compose.yml` is |

Exit code: the tool's own. The connector clean-up runs even if the tool
stopped partway, for whatever was deleted before it stopped.

## TUI keys

| Key | |
|---|---|
| ↑ ↓, j k | move |
| Page Up, Page Down | move by 10 |
| space | select or unselect, then move down |
| a | select all shown; again: unselect them |
| / | filter on email and pod address; Enter applies; empty shows all |
| s | sort: email → most pods first → pod name |
| r | reload from the server |
| d | delete the selected accounts, or the one under the cursor |
| Esc | leave the filter or the confirmation |
| q, Ctrl-C | quit |

A deletion first checks every account, and stops if one is refused. Then it
shows how many resources each pod holds and asks you to type the number of
accounts about to go.

## `admin/admin.js` (in the image: `/opt/overlay/admin.js`)

| Variable | Default | |
|---|---|---|
| `CSS_BASE_URL` | set by compose | the host the tool asks CSS about (`X-Forwarded-Host`, `X-Forwarded-Proto`) |
| `CSS_PORT` | `3000` | where CSS listens inside the container |
| `ADMIN_TOKEN_FILE` | `/community-server/config/identity/handler/account-admin.token` | |
| `ADMIN_DELETED_LOG` | `/tmp/account-admin-deleted.jsonl` | one JSON line per deleted account; `admin.sh` reads it, then removes it |

## The route

`POST /.account/admin/accounts/`, JSON body:

| Body | Answer (200) |
|---|---|
| `{ "token", "action": "list" }` | `{ "accounts": [ { accountId, emails, pods, webIds } ] }` |
| `{ "token", "action": "delete", "email" }` | `{ "deleted": { accountId, emails, pods, webIds } }` |
| `{ "token", "action": "delete", "accountId" }` | same |
| `{ "token", "action": "check", "email" }` (or `"accountId"`) | `{ "check": { accountId, emails, pods, webIds, contents: [ { pod, found, resources } ], refused? } }`; changes nothing |

| Status | When |
|---|---|
| 400 | no action, or no email or accountId |
| 403 | the token is wrong or missing, or the server has none |
| 404 | no such account; or, from outside, the gateway refuses the path |
| 409 | the deletion would touch something that is not the account's, or the accounts cannot all be read (below); or the account got a new pod, or one of its pods a new file, during its deletion |

The token is 43 characters, random, renewed at every start by
`start/admins.js`. It is written, mode 600, into
`config/identity/handler/account-admin.json` (the route's config) and
`config/identity/handler/account-admin.token` (for the tool). Both live in the
container's filesystem, not in the data volume.

## What a deletion refuses

Checked for every pod of the account before the first deletion. One reason
refuses the whole account, and nothing is deleted. Each pod is checked again
just before its own deletion; a reason that appeared meanwhile stops there,
and the account stays.

| Refused when a pod of the account | |
|---|---|
| is the server's base URL, or is in its `.internal/` | whatever the layout: CSS keeps its accounts and keys there |
| holds, is, or lies inside a pod of another account | whole path segments: `/ann/` does not hold `/anna/`. A pod folder that is a link into this pod counts as inside it |
| holds a pod no account owns | a folder CSS marked as a storage, whatever address the mark carries. A folder without the mark cannot be told from the pod's own |
| is, holds, or lies behind a symbolic link | any folder on the path counts, the data folder included. Links from elsewhere into the pod are not looked for, except another account's pod folder. Mounts and hard links are not seen |
| is not under the server's base URL | its data could not be found, and would stay |

It is also refused when another account's record cannot be read, or gives no
list of pods. An account without a pod has an empty list, which is fine.
Addresses are compared without the scheme, and whatever their host case,
default port, percent-encoding or slashes.

A pod whose folder is not found has nothing to delete, and the account goes.
Its address is not touched, even if someone takes the name during the
deletion. Any other error reading a pod stops the deletion.

What stays possible: two deletions of the same account run at once, one
finishes a pod while the other is still inside it, and someone takes that name
in the same moment. The slower deletion can then delete from the new pod. Run
one at a time.

The numbers count folders and documents, not `.acl` and `.meta` files.

## What a deletion removes

| Removed | How |
|---|---|
| every resource in the account's pods | resource store, depth first |
| each pod root, with its `.acl` and `.meta` | data accessor, under the write lock |
| logins, pod records, WebID links, client credentials | `delete('account', id)` on the account storage |
| the connector's agents for its WebIDs or its pods | `scripts/admin.sh`, through `removeIdentitiesFor` |

Not removed: copies of the person's data held elsewhere, for example pulled
into a collective's pod (ADR 006). Those belong to whoever holds them.

## The gateway

`instance-template/Caddyfile.tmpl` answers 404 for `/.account/admin/*` on the
server's host, and `gateway-vhost.conf.tmpl` does so on every host. A gateway
set up before 7.3.0-4 lacks this. The token still protects the route.
