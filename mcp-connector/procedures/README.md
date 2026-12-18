# Procedures

Written instructions for a collective's agent: what it reads, what it writes,
in which order, and what it must never do. They implement
[ADR 006](https://github.com/nicolasdb/solid-kit/blob/main/docs/adr/006-membership-and-publication-by-pull.md) on the agent's
side, as the backoffice implements it on the member's and the admin's side.

| Procedure | Version | Runs as | Does | Writes to |
|---|---|---|---|---|
| [`procedure-pull.md`](procedure-pull.md) | v3 | the collective's agent | follows what members announced, snapshots what changed | `depots/` only |
| [`procedure-confrontation.md`](procedure-confrontation.md) | v4 | the collective's agent | reads each new snapshot against the collective's principles, describes it in a Turtle sidecar, loads the graph | `confrontations/` (report + sidecar, `sujets.ttl` append), `chantiers/` (append), the graph (`graph_ingest`) |
| [`procedure-contribution.md`](procedure-contribution.md) | v4 | a member's own agent | draws on the collective's graph, deposits in `<dossier-partage>` citing what it builds on, reads the member's inbox | the member's own `<dossier-partage>` only |

**Why they live beside the connector** (moved from solid-kit
`docs/procedures/` on 2026-10-16, with the `collectif` skill, now
[`../skills/collectif/`](../skills/collectif/SKILL.md)): they are written
against this connector's tools, so a procedure and the connector it calls
ship in the same release. The protocol they implement, ADR 006, stays in
solid-kit. What comes next for them (pull as code, any file format, a
trigger): [`../docs/collective-pipeline.md`](../docs/collective-pipeline.md).

The skill is v2.1 ([below](#vocabulary-2026-11-17)) and ships one text beside
it, [`creation.md`](../skills/collectif/creation.md), for an agent
accompanying the person who creates a collective. It is the only text the
skill does not read from a pod: no pod holds it before the collective
exists.

Each one is an input → process → output module: it names what it reads,
what it writes, and it is the only writer of its output.

**One text for every collective.** No procedure holds a collective's
address. Each starts by resolving the collective (contribution: the
member's `org:memberOf` → `config.ttl`, then the folder the member chose in
their own `settings/collectives.ttl`; pull and confrontation: `config.ttl`,
then a check that it names an agent, shares, and that the connector's WebID is
that agent, stopping otherwise).
They are in French, were first run by hand from a claude.ai session with the
agent's own connector (2026-09-24, see ADR 006, "Live evidence"), and are
meant to guide Hermes or any other LLM agent as well: the protocol does not
care who runs it.


## Placeholders

What each procedure resolves at its step 0, and how the text names it:

| In prose | In Turtle templates | What it is |
|---|---|---|
| `<pod-collectif>` | `<POD-COLLECTIF>` | the folder that holds `config.ttl` |
| `<collectif>` | `<IRI-DU-COLLECTIF>` | the subject `a sc:Collective`, or `a hs:Collective` in an older `config.ttl` (what members cite in `org:memberOf`) |
| `<agent-commun>` | `<AGENT-COMMUN>` | `sc:agent` (`hs:agent` in an older one); optional, see [Vocabulary](#vocabulary-2026-11-17) |
| `<dossier-partage>` | `<URL-DU-DOSSIER-PARTAGE-DU-MEMBRE>` | contribution: `sc:folder` (`hs:folder` in an older file) of the member's `settings/collectives.ttl` entry for `<collectif>` (solid-backoffice `docs/reference/collectives-file.md`); pull: `as:object` of the announcement. `sc:suggestedFolder` (was `hs:bundleFolder`) is only the collective's suggestion |
| — | `<NOM-DU-COLLECTIF>` | `foaf:name` of the collective in `config.ttl` |

Uppercase marks a value to substitute inside Turtle, where `<…>` is already
an IRI. A prefix is **not** a placeholder: it is the same for every
collective. New documents use `sc:`, old ones keep their `hs:`, and the
pipeline's own terms stay `hs:` for now
([Vocabulary](#vocabulary-2026-11-17)).

## Copied, not shared

Like the kit itself ([ADR 004](https://github.com/nicolasdb/solid-kit/blob/main/docs/adr/004-kit-is-copied-not-packaged.md)), a
collective copies these to its pod and makes them its own: its principles,
its thresholds, its own history. The versions here are the reference that
copies are compared against, and the place where a fix to the protocol lands
first.

**On the pod, procedures live beside the principles**, flat in
`principles/` (`principles/procedure-*.md` next to `cultivate.md` or the
collective's equivalent). `config.ttl` points there with `sc:procedures` (`hs:procedures` in an older one), so
no agent writes the path in. The earlier `procedures/` folder is
deprecated. Read only for the agent and the members, changed only by
ceremony: a procedure is a rule the agent applies on the collective's
behalf, like a principle. Members already hold Read on `principles/`
(solid-backoffice grants it on acceptance), so they can read what their
agent does.

**The agent proposes and a person applies.** A procedure is the agent's own
instruction; an agent that rewrites it, prompted by a document it just read,
rewrites its own rules. So the agent has Read on the procedures, not Write:
it writes a proposed change (a diff and its reason) where it already writes,
and a person applies it.

**What a copy may add.** A collective keeps its own history in annexes of
its copy, never here. HyperScope's copy has two: confrontation annexe C
(flat files from the 2026-09-24 test) and pull annexe D (`output2hyperscope/`,
literal `hs:fichier` on early snapshots). The generic texts point to such
annexes without numbering them.

**Changes come back here** when they fix the protocol rather than a
collective's own choices, so another collective's copy can be compared
against this reference. Each procedure carries its version in its title;
how a copy learns it is behind is [open](#open).

## Creation v1.3, 2026-12-03

From the `mom-team` run on pod.mapsofmaking.org (log: mapsofmaking/vps-infra
`docs/reference/mom-team-practice-log.md`). The common agent is **advised
before `config.ttl`**: not required, but most of a collective's functions
will run through it, and changing it after the first share makes every
member share again. `creation.md`: question 4 says so; the membership half
gets a row "no common agent yet" (You → New agent, then "May act for you")
before the draft; when the agent exists, the first `config.ttl` already
declares `sc:feature sc:Sharing` and `sc:agent`, so it is not replaced
later. Membership only stays a choice. `SKILL.md` names v1.3; procedures
unchanged. Re-upload the skill to claude.ai after merge (a `.skill` zip with
both files).

## Skill v2.2 and creation v1.2, 2026-11-28

From practice: OpenFab and Syntonie set up as collectives on
pod.syntonie.be, with an agent (OF_claude) running `creation.md` v1.1, both
accounts on WebIDs of their own domain (static cards; solid-kit ADR 002
amendment of 2026-11-26). Log: openfab-lab/syntonie
`docs/inscription/pratique-collectifs.md`. Issue #64.

- **The profile is read with its extended profile** (`rdfs:seeAlso` /
  `foaf:isPrimaryTopicOf`, one level, inside a `pim:storage` it declares),
  for `acl:delegates`, `org:memberOf` and `ldp:inbox`: SKILL.md step 2,
  `creation.md`, and the pull and confrontation procedures where they read
  a member's agent. The agent found `about.ttl` on its own; the text now
  says it, as `src/memberDelegates.js` does since 7.3.0-10.
- **Questions before the draft** (`creation.md`): short name, display name,
  slogan and description, membership only or a common agent; proposed from
  the project's context when it has them, and confirmed. The file is
  written once, complete for its stage, naming nothing that does not exist
  yet: `sc:procedures` and `sc:guide` wait for their folders, and the
  sharing lines come in a step of their own.
- **New file and paste, never "upload the template"**: a newcomer does not
  know the backoffice's `templates/`. The roster is one line.
- **`members.ttl`** is the default roster name, like every other English
  name; `sc:roster` decides, so `membres.ttl` keeps working.
- **The roster's own rules are checked by the person**: the agent cannot
  read an `.acl`, and "Only me" looks the same inherited or own; the proof
  is `members.ttl.acl` under Technical rules. "Only me" keeps the signed-in
  account alone, so a co-owner (the parent collective) is added back.
- **The common agent is chosen before the first share** (changing it means
  every member shares again), distinct from the coordinator's operator
  agent; the `inbox/` read rule is given as a block to paste.
- **Accepting gives Read on the roster to every agent the requester
  declares**: said before the first accept.

The procedures' rules are unchanged: only their reading of a profile (with
its extended profile) and the roster's default name are aligned. Copies on
collectives' pods are not touched; a collective takes the new text by its
own ceremony. The claude.ai skill is uploaded by hand: re-upload
`SKILL.md` and `creation.md` after merge.

## Vocabulary, 2026-11-17

[ADR 006 §7 was amended](https://github.com/nicolasdb/solid-kit/blob/main/docs/adr/006-membership-and-publication-by-pull.md#7-amended-2026-11-17-the-address-in-stages-the-agent-optional)
the same day (vocabulary:
[`docs/vocab/vocab.ttl`](https://github.com/nicolasdb/solid-kit/blob/main/docs/vocab/vocab.ttl)
in solid-kit). The protocol's terms move to
`https://w3id.org/solid-collective/vocab#` (`sc:`); documents written before
keep `https://pod.nicolasdb.eu/hyperscope/vocab#` (`hs:`). Readers accept
both, writers write `sc:` only. Here:

| File | Before → after | Change |
|---|---|---|
| `procedure-pull.md` | v2 → v3 | §0 reads `config.ttl` in either vocabulary and **stops** when it names no agent, or (in `sc:`) does not declare `sc:feature sc:Sharing`: nothing is shared, so nothing to pull. `hs:bundleFolder` → `sc:suggestedFolder`. |
| `procedure-confrontation.md` | v3 → v4 | The same §0 stop: no pull, no snapshot, no graph. |
| `procedure-contribution.md` | v3 → v4 | §0 reads `config.ttl` and `settings/collectives.ttl` (`sc:SharedFolder`, `sc:collective`, `sc:folder`) in either vocabulary. A collective without Sharing has no shared folder and no graph: the agent says so and deposits nothing. |

What the three share:

- **Only the protocol terms moved**: the collective's description
  (`Collective`, `roster`, `agent`, `confronter`, `feature`, `Sharing`,
  `suggestedFolder`, `procedures`, `guide`, `requires`) and what a member's
  pod keeps (`SharedFolder`, `collective`, `folder`; the backoffice's
  `Followed` and its fields). The **pipeline's terms stay `hs:`**, in what the
  procedures write: `declareePar`, `statut`, `remplaceePar`, `instantane`,
  `fichier`, `cleSource`, `annonce`, `via`, the sources' and the
  confrontation's own terms, the colours. They join `sc:` once running the
  pipeline has settled them: adding a term is not a rename. The "never replace
  the `hs:` prefix" rule of the earlier texts now reads: the pipeline's terms
  stay `hs:`; for the rest, read both, write `sc:`.
- **The agent is optional.** `sc:feature sc:Sharing` needs exactly one
  `sc:agent`; without Sharing a collective is membership only (accepting
  grants Read on the roster alone). An old `config.ttl` keeps its rule:
  `hs:agent` and `hs:bundleFolder` required, sharing on without saying so.
- **A property given in both vocabularies is refused**, by the connector
  (`src/collectiveGraph.js`) and by the procedures, never merged: a guessed
  agent is a grant to the wrong party. In the connector, `graph_ingest` on a
  collective with no agent says there is no agent to ingest as, and
  `graph_query` says there is no graph, before reading the roster.
- **The `collectif` skill is v2.1** (`SKILL.md`, `creation.md` v1.1): the same
  reading, the `config.ttl` draft in `sc:`, the membership half without an
  agent (the earlier "future address" step is gone), the pipeline half adding
  `sc:feature sc:Sharing` and `sc:agent`.
- **Copies on pods.** A copy of the earlier versions keeps working on an
  `hs:` `config.ttl`, which is all HyperScope and Maps of Making have until
  their owners migrate them (ADR 006 §7, last step). It does **not** work on
  an `sc:` one: it looks for `hs:agent`. So a new collective (OpenFab) copies
  the new versions, and an existing one changes its copy by ceremony before
  its `config.ttl` moves.

Not done here: the w3id redirect (a pull request to `perma-id/w3id.org`;
nothing dereferences the namespace), the backoffice's template, and each
existing `config.ttl`.

## Skill v2, 2026-11-17

From the review of one case: OpenFab, a fablab, registers on Maps of
Making, turns its pod into a collective, then invites its members. The v1
skill started from
a `config.ttl` that already existed: it asked for one, stopped without
`hs:procedures`, and knew two roles. It could neither help create a
collective nor greet someone with no account. `skills/collectif/SKILL.md`
v1 → v2:

- **Accueil**, a third role: the person has no WebID, or the connector is
  neither their agent nor `hs:agent`. The agent reads only what is public
  (`config.ttl`, and `hs:guide`, now public as a whole), proposes one next
  step from `onboarding.md`, gives the invitation address, and writes
  nothing, not even to an inbox. It needs no right on any pod.
- **Creation**: the person is setting up a collective whose `config.ttl` is
  missing or incomplete → `creation.md`. An agent cannot do those writes, by
  design: they need Control, and `config.ttl` must never be writable by the
  agent it names. So the agent drafts `config.ttl` and checks from outside,
  reads only; the person does each step in the backoffice, signed in as the
  collective's account. Its table has two halves: membership (account,
  inbox, `config.ttl` made public, `membres.ttl` with rules of its own) and
  the pipeline, opt-in (the agent, "May act for you", `hs:agent`, the
  agent's reads, `principles/`, `guide/`, the shared folders). `hs:agent` and
  `hs:bundleFolder` are still required by both parsers, so a
  membership-only collective still names an agent's address. (Lifted the same day:
  [Vocabulary](#vocabulary-2026-11-17).)
- **The common agent in a shared channel** (Matrix, Discord…) only greets.
  The person speaking acts as admin only in a session the admin opened; in
  a channel nobody does, so no pull or confrontation starts from there.
- **The invitation address** is read from `config.ttl`, `schema:url` (0–1,
  schema.org like `schema:slogan`), never composed by an agent.
- **A new invariant**: no agent writes a collective's `config.ttl` or a rule
  (`.acl`), even on its own human's pod. The collective's own agent works
  for the account that owns that pod, so "never write on someone else's
  pod" did not cover it.

The procedures are unchanged. Found on the way and corrected in
solid-backoffice's how-to in the same pass: it named `agents/agent#me`
(the backoffice creates agents at `profile/<name>#me`), and said creating
the agent declares `acl:delegates` (that is "May act for you", a separate
step on You).

## Contribution v3, 2026-10-16

The member chooses the folder they share (solid-backoffice slice G); the
collective's `hs:bundleFolder` became a suggestion. `procedure-contribution.md`
v2 → v3: §0 reads the choice in the member's `settings/collectives.ttl`
(Read for the member's agents, given when they share). No entry means
nothing is shared with that collective: the agent says so and deposits
nothing, never falling back to `hs:bundleFolder`, which may be a folder the
collective's agent cannot read. Pull and confrontation are unchanged: they
already follow the announcement's `as:object`, not `hs:bundleFolder`.

Members who shared before slice G have no entry yet; sharing again from the
backoffice writes it.

## Cleanup of 2026-10-01

The three procedures were made generic on HyperScope's pod by its agent, and
taken back here the same day.

| File | Before → after | Change |
|---|---|---|
| `procedure-contribution.md` | v1 → v2 | New §0, resolve the collective: `org:memberOf` from the profile → `config.ttl` → `hs:agent`, `hs:roster`, `ldp:inbox`, `hs:bundleFolder`. Never trust the folders on the pod. Several collectives: ask which. HyperScope addresses replaced by placeholders. |
| `procedure-confrontation.md` | v2 → v3 | §0: resolve the collective and check the connector's WebID is `hs:agent`, else stop. Placeholders in Turtle templates. 🟩/🟧/🟥 is a stigmergic signal, never a judgement or a sanction. HyperScope's flat-file case moved to its pod-only annexe C. |
| `procedure-pull.md` | v1 → v2 | Step 0, check the role. File table expressed through `config.ttl`. A nick without `foaf:member` is not a member. Annexes B and C in placeholders. HyperScope's history moved to its pod-only annexe D. |

Vocabulary in the same pass: the `sujets.ttl` example's definition reads
« délibère / qui porte quoi », not « décide / qui décide quoi »; a human's
part is a « confirmation » or a « proposition à délibérer », never a
decision the agent waits for. The procedures no longer name `access-log/`:
they say a read leaves « une trace consultable par lui » (see open below).

## Governance

A procedure is a rule the collective's agent follows on the collective's
behalf, so changing one is a governance act, not an edit: the strongest
ceremony, a deliberation between members (see solid-kit `guide/glossaire.md`,
« Cérémonie »). How a collective holds that deliberation (threshold, who
confirms) is still to be deliberated, alongside its principles.

## What must stay in step

- **The backoffice's files.** The roster, `config.ttl` and the messages in
  `inbox/` are defined by `solid-backoffice` (`docs/reference/collective-files.md`,
  `docs/examples/`). When one changes there, the procedures are checked here.
- **Creating a collective.** The backoffice's
  `docs/how-to/set-up-a-collective.md` and `templates/collective/config.ttl`
  now have a counterpart here, [`creation.md`](../skills/collectif/creation.md):
  the same steps in the same two halves, the backoffice's labels, the same
  `config.ttl`. When one changes, check the other.
- **ADR 006 §3.** The snapshot path the procedures use,
  `depots/<nick>/<file-slug>/<AAAA-MM-JJTHHMM>/`, is what the live runs
  produced. ADR 006 §3 still says `<member-slug>/<bundle-slug>/<published>-<etag>/`.
  One of the two has to change; open.

## Open

- **The `hs:` namespace**: decided on 2026-11-17, no longer open. The
  protocol's terms are `https://w3id.org/solid-collective/vocab#`; `hs:`
  stays for the pipeline's terms until `sc:` adds them
  ([ADR 006 §7, amended](https://github.com/nicolasdb/solid-kit/blob/main/docs/adr/006-membership-and-publication-by-pull.md#7-amended-2026-11-17-the-address-in-stages-the-agent-optional);
  [above](#vocabulary-2026-11-17)). What stays open is the pipeline terms
  themselves, and when HyperScope's and Maps of Making's `config.ttl` move.
- **`schema:url`**, the invitation address in `config.ttl` (2026-11-17):
  agents read it, the backoffice ignores it. It is a protocol field all the
  same, and should be recorded in solid-kit ADR 006, beside `schema:slogan`.
- **`access-log/` is deprecated** (EPIC9): read receipts move to a log
  server fed on `.acl` reads, consultable per account. The procedures are
  already neutral. The pull as code writes no receipts since 2026-12-18
  (its trace is `provenance.ttl`); `solid_read_resource` still writes a
  best-effort one and names `access-log/`, to update with EPIC9. Whether
  « une trace consultable par lui » still holds for the pull, through the
  snapshots and the notification, is for the collective to confirm.
- **Keeping a pod copy in step.** A version header in each procedure (it is
  in the title today) plus a `principles/VERSION`, and a backoffice command
  « mettre à jour les procédures », run as a ceremony. Not built.

## Proposed, not adopted

From the live run of 2026-10-01 (ADR 006, "Live evidence"). Each changes a
procedure every collective follows, so each is a proposal to deliberate,
not an edit; none is in the texts above.

| Proposal | Procedure | What it addresses |
|---|---|---|
| `s-appuie-sur` gives the snapshot's **file**, not its folder | contribution | links to a folder enter the graph with no title |
| Update `sources.ttl` by Turtle append, not by rewriting it whole | pull | cost and risk of a full rewrite on every pull (an append on the same subject gave the same result) |
| Abstracts name methods and devices, not only themes | confrontation | links the graph cannot see because it holds abstracts, not text |
| Give weight to the author's own `sujets:` (self-signification) | confrontation | who signifies the trace: today the common agent alone classifies and flags |

Also seen, no change proposed: an IRI mis-encoded by the agent in
`sources.ttl` (fixed in the same session; reread IRIs before writing), and
two new subjects in one day, a pace to watch.

