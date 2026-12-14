# The collective's pipeline: pull as code, any format, a trigger

**Status: A built (2026-12-14) for collectives in the new layout; B, D, C
to come.** Written 2026-10-16, after reviewing the procedures against what was
live.

Order agreed: **A → B → D → C.** Until C, a pull runs on the connector's own
schedule or when asked (`collective_pull`); confrontation still runs by hand,
from claude.ai or Hermes.

## Vocabulary

The protocol's terms (`sc:Collective`, `sc:roster`, `sc:agent`,
`sc:confronter`, `sc:feature`, `sc:Sharing`, `sc:suggestedFolder`,
`sc:procedures`, `sc:guide`) are in `sc:` =
`https://w3id.org/solid-collective/vocab#` (solid-kit ADR 006 §7, amended
2026-11-17). New documents are written in `sc:`; the old `hs:`
(`https://pod.nicolasdb.eu/hyperscope/vocab#`) is still read, and
`hs:bundleFolder` is now `sc:suggestedFolder`. The pipeline's own terms
(`hs:declareePar`, `hs:statut`, `hs:instantane`, the colours...) stay in
`hs:` until a later vocabulary version.

**The agent is optional.** `sc:agent` is declared only with
`sc:feature sc:Sharing`, which requires exactly one. A collective without
Sharing is "membership only": no pull, no confrontation, no graph. Everything
below applies to collectives with Sharing; for the others the pipeline stops
at its first step, before reading anything.

## Where we are

**Since 2026-12-14, A is built for collectives in the new layout**
(`collective.ttl`, ADR 006 §10): the connector pulls as `sc:agent`, bytes
copied as they are, any format, on a schedule (`COLLECTIVE_PULL_COLLECTIVES`)
or through `collective_pull`. How: the README, "A collective's pull". A
collective still on `config.ttl` (HyperScope) keeps the state described
below until it moves.

What was true before A, and still is for the layout before:

- **Nothing runs on its own.** Pull and confrontation
  ([`../procedures/`](../procedures/README.md)) have only been run by hand,
  from a claude.ai session on the collective agent's connector. The
  `as:Announce` in the collective's `inbox/` says "follow this folder"; no
  process reads it.
- **Only text gets through.** The procedures copy a file by passing its
  content through the LLM: read, then write it back. Three limits break that:
  - `solid_read_resource` reads with `res.text()`: a `.docx`, `.pdf` or
    image comes back corrupted;
  - a tool call's body is capped near 100 kB (`MAX_BODY_BYTES`): a Markdown
    export from Google Docs with images inlined as base64 runs to several MB,
    so it cannot be written back, and it floods the agent's context first;
  - pull §4f therefore marks binaries `binaire-en-attente` (the 6 MB PNG of
    the 2026-10-01 run).
- **What's waiting:** Xavier tried `.docx`, `.pdf`, pictures, and Markdown
  with base64 images. His share is held back until this works. The folder he
  will pick holds a backlog.

**Bytes must stop passing through the LLM.** No change to the procedures'
wording fixes that.

## Identities: one WebID per agent

Every agent has its own WebID; no WebID is shared by two agents (Nicolas,
2026-10-16). Hermes runs MCP clients and has been tested against this
connector.

That splits the collective's side in two:

| Who | WebID | Holds | Does |
|---|---|---|---|
| the **puller** (code, in this connector) | `sc:agent`, the one members grant Read to | Read on members' shared folders; Read `inbox/`, `confrontations/`; Write `depots/` | follows announcements, snapshots, writes derived text, loads the graph |
| the **confronter** (LLM: Hermes, or claude.ai by hand) | its own, declared `sc:confronter` | Read `depots/`, `principles/`; Write `confrontations/`, `chantiers/` | confronts, writes report + sidecar |

- **Members grant one WebID, once.** Changing which LLM confronts, or
  running two, never asks members to grant again: the confronter's rights
  are on the collective's pod, given by its admin.
- **Settled in solid-kit ADR 006 §8** (2026-10-17): the confronter is
  declared `sc:confronter` in `config.ttl`; the graph is loaded by code as
  `sc:agent` after each confrontation; the sidecar's subject is the
  original in its snapshot, its `dcterms:creator` the member. Other LLM
  agents (a Discord bot) get rights on the collective's pod only, by
  audience, and are never in members' rules.

## A. Pull as code

**Built (2026-12-14), new layout only**: `src/snapshot.js` (the primitive,
used inside the pull, not exposed as its own tool), `src/collectivePull.js`
(steps 0 to 6), `src/pullScheduler.js` and the `collective_pull` tool. It
writes ADR 006 §10's English terms under `sc:`, in `collective/snapshots/`.
Not built: a pull for the layout before; the settle delay (ADR 006 §3);
`as:Undo`.

What was planned, kept as the record:

A connector feature acting as `sc:agent`, with no LLM in the path:

- **`solid_snapshot(source, target)`**, the primitive: GET with the agent's
  own credentials, PUT the same bytes with the same `Content-Type`, return
  size, a content hash and the source's keys. Any format, any size up to a
  cap. Keeps pull rule 5 (exact bytes) by construction.
- **The pull itself** (`procedure-pull.md` steps 1–6) as code: read
  announcements, check membership on both sides, list each source, compare
  keys, snapshot, write `provenance.ttl` and `sources.ttl`, report. Exposed
  as a tool (`collective_pull`) so claude.ai and Hermes can trigger it by
  hand, and callable by C without any LLM.
- **Hash the bytes** (ADR 006 §3, "only when the bytes changed"): CSS's ETag
  holds no content hash, so a re-save with the same content would otherwise
  make a new snapshot.
- `procedure-pull.md` v3 becomes the specification of this code and the
  report's reader, not steps an LLM performs.

## B. Derived text, for confrontation

ADR 001 and ADR 006 §3: text extracted from a file is an index, not truth.
The puller writes it beside the original, under a name that cannot be
mistaken for it (for example `<file>.texte.md`), and `provenance.ttl`
names both.

| Source | Derived text |
|---|---|
| `.md`, `.txt` | as is, with each `data:` URI (base64 image) replaced by `[image: <alt>, <type>, <size>]` |
| `.docx`, `.odt` | pandoc |
| `.pdf` | pdftotext; no text (a scan) is flagged, not guessed |
| images | none: the confronter is shown the image itself (MCP image content), up to a size cap, and the snapshot is marked |
| anything else | none; snapshotted, marked `format-non-lu` |

Confrontation reads the derived text only; the original stays untouched in
its snapshot. Each extraction records its outcome in `status.ttl`:
`texte-complet`, `texte-partiel` (what is missing) or `texte-echec`
(ADR 006 §8). A text too long for the confronter is read in parts, never
truncated.

## D. Ready for a backlog

- **Batches**: confrontation takes at most *K* pending snapshots per run,
  oldest first. "Pending" is already defined by the absence of a report, so
  the rest simply wait for the next run.
- **Before the first share, say what will be published**: in the
  backoffice's Share panel, the number of files, their types and total size
  in the folder picked (solid-backoffice; a share publishes everything
  inside, which makes the consent heavier with a backlog).
- **No size cap on the pull**: code streams the bytes. An unread format is
  snapshotted and marked, never refused silently.

## C. The trigger: webhooks from CSS, polling behind

ADR 006 §4 already chose CSS notifications (`WebhookChannel2023`) with a
poll as fallback. With the pull as code, the connector receives them
itself:

1. **The collective's `inbox/`.** The puller subscribes to it as
   `sc:agent` (container topic: `Add`). On each `Add`, it GETs the new item
   with its own credentials (the notification's body is never trusted). An
   `as:Announce` from a member or a member's declared agent: record the
   source, subscribe to it, pull it now. An `as:Undo`: mark it and
   unsubscribe. Anything else: leave it for the backoffice.
2. **Each followed folder.** Container topic: `Add`/`Remove` give new and
   removed files. Edits to an existing file may not reach the container's
   channel (open in ADR 006): subscribe to each file (`Update`), or leave
   edits to the poll. A settle delay per file (ADR 006 §3) turns a series
   of saves into one snapshot.
3. **Behind it, a scheduled pass**: conditional GETs on every followed
   source, for servers without notifications and for anything missed while
   the connector was down; and re-subscription before CSS drops channels
   (14 days by default).
4. **Then the confronter.** At the end of a pull that created snapshots
   (after their derived text and status), the connector calls the
   confronter with the list. Never earlier. It confronts
   `texte-complet`, `texte-partiel` (saying so) and images; `texte-echec`
   waits in the pull report for the admin. Batches as in D.

What it needs: a webhook route on the connector reachable by every server a
member's pod lives on (public, through the gateway; the CSS signature
checked as defence in depth, the GET staying the authority), and
subscriptions that survive a restart (stored, re-created at boot).

## Elsewhere, when this starts

- **solid-backoffice**: the summary before sharing (D).
- **Each collective's pod copy** of the procedures (`sc:procedures`):
  updated by its admin when pull v3 ships.
