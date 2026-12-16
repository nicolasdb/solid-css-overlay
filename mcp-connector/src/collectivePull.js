/**
 * collectivePull.js
 *
 * The collective's pull as code (solid-kit ADR 006 §8, collective-pipeline.md
 * A): procedure-pull.md steps 0 to 6, run by the collective's agent
 * (sc:agent) with its own session, and no model anywhere in the path. The
 * procedure stays the specification; this file is its implementation for
 * collectives in the new layout (entry file collective.ttl, ADR 006 §10).
 *
 * What it writes, and only there: collective/snapshots/ on the collective's
 * pod (procedure rule 1). Never the inbox, never a member's pod (a read
 * receipt goes to the member's access-log/ by Append, which is receipt.js's
 * rule, not a write of the pull).
 *
 * - collective/snapshots/sources.ttl: the record of followed sources, their
 *   files, the last key and hash of each, and the announcements processed.
 *   Updated after each file, so an interruption loses little. Written whole,
 *   but from its own triples: anything a person added that the pull does not
 *   manage (a phase-0 source, a replacedBy) is kept as it was.
 * - collective/snapshots/<member-nick>/<file-slug>/<YYYY-MM-DDTHHMM>/: the
 *   file under its original name and exact bytes, then provenance.ttl LAST.
 *   A folder without provenance.ttl is an interrupted snapshot: reported,
 *   never completed or deleted (procedure §4d).
 *
 * Terms are written in English under sc: (ADR 006 §10's table: declaredBy,
 * status, snapshot, file, sourceKey, lastKey, lastSnapshot, announcement,
 * processed, replacedBy, via, source, element, member). They are reserved,
 * not yet in vocab.ttl. The pull adds a few the table does not have, flagged
 * where they are defined (STATUS, and sha256 / pendingSnapshot in TERMS).
 * A sources.ttl in hs: and French (a pull run by hand before) is read too;
 * one property given under both names is refused, as config.ttl's are.
 *
 * Read receipts: one per member file whose bytes are actually read (a GET of
 * the file). Listing a folder, or a HEAD for a key, writes none: an unchanged
 * folder leaves no trace in the member's access log. Profiles are public
 * documents and get none either, as in graph_query.
 *
 * Expired sessions. A client-credentials token lasts about 10 minutes with no
 * refresh (mcp-server.js, /healthz), and a scheduled pass does not go through
 * safeHandler. Without care, every member GET after that answers 401 and each
 * source would be marked access-revoked: wrong, and only a new announcement
 * undoes it. So every request goes through pullFetch, which re-authenticates
 * on a 401 and retries that request once. A 401 that survives a fresh login
 * is an answer about access.
 */

const crypto = require("crypto");
const N3 = require("n3");
const collectiveGraph = require("./collectiveGraph");
const { listContainerDetailed } = require("./podClient");
const { memberDelegatesTo, memberDeclares } = require("./memberDelegates");
const { isForeignResource, writeReadReceipt } = require("./receipt");
const { storageOfWebId } = require("./podRoot");
const { readBytes, writeNew, DEFAULT_MAX_BYTES } = require("./snapshot");

const { namedNode, literal } = N3.DataFactory;
const { NS, getTurtle, parseTurtle, objectsOf } = collectiveGraph;

const AS = "https://www.w3.org/ns/activitystreams#";
const ORG = "http://www.w3.org/ns/org#";
const DCT = "http://purl.org/dc/terms/";
const XSD = "http://www.w3.org/2001/XMLSchema#";
const RDF_TYPE = NS.rdf + "type";
const FOAF_MEMBER = NS.foaf + "member";
const FOAF_NICK = NS.foaf + "nick";

/**
 * The pipeline's terms: English name (written, under sc:) -> the hs: name a
 * pull by hand wrote before (read only). null: no older name.
 * sha256 and pendingSnapshot are NEW, not in ADR 006 §10's table:
 * - sha256: the hex SHA-256 of the bytes, in provenance.ttl and on each file
 *   of sources.ttl (§3 asks provenance to record "a hash of the bytes").
 * - pendingSnapshot: set on a file just before its snapshot is written and
 *   cleared after provenance.ttl, so the next pass can find an interrupted
 *   one without walking every snapshot folder.
 */
const TERMS = {
  source: "source",
  member: "membre",
  status: "statut",
  declaredBy: "declareePar",
  announcement: "annonce",
  element: "element",
  file: "fichier",
  sourceKey: "cleSource",
  lastKey: "derniereCle",
  lastSnapshot: "dernierInstantane",
  processed: "traitee",
  replacedBy: "remplaceePar",
  sha256: null,
  pendingSnapshot: null,
};

/**
 * Statuses, ADR 006 §10's English values, and the French ones read from an
 * older record. NEW, not in §10's table: "pulled" (a file's status once
 * snapshotted, French "tire"), "pending-human" ("en-attente-humaine") and
 * "not-for-this-collective" (an announcement whose as:target is another
 * collective).
 */
const STATUS = {
  followed: "followed",
  accessRevoked: "access-revoked",
  sourceGone: "source-gone",
  removedAtSource: "removed-at-source",
  memberRemoved: "member-removed",
  memberLeft: "member-left",
  replaced: "replaced",
  binaryPending: "binary-pending",
  pulled: "pulled",
  pendingHuman: "pending-human",
  notForThisCollective: "not-for-this-collective",
};
const FRENCH_STATUS = {
  suivie: STATUS.followed,
  "acces-retire": STATUS.accessRevoked,
  "source-disparue": STATUS.sourceGone,
  "retire-a-la-source": STATUS.removedAtSource,
  "membre-retire": STATUS.memberRemoved,
  "membre-parti": STATUS.memberLeft,
  remplacee: STATUS.replaced,
  "binaire-en-attente": STATUS.binaryPending,
  tire: STATUS.pulled,
  "en-attente-humaine": STATUS.pendingHuman,
};

/** Items of an inbox already read and found not to be an as:Announce (a Join, an Undo...), per collective, so each pass does not GET them again. */
const notAnnouncements = new Map();

/** A step-0..6 stop: the report says why, and nothing after it runs. */
class Stop extends Error {
  constructor(step, message) {
    super(message);
    this.step = step;
  }
}

function statusOf(err) {
  const status = err && (err.statusCode || err.status || (err.response && err.response.status));
  if (status) return status;
  const m = err && err.message && /\[(\d{3})\]/.exec(err.message);
  return m ? Number(m[1]) : null;
}

const hash = (s) => crypto.createHash("sha256").update(s).digest("hex");

/** Lowercase, no accents, dashes for anything else (procedure §4d). */
function slugify(text) {
  return String(text)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function safeDecode(segment) {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** A file's slug: its name without extension, slugified. "24.12.27 Synthèse réunion_jason_Nico.md" -> "24-12-27-synthese-reunion-jason-nico". */
function fileSlug(name) {
  const decoded = safeDecode(name);
  const stem = decoded.replace(/(?<=.)\.[^.]*$/, "");
  return slugify(stem) || "file";
}

/** The pull's moment as a folder name, UTC: 2026-12-14T1642. */
function folderStamp(date) {
  return date.toISOString().slice(0, 16).replace(":", "");
}

/** The last path segment of a URL, as the server encoded it: reused as is for the copy's name. */
function lastSegment(url) {
  const path = new URL(url).pathname;
  return path.slice(path.lastIndexOf("/") + 1);
}

/**
 * A version key in the procedure's tagged form, "modified=…;size=…;etag=…".
 * Only keys of the same kind are ever compared (procedure §4b): a listing's
 * modified+size with a listing's, an ETag with an ETag. Nothing is decoded
 * out of an ETag's format.
 */
function formatKey(key) {
  return ["modified", "size", "etag"]
    .filter((k) => key[k] !== undefined && key[k] !== null && key[k] !== "")
    .map((k) => k + "=" + key[k])
    .join(";");
}

function parseKey(text) {
  const key = {};
  if (!text) return key;
  for (const part of String(text).split(/;(?=(?:modified|size|etag)=)/)) {
    const i = part.indexOf("=");
    if (i > 0) key[part.slice(0, i)] = part.slice(i + 1);
  }
  return key;
}

/** True when both keys share a kind and agree on it; false when they differ or share none (then the bytes decide). */
function sameKey(now, last) {
  if (now.modified && now.size !== undefined && last.modified && last.size !== undefined) {
    return now.modified === last.modified && String(now.size) === String(last.size);
  }
  if (now.etag && last.etag) return now.etag === last.etag;
  return false;
}

/** An IRI safe inside <…> in Turtle. Inputs come from URL objects already; this only guards the characters Turtle refuses. */
function iri(url) {
  return "<" + String(url).replace(/[\x00-\x20<>"{}|^`\\]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")) + ">";
}

const lit = (text) => JSON.stringify(String(text)); // JSON's escapes are valid Turtle string escapes

/* ── sources.ttl ─────────────────────────────────────────────────────── */

/**
 * The pull's record, as triples. Reads sc: and the older hs: names, writes
 * sc: only; one subject giving one property under both names is refused
 * (ADR 006 §10, the rule config.ttl already follows).
 */
class SourcesRecord {
  constructor(url, quads, { etag = null, exists = false } = {}) {
    this.url = url;
    this.store = new N3.Store(quads);
    this.etag = etag;
    this.exists = exists;
    this.dirty = !exists;
    for (const term of Object.keys(TERMS)) {
      if (!TERMS[term]) continue;
      for (const s of this.store.getSubjects(namedNode(NS.sc + term), null, null)) this.values(s, term);
    }
  }

  node(fragment) {
    return namedNode(this.url + "#" + fragment);
  }

  values(subject, term) {
    const inSc = this.store.getObjects(subject, namedNode(NS.sc + term), null);
    const inHs = TERMS[term] ? this.store.getObjects(subject, namedNode(NS.hs + TERMS[term]), null) : [];
    if (inSc.length && inHs.length) {
      throw new Stop(1, `${this.url}: ${subject.value} gives ${term} both in sc: and as hs:${TERMS[term]}. The connector will not guess which one is meant; keep one.`);
    }
    return inSc.length ? inSc : inHs;
  }

  value(subject, term) {
    const v = this.values(subject, term)[0];
    return v ? v.value : null;
  }

  status(subject) {
    const v = this.value(subject, "status");
    return v ? FRENCH_STATUS[v] || v : null;
  }

  set(subject, term, object) {
    for (const pred of [NS.sc + term, TERMS[term] && NS.hs + TERMS[term]].filter(Boolean)) {
      for (const o of this.store.getObjects(subject, namedNode(pred), null)) this.store.removeQuad(subject, namedNode(pred), o);
    }
    if (object) this.store.addQuad(subject, namedNode(NS.sc + term), object);
    this.dirty = true;
  }

  add(subject, term, object) {
    if (this.values(subject, term).some((o) => o.equals(object))) return;
    this.store.addQuad(subject, namedNode(NS.sc + term), object);
    this.dirty = true;
  }

  setPlain(subject, predicate, object) {
    for (const o of this.store.getObjects(subject, namedNode(predicate), null)) this.store.removeQuad(subject, namedNode(predicate), o);
    this.store.addQuad(subject, namedNode(predicate), object);
    this.dirty = true;
  }

  /** Subjects whose `term` (either name) has the value `value`. */
  subjectsWith(term, value) {
    const preds = [NS.sc + term, TERMS[term] && NS.hs + TERMS[term]].filter(Boolean);
    return preds.flatMap((p) => this.store.getSubjects(namedNode(p), null, null).filter((s) => this.store.getObjects(s, namedNode(p), null).some((o) => o.value === value)));
  }

  sources() {
    const subjects = [NS.sc + "source", NS.hs + "source"].flatMap((p) => this.store.getSubjects(namedNode(p), null, null));
    return subjects.filter((s, i) => subjects.findIndex((t) => t.equals(s)) === i);
  }

  elements(source) {
    return this.values(source, "element");
  }

  serialize() {
    return new Promise((resolve, reject) => {
      const writer = new N3.Writer({ prefixes: { sc: NS.sc, hs: NS.hs, dcterms: DCT, as: AS, xsd: XSD }, baseIRI: this.url });
      writer.addQuads(this.store.getQuads(null, null, null, null));
      writer.end((err, text) =>
        err
          ? reject(err)
          : resolve(
              "# The collective's pull record (procedure-pull.md, Annex B; solid-kit ADR 006 §10).\n" +
                "# Written by the connector as the collective's agent, after each file.\n" +
                text
            )
      );
    });
  }
}

/* ── The pass ────────────────────────────────────────────────────────── */

function newReport(address, startedAt) {
  return {
    collective: address,
    agent: null,
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    stopped: null,
    announcements: { processed: 0, pendingHuman: [], notForThisCollective: [] },
    newSnapshots: [],
    unchanged: 0,
    statusChanges: [],
    anomalies: [],
    notes: [],
    receipts: { written: 0, failed: 0 },
  };
}

/** Every request of a pass, with one re-login and retry on a 401 (header comment, "Expired sessions"). */
function makePullFetch(identity, reauth) {
  let lastReauth = 0;
  return async function pullFetch(url, init) {
    let res = await identity.session.fetch(url, init);
    if (res.status === 401 && reauth && Date.now() - lastReauth > 60 * 1000) {
      lastReauth = Date.now();
      try {
        await reauth();
      } catch {
        return res;
      }
      res = await identity.session.fetch(url, init);
    }
    return res;
  };
}

/**
 * One pass of the pull over one collective, as `identity` (it must be the
 * collective's sc:agent). Never throws for a pod's answer: everything goes
 * into the report, whose shape is documented in the README ("The pull") and
 * is the input of the future notifier. Keep it stable.
 *
 * @param {string} address the collective's IRI or its collective.ttl
 * @param {{webId: string, label?: string, grantId?: string, session: {fetch: Function}}} identity
 * @param {{reauth?: Function, maxBytes?: number, now?: () => Date, audit?: Function}} [options]
 */
async function collectivePull(address, identity, options = {}) {
  const clock = options.now || (() => new Date());
  const started = clock();
  const report = newReport(address, started);
  const ctx = {
    identity,
    report,
    clock,
    stamp: folderStamp(started),
    fetch: makePullFetch(identity, options.reauth),
    maxBytes: options.maxBytes || DEFAULT_MAX_BYTES,
    audit: options.audit || (() => {}),
    step: 0,
  };
  try {
    await runPass(address, ctx);
  } catch (err) {
    report.stopped = err instanceof Stop ? { step: err.step, reason: err.message } : { step: ctx.step, reason: "unexpected error: " + err.message };
  }
  report.finishedAt = clock().toISOString();
  return report;
}

function anomaly(ctx, kind, message, extra = {}) {
  ctx.report.anomalies.push({ kind, message, ...extra });
}

async function runPass(address, ctx) {
  /* 0. The role. Nothing is written before every check here has passed. */
  let c;
  try {
    c = await collectiveGraph.loadCollective(address, ctx.fetch);
  } catch (err) {
    throw new Stop(0, err.message);
  }
  ctx.c = c;
  ctx.report.collective = c.group;
  ctx.report.agent = c.agent;
  if (c.layout !== "collective") {
    throw new Stop(0, `layout before: pull stays manual until the collective moves (solid-kit ADR 006 §10). ${c.configUrl} is a config.ttl; nothing was read or written.`);
  }
  if (!c.agent || !c.sharing) {
    throw new Stop(0, `${c.group} declares no sc:agent or no sc:feature sc:Sharing: it is membership only, so there is nothing to pull. Not an error.`);
  }
  if (ctx.identity.webId !== c.agent) {
    throw new Stop(0, `This identity (${ctx.identity.webId}) is not the collective's agent (sc:agent ${c.agent}): the pull is not for it.`);
  }
  ctx.accepted = acceptedTargets(c);

  /* 1. The state. */
  ctx.step = 1;
  ctx.snapshots = c.root + "collective/snapshots/";
  const head = await ctx.fetch(ctx.snapshots, { method: "HEAD" });
  if (head.status === 404) {
    throw new Stop(1, `${ctx.snapshots} does not exist. The agent never creates the collective's structure (ADR 006 §10): the owner sets it up (creation, or the backoffice's set-up step).`);
  }
  if (!head.ok) throw new Stop(1, `${ctx.snapshots} answered ${head.status}: the agent needs Read and Write there (ADR 006 §10, rules folder by folder).`);

  let roster;
  try {
    roster = parseTurtle((await getTurtle(c.roster, ctx.fetch)).text, c.roster);
  } catch (err) {
    throw new Stop(1, `The roster ${c.roster} could not be read: ${err.message}`);
  }
  ctx.members = objectsOf(roster, c.group, FOAF_MEMBER);
  ctx.nicks = new Map(roster.filter((q) => q.predicate.value === FOAF_NICK).map((q) => [q.subject.value, q.object.value]));
  for (const who of ctx.nicks.keys()) {
    if (!ctx.members.includes(who)) anomaly(ctx, "nick-without-member", `${who} has a foaf:nick in the roster but no foaf:member: not a member, ignored.`, { webId: who });
  }
  ctx.record = await loadRecord(ctx);
  ctx.announcementsNode = ctx.record.node("announcements");
  if (ctx.record.dirty) await save(ctx); // created from the model when absent
  await recoverPending(ctx);

  /* 2. New announcements. */
  ctx.step = 2;
  await readAnnouncements(ctx);

  /* 3. Membership, both sides. */
  ctx.step = 3;
  await checkMembership(ctx);

  /* 4 and 5. Each followed source; errors become statuses. */
  ctx.step = 4;
  for (const source of ctx.record.sources()) {
    if (ctx.record.status(source) !== STATUS.followed) continue;
    await pullSource(ctx, source);
  }
  ctx.step = 6;
}

/**
 * The as:target values that mean this collective: its IRI; its former
 * address, the same fragment in the other layout's entry file in the same
 * folder (ADR 006 §10 keeps an old IRI valid after a move, and mom-team's
 * old config.ttl is no longer readable, so no forwarding note can be read);
 * the address a forwarding note led from; and whatever the description says
 * is owl:sameAs it. `c.root` is the folder of the entry file loadCollective
 * actually read, not a pod root guessed from a WebID's shape (CLAUDE.md:
 * the connector never derives a pod root from a URL's shape).
 */
function acceptedTargets(c) {
  const accepted = new Map([[c.group, "self"]]);
  const fragment = new URL(c.group).hash;
  if (fragment) accepted.set(new URL((c.layout === "collective" ? "config.ttl" : "collective.ttl") + fragment, c.root).href, "former");
  if (c.movedFrom) accepted.set(c.movedFrom, "former");
  for (const alias of c.aliases || []) if (!accepted.has(alias)) accepted.set(alias, "alias");
  return accepted;
}

async function loadRecord(ctx) {
  const url = ctx.snapshots + "sources.ttl";
  const res = await ctx.fetch(url, { headers: { Accept: "text/turtle" } });
  if (res.status === 404) return new SourcesRecord(url, [], { exists: false });
  if (!res.ok) throw new Stop(1, `${url} answered ${res.status}: the pull cannot know what it follows.`);
  let quads;
  try {
    quads = parseTurtle(await res.text(), url);
  } catch (err) {
    throw new Stop(1, `${url} is not valid Turtle (${err.message}): fix it by hand, the pull will not overwrite it.`);
  }
  return new SourcesRecord(url, quads, { etag: res.headers.get("etag"), exists: true });
}

/**
 * Writes sources.ttl when it changed. If-Match on the ETag last seen, so a
 * hand edit made while the pass ran is not lost: the pass stops instead.
 */
async function save(ctx) {
  const record = ctx.record;
  if (!record.dirty) return;
  const headers = { "Content-Type": "text/turtle" };
  if (!record.exists) headers["If-None-Match"] = "*";
  else if (record.etag) headers["If-Match"] = record.etag;
  const res = await ctx.fetch(record.url, { method: "PUT", headers, body: await record.serialize() });
  if (res.status === 412) {
    throw new Stop(ctx.step, `${record.url} changed while the pull ran (someone else wrote it). Stopped so neither write is lost: run the pull again.`);
  }
  if (!res.ok) throw new Stop(ctx.step, `${record.url} could not be written: [${res.status}]. The agent needs Write on ${ctx.snapshots}.`);
  record.exists = true;
  record.dirty = false;
  record.etag = res.headers.get("etag");
  if (!record.etag) {
    const h = await ctx.fetch(record.url, { method: "HEAD" });
    record.etag = h.ok ? h.headers.get("etag") : null;
  }
}

function setStatus(ctx, subject, to, details) {
  const from = ctx.record.status(subject);
  if (from === to) return;
  const at = ctx.clock().toISOString();
  ctx.record.set(subject, "status", literal(to));
  ctx.record.setPlain(subject, DCT + "modified", literal(at, namedNode(XSD + "dateTime")));
  ctx.report.statusChanges.push({ ...details, from, to, at });
}

/* ── 1b. Snapshots a previous pass did not finish ────────────────────── */

async function recoverPending(ctx) {
  const record = ctx.record;
  const marked = [...record.store.getSubjects(namedNode(NS.sc + "pendingSnapshot"), null, null)];
  for (const element of marked) {
    const folder = record.value(element, "pendingSnapshot");
    const provenanceUrl = folder + "provenance.ttl";
    const res = await ctx.fetch(provenanceUrl, { headers: { Accept: "text/turtle" } });
    if (res.ok) {
      // Written to the end, then stopped before sources.ttl said so: adopt it.
      const quads = parseTurtle(await res.text(), provenanceUrl);
      const sha = objectsOf(quads, provenanceUrl, NS.sc + "sha256")[0];
      const key = objectsOf(quads, provenanceUrl, NS.sc + "sourceKey")[0];
      record.set(element, "lastSnapshot", namedNode(folder));
      if (sha) record.set(element, "sha256", literal(sha));
      if (key) record.set(element, "lastKey", literal(key));
      record.set(element, "status", literal(STATUS.pulled));
      ctx.report.notes.push({ kind: "snapshot-recovered", message: `${folder} was complete; the record now points at it.`, snapshotFolder: folder });
    } else if (res.status === 404) {
      const folderRes = await ctx.fetch(folder, { method: "HEAD" });
      if (folderRes.ok) {
        anomaly(ctx, "interrupted-snapshot", `${folder} has no provenance.ttl: an interrupted snapshot. Left as it is, never completed or deleted.`, {
          snapshotFolder: folder,
          sourceFile: record.value(element, "file"),
        });
      }
      // No folder at all: nothing was written before the stop.
    } else {
      anomaly(ctx, "pending-unchecked", `${provenanceUrl} answered ${res.status}; checked again next pass.`, { snapshotFolder: folder });
      continue;
    }
    record.set(element, "pendingSnapshot", null);
  }
  await save(ctx);
}

/* ── 2. Announcements ───────────────────────────────────────────────── */

async function readAnnouncements(ctx) {
  const { c, record } = ctx;
  if (!c.inbox) {
    anomaly(ctx, "no-inbox", `${c.configUrl} names no ldp:inbox: no announcement can be read.`);
    return;
  }
  let items;
  try {
    items = await listContainerDetailed(c.inbox, { fetch: ctx.fetch });
  } catch (err) {
    anomaly(ctx, "inbox-unreadable", `${c.inbox} could not be listed: [${statusOf(err) || err.message}]. Followed sources are still pulled.`);
    return;
  }
  const processed = new Set(record.values(ctx.announcementsNode, "processed").map((o) => o.value));
  if (!notAnnouncements.has(c.group) || notAnnouncements.get(c.group).size > 5000) notAnnouncements.set(c.group, new Set());
  const skip = notAnnouncements.get(c.group);

  for (const item of items) {
    if (item.isContainer || processed.has(item.url) || skip.has(item.url)) continue;
    // The inbox also holds as:Join (the backoffice's) and unknown messages:
    // read to know its type, never deleted, never answered (procedure rule 1).
    let quads;
    try {
      quads = parseTurtle((await getTurtle(item.url, ctx.fetch)).text, item.url);
    } catch (err) {
      anomaly(ctx, "announcement-unreadable", `${item.url}: ${err.message}`, { announcement: item.url });
      continue;
    }
    // The activity is the subject that carries as:actor, not necessarily <>:
    // a server may resolve <> differently in a posted body (Annex C).
    const activity = quads.find(
      (q) => q.predicate.value === AS + "actor" && quads.some((t) => t.subject.equals(q.subject) && t.predicate.value === RDF_TYPE && t.object.value === AS + "Announce")
    );
    if (!activity) {
      skip.add(item.url);
      continue;
    }
    const subject = activity.subject.value;
    await handleAnnouncement(ctx, item.url, {
      actor: objectsOf(quads, subject, AS + "actor")[0] || null,
      object: objectsOf(quads, subject, AS + "object")[0] || null,
      target: objectsOf(quads, subject, AS + "target")[0] || null,
    });
    record.add(ctx.announcementsNode, "processed", namedNode(item.url));
    ctx.report.announcements.processed += 1;
  }
  await save(ctx);
}

function recordAnnouncement(ctx, url, status, { actor, object, target }) {
  const node = ctx.record.node("announcement-" + hash(url).slice(0, 12));
  ctx.record.set(node, "announcement", namedNode(url));
  ctx.record.set(node, "status", literal(status));
  if (actor) ctx.record.setPlain(node, AS + "actor", namedNode(actor));
  if (object) ctx.record.setPlain(node, AS + "object", namedNode(object));
  if (target) ctx.record.setPlain(node, AS + "target", namedNode(target));
  ctx.record.setPlain(node, DCT + "created", literal(ctx.clock().toISOString(), namedNode(XSD + "dateTime")));
}

async function handleAnnouncement(ctx, url, activity) {
  const { actor, target } = activity;
  if (target) {
    const kind = ctx.accepted.get(target);
    if (!kind) {
      recordAnnouncement(ctx, url, STATUS.notForThisCollective, activity);
      ctx.report.announcements.notForThisCollective.push({ announcement: url, actor, object: activity.object, target });
      return;
    }
    if (kind !== "self") {
      ctx.report.notes.push({ kind: "former-address", message: `${url}: the announcement names the collective's former address (${target}); followed as this collective.`, announcement: url });
    }
  }
  let object = null;
  try {
    const u = new URL(activity.object);
    if (u.protocol === "https:" || u.protocol === "http:") object = u.href;
  } catch {
    // not an address: below
  }
  const pending = (reason) => {
    recordAnnouncement(ctx, url, STATUS.pendingHuman, activity);
    ctx.report.announcements.pendingHuman.push({ announcement: url, actor, object: activity.object, reason });
  };
  if (!actor || !object) return pending("no as:actor, or an as:object that is not an http(s) address");
  const member = await memberFor(ctx, actor);
  if (!member) return pending("the actor is neither on the roster nor a listed member's declared agent (acl:delegates)");
  follow(ctx, member, object, url);
}

/** The member an actor stands for: itself when on the roster, else the listed member whose profile declares it with acl:delegates. */
async function memberFor(ctx, actor) {
  if (ctx.members.includes(actor)) return actor;
  for (const member of ctx.members) {
    try {
      if (await memberDelegatesTo(member, actor, ctx.fetch)) return member;
    } catch {
      // an unreadable profile vouches for nobody
    }
  }
  return null;
}

/** One source per as:object: a re-share links its announcement to the existing source, never a second one. */
function follow(ctx, member, object, announcement) {
  const { record } = ctx;
  const existing = record.subjectsWith("source", object)[0];
  if (existing) {
    const holder = record.value(existing, "member");
    if (holder && holder !== member) {
      anomaly(ctx, "source-other-member", `${object} is already followed for ${holder}; the announcement ${announcement} from ${member} changes nothing.`, { announcement });
      return;
    }
    record.add(existing, "announcement", namedNode(announcement));
    const status = record.status(existing);
    // Only a new announcement makes a stopped source followed again (§3, §5);
    // "replaced" needs a person's confirmation instead.
    if (status !== STATUS.followed && status !== STATUS.replaced) {
      setStatus(ctx, existing, STATUS.followed, { source: object, member, reason: "announced again" });
    }
    return;
  }
  const node = record.node("source-" + (slugify(ctx.nicks.get(member) || "") || "member") + "-" + hash(object).slice(0, 8));
  record.set(node, "source", namedNode(object));
  record.set(node, "member", namedNode(member));
  record.add(node, "announcement", namedNode(announcement));
  record.setPlain(node, DCT + "created", literal(ctx.clock().toISOString(), namedNode(XSD + "dateTime")));
  setStatus(ctx, node, STATUS.followed, { source: object, member, reason: "announced" });
  for (const other of record.subjectsWith("member", member)) {
    if (!other.equals(node) && record.value(other, "declaredBy") === "session" && record.status(other) === STATUS.followed) {
      const previous = record.value(other, "source");
      anomaly(ctx, "phase-0-maybe-replaced", `${previous} (declared in session) may be replaced by ${object}: a person confirms, in session.`, { source: previous, member });
    }
  }
}

/* ── 3. Membership ──────────────────────────────────────────────────── */

async function checkMembership(ctx) {
  const { record } = ctx;
  const collectiveIris = [...ctx.accepted.keys()];
  const declares = new Map();
  for (const source of record.sources()) {
    // member-left is checked too, so a source resumes when both sides say yes
    // again (Nicolas, 2026-12-16). Without it, a person put on the roster by
    // an email invitation before pressing join (overlay#83, backoffice#74)
    // who shared first had the folder marked member-left on the first pass,
    // and it stayed so after they joined: only a new announcement revived it.
    // member-removed never resumes on its own: the collective decided that.
    const status = record.status(source);
    if (status !== STATUS.followed && status !== STATUS.memberLeft) continue;
    const member = record.value(source, "member");
    const sourceUrl = record.value(source, "source");
    if (!member) {
      anomaly(ctx, "source-without-member", `${sourceUrl} names no member: not pulled.`, { source: sourceUrl });
      continue;
    }
    if (!ctx.members.includes(member)) {
      setStatus(ctx, source, STATUS.memberRemoved, { source: sourceUrl, member, reason: "no longer on the roster" });
      continue;
    }
    if (!declares.has(member)) {
      try {
        declares.set(member, await memberDeclares(member, ORG + "memberOf", collectiveIris, ctx.fetch));
      } catch (err) {
        declares.set(member, null);
        anomaly(ctx, "profile-unreadable", `${member}'s profile could not be read (${err.message}): pulled as before.`, { member });
      }
    }
    const declared = declares.get(member);
    if (status === STATUS.followed && declared === false) {
      setStatus(ctx, source, STATUS.memberLeft, { source: sourceUrl, member, reason: "the profile no longer declares org:memberOf this collective" });
    } else if (status === STATUS.memberLeft && declared === true) {
      // An unreadable profile (null) leaves it as it is: resume only on a yes.
      setStatus(ctx, source, STATUS.followed, { source: sourceUrl, member, reason: "the profile declares org:memberOf this collective again" });
    }
  }
  await save(ctx);
}

/* ── 4. Pulling a source ────────────────────────────────────────────── */

/** The member's folder name under snapshots/: the roster's foaf:nick, else the source's first path segment (reported). */
function nickFor(ctx, member, sourceUrl) {
  const nick = slugify(ctx.nicks.get(member) || "");
  if (nick) return nick;
  const u = new URL(sourceUrl);
  const fallback = slugify(safeDecode(u.pathname.split("/").filter(Boolean)[0] || "")) || slugify(u.hostname.split(".")[0]) || "member";
  if (!ctx.reportedNick) ctx.reportedNick = new Set();
  if (!ctx.reportedNick.has(member)) {
    ctx.reportedNick.add(member);
    anomaly(ctx, "member-without-nick", `${member} has no foaf:nick in the roster: snapshots filed under "${fallback}", a label only.`, { member });
  }
  return fallback;
}

/** Every file under a followed folder: only listed, readable subfolders, never outside the source (procedure rule 4). */
async function listTree(ctx, root) {
  const files = [];
  const unlisted = [];
  const queue = [root];
  const seen = new Set();
  while (queue.length) {
    const container = queue.shift();
    if (seen.has(container)) continue;
    seen.add(container);
    let entries;
    try {
      entries = await listContainerDetailed(container, { fetch: ctx.fetch });
    } catch (err) {
      if (container === root) throw err;
      unlisted.push(container);
      anomaly(ctx, "subfolder-unreadable", `${container} could not be listed [${statusOf(err) || err.message}]: its files are left as they were.`, { source: root });
      continue;
    }
    for (const entry of entries) {
      if (!entry.url.startsWith(container) || entry.url === container) continue;
      if (entry.isContainer) queue.push(entry.url);
      else files.push(entry);
    }
  }
  return { files, unlisted };
}

async function pullSource(ctx, source) {
  const { record } = ctx;
  const sourceUrl = record.value(source, "source");
  const member = record.value(source, "member");
  const details = { source: sourceUrl, member };
  const nick = nickFor(ctx, member, sourceUrl);

  let files;
  let unlisted = [];
  try {
    if (sourceUrl.endsWith("/")) {
      ({ files, unlisted } = await listTree(ctx, sourceUrl));
    } else {
      // A file is its own element. Its key comes from a HEAD: no listing of
      // its parent, which the member did not share.
      const res = await ctx.fetch(sourceUrl, { method: "HEAD" });
      if (!res.ok) throw Object.assign(new Error(`HEAD ${sourceUrl} failed: [${res.status}]`), { statusCode: res.status });
      files = [{ url: sourceUrl, modified: null, size: null, etag: res.headers.get("etag") }];
    }
  } catch (err) {
    const status = statusOf(err);
    // 5. A refusal or an absence is a status to write down, never a problem
    // to solve: no retry, no other path (procedure rule 3).
    if (status === 401 || status === 403) setStatus(ctx, source, STATUS.accessRevoked, { ...details, reason: `[${status}]` });
    else if (status === 404) setStatus(ctx, source, STATUS.sourceGone, { ...details, reason: "[404]" });
    else anomaly(ctx, "source-unreadable", `${sourceUrl}: ${err.message}`, details);
    await save(ctx);
    return;
  }

  for (const entry of files) {
    await pullFile(ctx, source, entry, { sourceUrl, member, nick });
  }

  const listed = new Set(files.map((f) => f.url));
  for (const element of record.elements(source)) {
    const file = record.value(element, "file");
    if (!file || listed.has(file) || unlisted.some((u) => file.startsWith(u))) continue;
    if (record.status(element) !== STATUS.removedAtSource) {
      setStatus(ctx, element, STATUS.removedAtSource, { ...details, file, reason: "no longer in the listing" });
    }
  }
  await save(ctx);
}

function elementFor(ctx, source, fileUrl) {
  const { record } = ctx;
  const existing = record.elements(source).find((el) => record.value(el, "file") === fileUrl);
  if (existing) return existing;
  const node = record.node("file-" + hash(fileUrl).slice(0, 12));
  record.set(node, "file", namedNode(fileUrl));
  record.add(source, "element", node);
  return node;
}

/** <snapshots>/<nick>/<file-slug>/, kept for a file once it has a snapshot, so its history stays in one folder. */
function snapshotBase(ctx, element, fileUrl, { sourceUrl, nick }) {
  const { record } = ctx;
  const last = record.value(element, "lastSnapshot");
  if (last) return new URL("../", last).href;
  // A file in a subfolder is slugged with its path inside the source
  // ("notes/a.md" -> "notes-a"): two "a.md" in two subfolders would
  // otherwise share one history. At the source's top level it is the
  // procedure's slug exactly.
  const relative = sourceUrl.endsWith("/") && fileUrl.startsWith(sourceUrl) ? fileUrl.slice(sourceUrl.length) : lastSegment(fileUrl);
  const parts = relative.split("/");
  const slug = [...parts.slice(0, -1).map((p) => slugify(safeDecode(p))), fileSlug(parts[parts.length - 1])].filter(Boolean).join("-") || "file";
  let base = `${ctx.snapshots}${nick}/${slug}/`;
  const taken = ["lastSnapshot", "pendingSnapshot"].some((term) =>
    record.store
      .getQuads(null, namedNode(NS.sc + term), null, null)
      .some((q) => q.object.value.startsWith(base) && record.value(q.subject, "file") !== fileUrl)
  );
  if (taken) {
    const other = base;
    base = `${ctx.snapshots}${nick}/${slug}-${hash(fileUrl).slice(0, 6)}/`;
    anomaly(ctx, "slug-collision", `${other} already holds another file's history: ${fileUrl} is filed under ${base}.`, { sourceFile: fileUrl });
  }
  return base;
}

/** provenance.ttl, Annex A's model in ADR 006 §10's English terms. */
function provenanceTurtle({ fileUrl, member, agent, at, name, key, sha, contentType, announcements, declaredBy }) {
  const statements = [
    "a prov:Entity",
    `prov:wasDerivedFrom   ${iri(fileUrl)}`,
    `prov:wasAttributedTo  ${iri(member)}`,
    `prov:generatedAtTime  ${lit(at)}^^xsd:dateTime`,
    `prov:wasGeneratedBy   [ a prov:Activity ; prov:wasAssociatedWith ${iri(agent)} ; sc:via "connector" ]`,
    // A relative IRI to the copy beside this file, never a literal (Annex A).
    `sc:file               ${iri(name)}`,
    `sc:sourceKey          ${lit(key)}`,
    `sc:sha256             ${lit(sha)}`,
  ];
  if (contentType) statements.push(`dcterms:format        ${lit(contentType)}`);
  if (announcements.length) statements.push(`sc:announcement       ${announcements.map(iri).join(", ")}`);
  else if (declaredBy) statements.push(`sc:declaredBy         ${lit(declaredBy)}`);
  return [
    "@prefix prov: <http://www.w3.org/ns/prov#> .",
    "@prefix dcterms: <http://purl.org/dc/terms/> .",
    "@prefix sc: <https://w3id.org/solid-collective/vocab#> .",
    "@prefix xsd: <http://www.w3.org/2001/XMLSchema#> .",
    "",
    "<> " + statements.join(" ;\n    ") + " .",
    "",
  ].join("\n");
}

/**
 * The receipt for one member file read. The member's pod is the storage
 * their own profile declares (pim:storage, podRoot.js rule 1) when the file
 * lies inside it: a member shares one folder, so walking up from the file
 * meets a container the agent cannot read and finds no pod. Otherwise the
 * walk, as for solid_read_resource.
 */
async function receipt(ctx, url, member) {
  const { identity } = ctx;
  try {
    let podRoot = null;
    if (member) {
      const storage = await storageOfWebId(member, ctx.fetch).catch(() => null);
      if (storage && url.startsWith(storage.endsWith("/") ? storage : storage + "/")) podRoot = storage;
    }
    const foreign = podRoot ? podRoot !== (await storageOfWebId(identity.webId, ctx.fetch)) : await isForeignResource(url, identity.webId, ctx.fetch);
    if (!foreign) return;
    await writeReadReceipt(
      { resourceUrl: url, readerLabel: identity.label, readerWebId: identity.webId, outcome: "read", grantId: identity.grantId, podRoot },
      { fetch: ctx.fetch }
    );
    ctx.report.receipts.written += 1;
  } catch (err) {
    // A receipt is a side effect, never a gate (receipt.js): the read
    // happened, so the pass goes on. But the member was promised a trace of
    // every read, so a missing one is an anomaly, with its cause. Counted
    // only, it went unseen: on MoM's first pass (2026-12-16) the report said
    // "failed: 1" and the journal "error", and nobody could tell a missing
    // Append grant from a missing access-log/ folder.
    const status = err && Number.isInteger(err.statusCode) ? err.statusCode : null;
    const cause = status ? `answered ${status}` : `failed: ${String((err && err.message) || err).slice(0, 200)}`;
    ctx.report.receipts.failed += 1;
    anomaly(ctx, "receipt-failed", `${url}: read, but no receipt in the member's access-log/ (it ${cause}). The agent needs Append on that folder.`, {
      file: url,
      member,
      status,
    });
    ctx.audit({ label: identity.label, tool: "read_receipt", resource: url, outcome: status ? `error ${status}` : "error" });
  }
}

async function pullFile(ctx, source, entry, where) {
  const { record } = ctx;
  const fileUrl = entry.url;
  const details = { source: where.sourceUrl, member: where.member, file: fileUrl };
  const element = elementFor(ctx, source, fileUrl);
  const status = record.status(element);
  const markRemoved = async () => {
    setStatus(ctx, element, STATUS.removedAtSource, { ...details, reason: "[404]" });
    await save(ctx);
  };

  // b. The key, from the listing when it gives one: no read, so no trace at
  // the member's. Else a HEAD for the ETag (still no read). Never a GET only
  // to learn a key: every pass would then leave a receipt per file.
  let key = {};
  if (entry.modified && entry.size !== null && entry.size !== undefined) key = { modified: entry.modified, size: String(entry.size) };
  else if (entry.etag) key = { etag: entry.etag };
  else {
    const res = await ctx.fetch(fileUrl, { method: "HEAD" });
    if (res.status === 404) return markRemoved();
    if (!res.ok) return anomaly(ctx, "file-unreadable", `HEAD ${fileUrl}: [${res.status}]`, details);
    if (res.headers.get("etag")) key = { etag: res.headers.get("etag") };
  }

  // c. Compare.
  if (sameKey(key, parseKey(record.value(element, "lastKey"))) && status !== STATUS.binaryPending) {
    if (status === STATUS.removedAtSource) setStatus(ctx, element, STATUS.pulled, { ...details, reason: "back in the listing, unchanged" });
    ctx.report.unchanged += 1;
    if (record.dirty) await save(ctx);
    return;
  }
  if (!Object.keys(key).length) anomaly(ctx, "key-absent", `${fileUrl}: neither the listing nor a HEAD gives a key; the bytes decide.`, details);

  // d. The bytes.
  let read;
  try {
    read = await readBytes(fileUrl, ctx.fetch, { maxBytes: ctx.maxBytes });
  } catch (err) {
    if (err.tooLarge) {
      if (err.bodyRead) await receipt(ctx, fileUrl, where.member);
      return anomaly(ctx, "too-large", err.message, { ...details, size: err.size });
    }
    if (statusOf(err) === 404) return markRemoved();
    return anomaly(ctx, "file-unreadable", err.message, details);
  }
  await receipt(ctx, fileUrl, where.member);
  const fullKey = formatKey({ ...key, etag: read.etag || key.etag });

  // Only when the bytes changed (ADR 006 §3).
  if (record.value(element, "sha256") === read.sha256) {
    record.set(element, "lastKey", literal(fullKey));
    if (status !== STATUS.pulled) setStatus(ctx, element, STATUS.pulled, { ...details, reason: "same bytes as the last snapshot" });
    ctx.report.unchanged += 1;
    await save(ctx);
    return;
  }

  const name = lastSegment(fileUrl);
  if (safeDecode(name) === "provenance.ttl") {
    return anomaly(ctx, "name-reserved", `${fileUrl} is named provenance.ttl, the name of the snapshot's own record: not snapshotted.`, details);
  }
  const folder = snapshotBase(ctx, element, fileUrl, where) + ctx.stamp + "/";

  record.set(element, "pendingSnapshot", namedNode(folder));
  await save(ctx);

  // 1. the file, exact bytes, original name; 2. provenance.ttl, last.
  try {
    await writeNew(folder + name, read.buffer, read.contentType, ctx.fetch);
  } catch (err) {
    if (statusOf(err)) {
      // Nothing was written by us: a 412 means something already sits there.
      record.set(element, "pendingSnapshot", null);
      await save(ctx);
    }
    return anomaly(ctx, err.exists ? "snapshot-exists" : "snapshot-failed", err.message, { ...details, snapshotFolder: folder });
  }
  const body = provenanceTurtle({
    fileUrl,
    member: where.member,
    agent: ctx.c.agent,
    at: ctx.clock().toISOString(),
    name,
    key: fullKey,
    sha: read.sha256,
    contentType: read.contentType,
    announcements: record.values(source, "announcement").map((o) => o.value),
    declaredBy: record.value(source, "declaredBy"),
  });
  try {
    await writeNew(folder + "provenance.ttl", body, "text/turtle", ctx.fetch);
  } catch (err) {
    if (statusOf(err)) {
      record.set(element, "pendingSnapshot", null);
      await save(ctx);
      return anomaly(ctx, "interrupted-snapshot", `${folder}: the file was written, its provenance.ttl was not (${err.message}). Left as it is, never completed or deleted.`, { ...details, snapshotFolder: folder });
    }
    return anomaly(ctx, "snapshot-uncertain", `${folder}: provenance.ttl's write did not answer (${err.message}); checked next pass.`, { ...details, snapshotFolder: folder });
  }

  record.set(element, "lastSnapshot", namedNode(folder));
  record.set(element, "lastKey", literal(fullKey));
  record.set(element, "sha256", literal(read.sha256));
  record.set(element, "pendingSnapshot", null);
  if (status && status !== STATUS.pulled) setStatus(ctx, element, STATUS.pulled, { ...details, reason: "snapshotted" });
  else record.set(element, "status", literal(STATUS.pulled));
  record.setPlain(element, DCT + "modified", literal(ctx.clock().toISOString(), namedNode(XSD + "dateTime")));
  await save(ctx);
  ctx.report.newSnapshots.push({
    member: where.nick,
    memberWebId: where.member,
    sourceFile: fileUrl,
    snapshotFolder: folder,
    file: folder + name,
    contentType: read.contentType,
    size: read.size,
    sha256: read.sha256,
  });
}

module.exports = {
  collectivePull,
  STATUS,
  TERMS,
  slugify,
  fileSlug,
  folderStamp,
  formatKey,
  parseKey,
  sameKey,
  provenanceTurtle,
};
