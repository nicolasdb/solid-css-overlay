# How-to: delete accounts on a VPS

**Deleting cannot be undone.** An account's pods and everything in them go
with it.

## Before you start

- You can ssh to the server and run `docker compose` in the instance's
  checkout, for example `/srv/<instance>/solid-css-overlay`.
- The instance runs 7.3.0-4 or later. `docker compose exec css cat
  /community-server/templates/provider.json` names the version.
- The instance mounts its own `instance.json` (for more reserved pod names)?
  Then its `import` list has this line after the email one. Without it, the
  tool answers 404:
  ```json
  "css:config/identity/handler/account-admin.json",
  ```

## Look and choose

```sh
ssh <server>
cd /srv/<instance>/solid-css-overlay
scripts/admin.sh
```

| To | Press |
|---|---|
| move | ↑ ↓ (or j k), Page Up / Page Down |
| select or unselect one | space |
| select every account shown | a |
| show only some accounts | `/`, type part of an email or pod name, Enter (empty: show all) |
| change the order | s: email, most pods first, pod name |

## Delete

1. Select the accounts. With none selected, `d` takes the one under the
   cursor.
2. Press `d`. The server first checks every account; if it refuses one, none
   is deleted and the tool says why (see "If something goes wrong").
3. Check the list the tool shows, with the number of resources (folders and
   documents) in each pod. Type the number it asks for, and press Enter.
4. Press `q`.

When you quit, the script also removes the connector's agents that acted for
what went (`connector agents removed: …`). If the connector does not run on
this server, the script prints the WebIDs and pods instead, so you can remove
them where it runs.

## Without the TUI

For a script, or when you already know the email:

```sh
scripts/admin.sh list
scripts/admin.sh delete gone@example.org other@example.org --dry-run
scripts/admin.sh delete gone@example.org other@example.org --yes
```

Run it with `--dry-run` first: it lists each pod with the number of resources
that would go, says which accounts the server refuses, and changes nothing.
Do not add `--yes` to a dry run: an image that does not know `--dry-run` yet
ignores it and deletes.

If one of the accounts is refused or does not exist, none is deleted.

An account with no login (a sign-up left halfway) has no email. Use the
account id from `scripts/admin.sh list` instead. Stock CSS also removes those
by itself after 30 minutes.

## If something goes wrong

| You see | It means |
|---|---|
| `admin: 404 …` | the instance's own `instance.json` lacks the import line (above), or the image is older than 7.3.0-4 |
| `admin: 403 …` | the token did not match. Restart the css container: it writes a new one |
| `stopped at <email>: …` | the deletion failed partway. That account is still there; run it again |
| `nothing deleted, … refused:` or `409`, with `is the server's base URL` | the account owns the root pod. With folder pods, every other pod is inside it, and so are the accounts themselves. The server never deletes such an account. The root pod has to be taken off the account first, and no command does that yet |
| the same, with `holds, or lies inside, pods that are not this account's: …` | deleting this account would touch the pods named, or it sits inside one of them. If the pod named is the server's base URL, look at the account that owns it: with folder pods, it blocks the deletion of every other account. `(no account)` marks a pod left behind by an account that is gone |
| the same, with `is not an address of this server` | the pod was made under another base URL. Its data would stay on the disk, so the account is kept |
| the same, with `The other accounts cannot all be read`, or `admin: 500 …` from every command, `list` included | an account's record is damaged, so the server cannot tell whose pods are in the way. Nothing was deleted. Repair or restore the file in `.internal/accounts/data/` first |
| `… got a new pod during its deletion: run it again` | the person made a pod meanwhile. The pods that were there are gone, the account and the new pod are still there |
| `folder not found` beside a pod, in the dry run or the TUI | the pod's folder is gone from the disk and only the account's record of it is left. Delete the account as usual: there is nothing to recreate first |
| `the TUI needs a terminal` | run it from an ssh session, not through a pipe |
| in the server log, `Error deleting auxiliary resource …/<file>/.internal/: ENOTDIR` | harmless. CSS looks for a companion entry each document never had, says so, and goes on; the pod is deleted all the same (seen on Maps of Making, pods written by mom-home) |
| a deleted pod's address answers 401, not 404 | normal: CSS answers a visitor the same for a name that never existed, so it does not tell whether a pod was there |
