// The collective's pull as code (src/collectivePull.js, procedure-pull.md
// steps 0 to 6) against a fake web of three pods on three servers: the
// collective's (mom-team), Nicolas's (folder pod, another server) and
// Jason's (subdomain pod). No network, no container. Run: npm test.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const N3 = require("n3");
const { collectivePull, slugify, fileSlug, sameKey, parseKey } = require("../src/collectivePull");
const { forgetPodRoots } = require("../src/podRoot");
const scheduler = require("../src/pullScheduler");

const SC = "https://w3id.org/solid-collective/vocab#";
const C = "https://mom-team.pod.mapsofmaking.org/";
const ENTRY = C + "collective.ttl";
const GROUP = ENTRY + "#mom-team";
const AGENT = C + "profile/intra-agent#me";
const SNAP = C + "collective/snapshots/";
const SOURCES = SNAP + "sources.ttl";
const INBOX = C + "inbox/";
const N = "https://pod.nicolasdb.eu/nicolas/";
const NICOLAS = N + "profile/card#me";
const NICOLAS_AGENT = N + "profile/claude#me";
const NSHARE = N + "shared/mom-team/";
const J = "https://jason-pettiaux.pod.mapsofmaking.org/";
const JASON = J + "profile/card#me";
const JSHARE = J + "shared/mom-team/";
const STRANGER = "https://elsewhere.example/profile/card#me";

// A PNG header plus bytes that are not valid UTF-8: any text decoding on the
// way would change them.
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0xff, 0xfe, 0x80, 0x00, 0xc3, 0x28]);

const PREFIXES = `@prefix sc: <${SC}> . @prefix hs: <https://pod.nicolasdb.eu/hyperscope/vocab#> .
@prefix foaf: <http://xmlns.com/foaf/0.1/> . @prefix ldp: <http://www.w3.org/ns/ldp#> .
@prefix org: <http://www.w3.org/ns/org#> . @prefix pim: <http://www.w3.org/ns/pim/space#> .
@prefix acl: <http://www.w3.org/ns/auth/acl#> .`;

const COLLECTIVE = `${PREFIXES}
<#mom-team> a sc:Collective, foaf:Group ; foaf:name "mom-team" ; sc:roster <collective/members.ttl> ;
  ldp:inbox <inbox/> ; sc:feature sc:Sharing ; sc:agent <profile/intra-agent#me> .`;

const roster = (members = [NICOLAS, JASON], nicks = { [NICOLAS]: "nicolas", [JASON]: "jason" }) =>
  `${PREFIXES}\n` +
  members.map((m) => `<${GROUP}> foaf:member <${m}> .`).join("\n") +
  "\n" +
  Object.entries(nicks)
    .map(([m, n]) => `<${m}> foaf:nick "${n}" .`)
    .join("\n");

const profile = (storage, { memberOf = [GROUP], delegates = [] } = {}) =>
  `${PREFIXES}\n<#me> a foaf:Person ; pim:storage <${storage}>` +
  memberOf.map((g) => ` ; org:memberOf <${g}>`).join("") +
  delegates.map((d) => ` ; acl:delegates <${d}>`).join("") +
  " .";

// The exact shape the backoffice posts (mom-team's inbox, 2026-12-08).
const announce = (actor, object, target = GROUP) => `@prefix as: <https://www.w3.org/ns/activitystreams#>.
@prefix xsd: <http://www.w3.org/2001/XMLSchema#>.
<> a as:Announce;
    as:actor <${actor}>;
    as:object <${object}>;
${target ? `    as:target <${target}>;\n` : ""}    as:published "2026-12-08T11:26:20.532Z"^^xsd:dateTime.`;

/* ── A fake web ─────────────────────────────────────────────────────── */

function lower(headers) {
  const out = {};
  if (!headers) return out;
  const entries = typeof headers.entries === "function" && !Array.isArray(headers) ? [...headers.entries()] : Object.entries(headers);
  for (const [k, v] of entries) out[k.toLowerCase()] = v;
  return out;
}

function respond(url, status, body = null, headers = {}) {
  const res = new Response(status === 204 || status === 205 || status === 304 ? null : body, { status, headers });
  Object.defineProperty(res, "url", { value: url }); // inrupt resolves a listing against it
  return res;
}

function web() {
  const files = new Map();
  const containers = new Set();
  const roots = new Set();
  const deny = [];
  const log = [];
  let tick = 0;

  const addParents = (url) => {
    let u = new URL("./", url).href;
    for (;;) {
      containers.add(u);
      const up = new URL("../", u).href;
      if (up === u) break;
      u = up;
    }
  };
  const stamp = (f) => {
    tick += 1;
    f.modified = new Date(Date.UTC(2026, 11, 1, 0, 0, tick)).toISOString();
    f.etag = `"${tick}-${f.type}"`;
  };
  const w = {
    files,
    containers,
    roots,
    deny,
    log,
    put(url, body, type = "text/turtle") {
      const f = { body: Buffer.isBuffer(body) ? body : Buffer.from(body), type };
      stamp(f);
      files.set(url, f);
      addParents(url);
    },
    touch(url) {
      stamp(files.get(url));
    },
    folder(url) {
      containers.add(url);
      addParents(url);
    },
    text(url) {
      return files.get(url).body.toString("utf-8");
    },
    calls(method, prefix = "") {
      return log.filter((r) => r.method === method && r.url.startsWith(prefix));
    },
    async fetch(url, init = {}) {
      const method = (init.method || "GET").toUpperCase();
      const headers = lower(init.headers);
      log.push({ method, url, headers });
      const rule = deny.find((d) => url.startsWith(d.prefix) && (!d.methods || d.methods.includes(method)) && (!d.when || d.when()));
      if (rule) return respond(url, rule.status);
      if (url.endsWith("/")) {
        if (!containers.has(url)) return respond(url, 404);
        const link = roots.has(url) ? '<http://www.w3.org/ns/pim/space#Storage>; rel="type"' : '<http://www.w3.org/ns/ldp#BasicContainer>; rel="type"';
        if (method === "POST") {
          const target = url + (headers.slug || "item-" + log.length);
          w.put(target, init.body, headers["content-type"]);
          return respond(url, 201, "", { location: target });
        }
        if (method === "HEAD") return respond(url, 200, null, { link });
        const children = new Map();
        for (const key of [...files.keys(), ...containers]) {
          if (!key.startsWith(url) || key === url) continue;
          const rest = key.slice(url.length);
          const i = rest.indexOf("/");
          const child = i === -1 ? key : url + rest.slice(0, i + 1);
          children.set(child, files.get(child));
        }
        const lines = ["@prefix ldp: <http://www.w3.org/ns/ldp#> . @prefix dct: <http://purl.org/dc/terms/> .",
          "@prefix posix: <http://www.w3.org/ns/posix/stat#> . @prefix xsd: <http://www.w3.org/2001/XMLSchema#> ."];
        for (const [child, f] of children) {
          lines.push(`<${url}> ldp:contains <${child}> .`);
          if (f) lines.push(`<${child}> dct:modified "${f.modified}"^^xsd:dateTime ; posix:size ${f.body.length} .`);
        }
        return respond(url, 200, lines.join("\n"), { "content-type": "text/turtle", link });
      }
      if (method === "PUT") {
        const exists = files.has(url);
        if (headers["if-none-match"] === "*" && exists) return respond(url, 412);
        if (headers["if-match"] && (!exists || files.get(url).etag !== headers["if-match"])) return respond(url, 412);
        w.put(url, Buffer.from(init.body), headers["content-type"]);
        return respond(url, exists ? 205 : 201);
      }
      const f = files.get(url);
      if (!f) return respond(url, 404);
      const meta = { "content-type": f.type, etag: f.etag, "last-modified": new Date(f.modified).toUTCString(), "content-length": String(f.body.length) };
      if (method === "HEAD") return respond(url, 200, null, meta);
      return respond(url, 200, f.body, meta);
    },
  };
  return w;
}

/** mom-team as it is on 2026-12-14, members on two other servers. */
function momTeam({ members, nicks, nicolas, jason } = {}) {
  const w = web();
  for (const r of [C, N, J]) {
    w.roots.add(r);
    w.folder(r);
  }
  w.put(ENTRY, COLLECTIVE);
  w.put(C + "collective/members.ttl", roster(members, nicks));
  w.folder(SNAP);
  w.folder(INBOX);
  w.put(C + "profile/intra-agent", profile(C));
  w.put(N + "profile/card", nicolas || profile(N, { delegates: [NICOLAS_AGENT] }));
  w.put(J + "profile/card", jason || profile(J));
  w.folder(N + "access-log/");
  w.folder(J + "access-log/");
  w.put(NSHARE + "notes.md", "# Notes\n", "text/markdown");
  w.put(JSHARE + "plan.md", "# Plan\n", "text/markdown");
  w.put(JSHARE + "photo.png", PNG, "image/png");
  return w;
}

let minute = 0;
function clock() {
  minute += 1;
  const at = new Date(Date.UTC(2026, 11, 14, 10, minute));
  return () => at;
}
const agent = (w) => ({ webId: AGENT, label: "intra-agent", session: { fetch: w.fetch } });
const pull = (w, options = {}) => collectivePull(GROUP, options.identity || agent(w), { now: clock(), ...options });
const sourcesQuads = (w) => new N3.Parser({ baseIRI: SOURCES }).parse(w.text(SOURCES));
const writes = (w) => w.log.filter((r) => r.method === "PUT" || r.method === "POST" || r.method === "DELETE" || r.method === "PATCH");

beforeEach(() => forgetPodRoots());

/* ── Step 0 ─────────────────────────────────────────────────────────── */

test("step 0 stops, writing nothing: membership only, layout before, not the agent, a property in sc: and hs:", async () => {
  const cases = {
    "membership only": [ENTRY, `${PREFIXES}\n<#mom-team> a sc:Collective ; sc:roster <collective/members.ttl> ; ldp:inbox <inbox/> .`, GROUP],
    "layout before": [C + "config.ttl", `${PREFIXES}\n<#mom-team> a sc:Collective ; sc:roster <members.ttl> ; ldp:inbox <inbox/> ; sc:feature sc:Sharing ; sc:agent <profile/intra-agent#me> .`, C + "config.ttl#mom-team"],
    "both vocabularies": [ENTRY, `${PREFIXES}\n<#mom-team> a sc:Collective ; sc:roster <collective/members.ttl> ; ldp:inbox <inbox/> ; sc:feature sc:Sharing ; sc:agent <profile/intra-agent#me> ; hs:agent <profile/other#me> .`, GROUP],
  };
  for (const [name, [url, ttl, address]] of Object.entries(cases)) {
    const w = momTeam();
    w.put(url, ttl);
    w.put(INBOX + "a1", announce(JASON, JSHARE));
    const report = await collectivePull(address, agent(w), { now: clock() });
    assert.equal(report.stopped && report.stopped.step, 0, name);
    assert.deepEqual(writes(w), [], name);
    if (name === "layout before") assert.match(report.stopped.reason, /layout before: pull stays manual until the collective moves/);
  }
  const w = momTeam();
  const report = await pull(w, { identity: { webId: JASON, label: "jason", session: { fetch: w.fetch } } });
  assert.equal(report.stopped.step, 0);
  assert.match(report.stopped.reason, /not the collective's agent/);
  assert.deepEqual(writes(w), []);
});

test("step 1: no collective/snapshots/ stops; the agent never creates the structure", async () => {
  const w = momTeam();
  w.containers.delete(SNAP);
  const report = await pull(w);
  assert.equal(report.stopped.step, 1);
  assert.match(report.stopped.reason, /does not exist/);
  assert.deepEqual(writes(w), []);
});

/* ── Step 2: announcements ───────────────────────────────────────────── */

test("a member's announcement, in the backoffice's exact shape, is followed and pulled: exact bytes, type kept, provenance last", async () => {
  const w = momTeam();
  w.put(INBOX + "jason-1", announce(JASON, JSHARE));
  const report = await pull(w);
  assert.equal(report.stopped, null);
  assert.equal(report.announcements.processed, 1);
  assert.equal(report.newSnapshots.length, 2);

  const png = report.newSnapshots.find((s) => s.sourceFile === JSHARE + "photo.png");
  assert.equal(png.member, "jason");
  assert.equal(png.memberWebId, JASON);
  assert.equal(png.contentType, "image/png");
  assert.equal(png.size, PNG.length);
  assert.match(png.snapshotFolder, new RegExp(`^${SNAP}jason/photo/2026-12-14T10\\d\\d/$`));
  assert.equal(png.file, png.snapshotFolder + "photo.png");
  assert.ok(w.files.get(png.file).body.equals(PNG), "the snapshot holds the original bytes");
  assert.equal(w.files.get(png.file).type, "image/png");

  // The file first, provenance.ttl last, both If-None-Match: *.
  const puts = w.calls("PUT", png.snapshotFolder);
  assert.deepEqual(puts.map((p) => p.url), [png.file, png.snapshotFolder + "provenance.ttl"]);
  for (const p of puts) assert.equal(p.headers["if-none-match"], "*");

  const prov = new N3.Parser({ baseIRI: png.snapshotFolder + "provenance.ttl" }).parse(w.text(png.snapshotFolder + "provenance.ttl"));
  const val = (p) => prov.filter((q) => q.predicate.value === p).map((q) => q.object.value);
  assert.deepEqual(val("http://www.w3.org/ns/prov#wasAttributedTo"), [JASON]);
  assert.deepEqual(val("http://www.w3.org/ns/prov#wasDerivedFrom"), [JSHARE + "photo.png"]);
  assert.deepEqual(val(SC + "file"), [png.file]);
  assert.deepEqual(val(SC + "sha256"), [png.sha256]);
  assert.deepEqual(val(SC + "via"), ["connector"]);
  assert.deepEqual(val("http://www.w3.org/ns/prov#wasAssociatedWith"), [AGENT]);
  assert.deepEqual(val(SC + "announcement"), [INBOX + "jason-1"]);

  // One receipt per file read, in the member's own access log.
  assert.equal(w.calls("POST", J + "access-log/").length, 2);
  assert.equal(report.receipts.written, 2);

  const q = sourcesQuads(w);
  const statusOf = (s) => q.find((t) => t.subject.value === s && t.predicate.value === SC + "status").object.value;
  const source = q.find((t) => t.predicate.value === SC + "source" && t.object.value === JSHARE).subject.value;
  assert.equal(statusOf(source), "followed");
  assert.ok(q.some((t) => t.predicate.value === SC + "processed" && t.object.value === INBOX + "jason-1"));
  // Nothing in the inbox was ever written or deleted.
  assert.deepEqual(writes(w).filter((r) => r.url.startsWith(INBOX)), []);
});

test("receipts land in the member's access-log/ even when nothing above the shared folder is readable", async () => {
  const w = momTeam();
  w.deny.push({ prefix: J + "shared/", status: 403, when: () => !w.log[w.log.length - 1].url.startsWith(JSHARE) });
  w.put(INBOX + "j", announce(JASON, JSHARE));
  const report = await pull(w);
  assert.equal(report.newSnapshots.length, 2);
  assert.deepEqual(report.receipts, { written: 2, failed: 0 });
  assert.equal(w.calls("POST", J + "access-log/").length, 2);
});

test("a receipt that cannot be written: the snapshot stands, and the report says why, file by file", async () => {
  const w = momTeam();
  w.deny.push({ prefix: J + "access-log/", status: 403, methods: ["POST"] });
  w.put(INBOX + "j", announce(JASON, JSHARE));
  const audit = [];
  const report = await pull(w, { audit: (e) => audit.push(e) });
  assert.equal(report.newSnapshots.length, 2, "a failed receipt never blocks the copy");
  assert.deepEqual(report.receipts, { written: 0, failed: 2 });
  const failed = report.anomalies.filter((a) => a.kind === "receipt-failed");
  assert.deepEqual(failed.map((a) => a.file).sort(), report.newSnapshots.map((s) => s.sourceFile).sort());
  for (const a of failed) {
    assert.equal(a.status, 403);
    assert.equal(a.member, JASON);
    assert.match(a.message, /answered 403/);
  }
  assert.deepEqual(audit.filter((e) => e.tool === "read_receipt").map((e) => e.outcome), ["error 403", "error 403"]);
});

test("Nicolas's real announcement names the former config.ttl address: followed, with a note", async () => {
  const w = momTeam();
  w.put(
    INBOX + "nicolas-1",
    `@prefix as: <https://www.w3.org/ns/activitystreams#>.
@prefix xsd: <http://www.w3.org/2001/XMLSchema#>.
<> a as:Announce;
    as:actor <https://pod.nicolasdb.eu/nicolas/profile/card#me>;
    as:object <https://pod.nicolasdb.eu/nicolas/shared/mom-team/>;
    as:target <https://mom-team.pod.mapsofmaking.org/config.ttl#mom-team>;
    as:published "2026-12-03T15:23:51.663Z"^^xsd:dateTime.`
  );
  const report = await pull(w);
  assert.equal(report.announcements.notForThisCollective.length, 0);
  assert.equal(report.newSnapshots.length, 1);
  assert.equal(report.newSnapshots[0].sourceFile, NSHARE + "notes.md");
  assert.equal(report.newSnapshots[0].member, "nicolas");
  assert.ok(report.notes.some((n) => n.kind === "former-address"));
  assert.equal(w.calls("POST", N + "access-log/").length, 1);
});

test("an as:target naming another collective is not for us; a non-member waits for a person; both are processed once", async () => {
  const w = momTeam();
  w.put(INBOX + "other", announce(JASON, JSHARE, "https://other.example/collective.ttl#x"));
  w.put(INBOX + "stranger", announce(STRANGER, "https://elsewhere.example/shared/"));
  const report = await pull(w);
  assert.equal(report.announcements.processed, 2);
  assert.deepEqual(report.announcements.notForThisCollective.map((a) => a.announcement), [INBOX + "other"]);
  assert.deepEqual(report.announcements.pendingHuman.map((a) => a.announcement), [INBOX + "stranger"]);
  assert.equal(report.newSnapshots.length, 0);
  assert.deepEqual(w.calls("GET", J + "shared/"), []);
  assert.deepEqual(w.calls("GET", "https://elsewhere.example/shared/"), []);
  const statuses = sourcesQuads(w).filter((q) => q.predicate.value === SC + "status").map((q) => q.object.value).sort();
  assert.deepEqual(statuses, ["not-for-this-collective", "pending-human"]);

  const again = await pull(w);
  assert.equal(again.announcements.processed, 0, "never processed twice");
});

test("a member's declared agent announces: the member is followed and credited, never the agent", async () => {
  const w = momTeam();
  w.put(INBOX + "by-agent", announce(NICOLAS_AGENT, NSHARE));
  const report = await pull(w);
  assert.equal(report.announcements.pendingHuman.length, 0);
  assert.equal(report.newSnapshots.length, 1);
  assert.equal(report.newSnapshots[0].memberWebId, NICOLAS);
  const prov = w.text(report.newSnapshots[0].snapshotFolder + "provenance.ttl");
  assert.ok(prov.includes(`prov:wasAttributedTo  <${NICOLAS}>`));
  assert.ok(!prov.includes(NICOLAS_AGENT));
});

test("re-shares of one folder make one source, every announcement linked to it", async () => {
  const w = momTeam();
  w.put(INBOX + "j1", announce(JASON, JSHARE));
  w.put(INBOX + "j2", announce(JASON, JSHARE));
  const report = await pull(w);
  assert.equal(report.announcements.processed, 2);
  const q = sourcesQuads(w);
  const sources = q.filter((t) => t.predicate.value === SC + "source");
  assert.equal(sources.length, 1);
  const linked = q.filter((t) => t.subject.equals(sources[0].subject) && t.predicate.value === SC + "announcement").map((t) => t.object.value).sort();
  assert.deepEqual(linked, [INBOX + "j1", INBOX + "j2"]);
  assert.equal(report.newSnapshots.length, 2);
});

/* ── Step 4: keys, hashes, snapshots ─────────────────────────────────── */

test("an unchanged listing key: no GET of the member's files, no receipt", async () => {
  const w = momTeam();
  w.put(INBOX + "j", announce(JASON, JSHARE));
  await pull(w);
  w.log.length = 0;
  const report = await pull(w);
  assert.equal(report.newSnapshots.length, 0);
  assert.equal(report.unchanged, 2);
  assert.deepEqual(w.calls("GET", JSHARE).filter((r) => r.url !== JSHARE), [], "only the listing");
  assert.deepEqual(w.calls("POST", J + "access-log/"), []);
  assert.equal(report.receipts.written, 0);
});

test("a changed key with the same bytes: read once (one receipt), no new snapshot, the key updated", async () => {
  const w = momTeam();
  w.put(INBOX + "j", announce(JASON, JSHARE));
  await pull(w);
  w.touch(JSHARE + "plan.md"); // a re-save: new modified, same content
  w.log.length = 0;
  const report = await pull(w);
  assert.equal(report.newSnapshots.length, 0);
  assert.equal(report.unchanged, 2);
  assert.equal(w.calls("GET", JSHARE + "plan.md").length, 1);
  assert.equal(w.calls("POST", J + "access-log/").length, 1);
  assert.deepEqual(w.calls("PUT", SNAP + "jason/"), []);
  // Next pass compares to the new key: no read at all.
  w.log.length = 0;
  await pull(w);
  assert.deepEqual(w.calls("GET", JSHARE + "plan.md"), []);
});

test("changed bytes make a new snapshot beside the old one, which stays", async () => {
  const w = momTeam();
  w.put(INBOX + "j", announce(JASON, JSHARE));
  const first = await pull(w);
  w.put(JSHARE + "plan.md", "# Plan v2\n", "text/markdown");
  const second = await pull(w);
  assert.equal(second.newSnapshots.length, 1);
  const before = first.newSnapshots.find((s) => s.sourceFile === JSHARE + "plan.md");
  assert.notEqual(second.newSnapshots[0].snapshotFolder, before.snapshotFolder);
  assert.equal(w.text(before.file), "# Plan\n");
  assert.equal(w.text(second.newSnapshots[0].file), "# Plan v2\n");
});

test("412: a snapshot target that exists is reported and never overwritten", async () => {
  const w = momTeam();
  w.put(INBOX + "j", announce(JASON, JSHARE));
  const now = () => new Date(Date.UTC(2026, 11, 14, 9, 5));
  const target = SNAP + "jason/plan/2026-12-14T0905/plan.md";
  w.put(target, "already here", "text/markdown");
  const report = await collectivePull(GROUP, agent(w), { now });
  assert.ok(report.anomalies.some((a) => a.kind === "snapshot-exists" && a.file === JSHARE + "plan.md"));
  assert.equal(w.text(target), "already here");
  assert.ok(!report.newSnapshots.some((s) => s.sourceFile === JSHARE + "plan.md"));
  // Its key was not recorded, so the next pass tries again.
  const next = await pull(w);
  assert.ok(next.newSnapshots.some((s) => s.sourceFile === JSHARE + "plan.md"));
});

test("over the size cap: reported, no snapshot", async () => {
  const w = momTeam();
  w.put(INBOX + "j", announce(JASON, JSHARE));
  const report = await pull(w, { maxBytes: 10 });
  assert.ok(report.anomalies.some((a) => a.kind === "too-large" && a.file === JSHARE + "photo.png"));
  assert.ok(!report.newSnapshots.some((s) => s.sourceFile === JSHARE + "photo.png"));
});

/* ── Step 5: errors become statuses ─────────────────────────────────── */

test("403 on the source: access-revoked; 404: source-gone; a file gone from the listing: removed-at-source", async () => {
  const w = momTeam();
  w.put(INBOX + "j", announce(JASON, JSHARE));
  w.put(INBOX + "n", announce(NICOLAS, NSHARE));
  await pull(w);

  w.files.delete(JSHARE + "plan.md");
  let report = await pull(w);
  assert.deepEqual(report.statusChanges.map((s) => [s.file, s.to]), [[JSHARE + "plan.md", "removed-at-source"]]);

  w.deny.push({ prefix: JSHARE, status: 403 });
  for (const key of [...w.files.keys()]) if (key.startsWith(NSHARE)) w.files.delete(key);
  w.containers.delete(NSHARE);
  report = await pull(w);
  const changes = Object.fromEntries(report.statusChanges.filter((s) => !s.file).map((s) => [s.source, s.to]));
  assert.deepEqual(changes, { [JSHARE]: "access-revoked", [NSHARE]: "source-gone" });

  // No retry, no other path: the next pass does not touch them.
  w.log.length = 0;
  report = await pull(w);
  assert.deepEqual(w.calls("GET", JSHARE), []);
  assert.deepEqual(w.calls("GET", NSHARE), []);
});

test("a 401 from an expired session: re-login once, retry, no access-revoked", async () => {
  const w = momTeam();
  w.put(INBOX + "j", announce(JASON, JSHARE));
  let expired = true;
  w.deny.push({ prefix: JSHARE, status: 401, when: () => expired });
  let logins = 0;
  const report = await pull(w, { reauth: async () => { logins += 1; expired = false; } });
  assert.equal(logins, 1);
  assert.deepEqual(report.statusChanges.filter((s) => s.to === "access-revoked"), []);
  assert.equal(report.newSnapshots.length, 2);
});

/* ── Step 3: membership ─────────────────────────────────────────────── */

test("removed from the roster: member-removed; profile without org:memberOf: member-left; neither is read", async () => {
  const w = momTeam();
  w.put(INBOX + "j", announce(JASON, JSHARE));
  w.put(INBOX + "n", announce(NICOLAS, NSHARE));
  await pull(w);
  w.put(C + "collective/members.ttl", roster([NICOLAS]));
  w.put(N + "profile/card", profile(N, { memberOf: [] }));
  w.put(JSHARE + "new.md", "new", "text/markdown");
  w.log.length = 0;
  const report = await pull(w);
  const changes = Object.fromEntries(report.statusChanges.map((s) => [s.source, s.to]));
  assert.deepEqual(changes, { [JSHARE]: "member-removed", [NSHARE]: "member-left" });
  assert.deepEqual(w.calls("GET", JSHARE), []);
  assert.deepEqual(w.calls("GET", NSHARE), []);
  assert.equal(report.newSnapshots.length, 0);
  assert.ok(report.anomalies.some((a) => a.kind === "nick-without-member"));
});

test("member-left resumes when the profile declares org:memberOf again; member-removed never does on its own", async () => {
  // An email invitation puts Nicolas on the roster before he presses join
  // (overlay#83, backoffice#74), and he shares first.
  const w = momTeam();
  w.put(N + "profile/card", profile(N, { memberOf: [] }));
  w.put(INBOX + "n", announce(NICOLAS, NSHARE));
  w.put(INBOX + "j", announce(JASON, JSHARE));
  let report = await pull(w);
  assert.ok(report.statusChanges.some((s) => s.source === NSHARE && s.to === "member-left"));
  assert.equal(report.newSnapshots.filter((s) => s.memberWebId === NICOLAS).length, 0);

  // Jason is removed by the collective, then put back on the roster.
  w.put(C + "collective/members.ttl", roster([NICOLAS]));
  await pull(w);
  w.put(C + "collective/members.ttl", roster([NICOLAS, JASON]));

  // He joins: both sides say yes, with no new announcement. Pulled in the same pass.
  w.put(N + "profile/card", profile(N));
  report = await pull(w);
  const changes = Object.fromEntries(report.statusChanges.map((s) => [s.source, s.to]));
  assert.deepEqual(changes, { [NSHARE]: "followed" });
  assert.ok(report.newSnapshots.some((s) => s.memberWebId === NICOLAS));
  assert.equal(report.newSnapshots.filter((s) => s.memberWebId === JASON).length, 0);
});

test("org:memberOf kept in the extended profile still counts", async () => {
  const w = momTeam({ nicolas: `${PREFIXES}\n<#me> pim:storage <${N}> ; <http://www.w3.org/2000/01/rdf-schema#seeAlso> <${N}profile/about.ttl> .` });
  w.put(N + "profile/about.ttl", `${PREFIXES}\n<${NICOLAS}> org:memberOf <${GROUP}> .`);
  w.put(INBOX + "n", announce(NICOLAS, NSHARE));
  const report = await pull(w);
  assert.deepEqual(report.statusChanges.filter((s) => s.to === "member-left"), []);
  assert.equal(report.newSnapshots.length, 1);
});

/* ── Interrupted snapshots ──────────────────────────────────────────── */

test("an interrupted snapshot is reported, and a crashed one on the next pass; neither is completed or deleted", async () => {
  const w = momTeam();
  w.put(INBOX + "j", announce(JASON, JSHARE));
  w.deny.push({ prefix: SNAP + "jason/photo/", status: 500, methods: ["PUT"], when: () => true });
  // Only provenance.ttl fails: let the file through.
  w.deny[0].when = () => w.log[w.log.length - 1].url.endsWith("provenance.ttl");
  const report = await pull(w);
  const interrupted = report.anomalies.find((a) => a.kind === "interrupted-snapshot");
  assert.ok(interrupted);
  assert.ok(w.files.has(interrupted.snapshotFolder + "photo.png"));
  assert.ok(!w.files.has(interrupted.snapshotFolder + "provenance.ttl"));
  w.deny.length = 0;

  // A crash between the file and provenance.ttl leaves only the marker.
  const folder = SNAP + "jason/plan/2026-12-14T0001/";
  w.put(folder + "plan.md", "# Plan\n", "text/markdown");
  const q = sourcesQuads(w);
  const element = q.find((t) => t.predicate.value === SC + "file" && t.object.value === JSHARE + "plan.md").subject;
  const store = new N3.Store(q);
  store.addQuad(element, N3.DataFactory.namedNode(SC + "pendingSnapshot"), N3.DataFactory.namedNode(folder));
  w.put(SOURCES, new N3.Writer().quadsToString(store.getQuads()));
  const next = await pull(w);
  assert.ok(next.anomalies.some((a) => a.kind === "interrupted-snapshot" && a.snapshotFolder === folder));
  assert.ok(w.files.has(folder + "plan.md"));
  assert.ok(!w.files.has(folder + "provenance.ttl"));
  assert.ok(!sourcesQuads(w).some((t) => t.predicate.value === SC + "pendingSnapshot"), "reported once");
});

/* ── The report, the record, the helpers ─────────────────────────────── */

test("the report's shape is stable (the notifier's input)", async () => {
  const w = momTeam();
  const report = await pull(w);
  assert.deepEqual(Object.keys(report).sort(), [
    "agent", "announcements", "anomalies", "collective", "finishedAt", "newSnapshots", "notes", "receipts", "startedAt", "statusChanges", "stopped", "unchanged",
  ]);
  assert.deepEqual(Object.keys(report.announcements).sort(), ["notForThisCollective", "pendingHuman", "processed"]);
  assert.equal(report.collective, GROUP);
  assert.equal(report.agent, AGENT);
  // sources.ttl is created from the model, If-None-Match: *.
  assert.equal(w.calls("PUT", SOURCES)[0].headers["if-none-match"], "*");
});

test("a sources.ttl written by hand in hs: and French is read; one property in both is refused", async () => {
  const w = momTeam();
  w.put(SOURCES, `@prefix hs: <https://pod.nicolasdb.eu/hyperscope/vocab#> .
<#source-jason> hs:source <${JSHARE}> ; hs:membre <${JASON}> ; hs:statut "suivie" ; hs:declareePar "session" .`);
  const report = await pull(w);
  assert.equal(report.stopped, null);
  assert.equal(report.newSnapshots.length, 2);
  const prov = w.text(report.newSnapshots[0].snapshotFolder + "provenance.ttl");
  assert.match(prov, /sc:declaredBy +"session"/);

  w.put(SOURCES, `@prefix hs: <https://pod.nicolasdb.eu/hyperscope/vocab#> . @prefix sc: <${SC}> .
<#s> hs:source <${JSHARE}> ; hs:statut "suivie" ; sc:status "followed" .`);
  const refused = await pull(w);
  assert.equal(refused.stopped.step, 1);
  assert.match(refused.stopped.reason, /both in sc: and as hs:statut/);
});

test("slugs and keys follow the procedure", () => {
  assert.equal(fileSlug("24.12.27%20Synth%C3%A8se%20r%C3%A9union_jason_Nico.md"), "24-12-27-synthese-reunion-jason-nico");
  assert.equal(fileSlug(".env"), "env");
  assert.equal(slugify("../Évé x"), "eve-x");
  assert.equal(sameKey(parseKey("modified=a;size=1;etag=\"x\""), { modified: "a", size: "1" }), true);
  assert.equal(sameKey({ etag: '"y"' }, parseKey("modified=a;size=1;etag=\"x\"")), false);
  assert.equal(sameKey({ etag: '"y"' }, parseKey("modified=a;size=1")), false, "different kinds never compare equal");
});

/* ── The scheduler ──────────────────────────────────────────────────── */

test("one pass per collective at a time: a second caller joins it, the schedule skips, listeners get each report", async () => {
  const w = momTeam();
  let release;
  const gate = new Promise((r) => (release = r));
  const slow = { ...agent(w), session: { fetch: async (u, i) => { await gate; return w.fetch(u, i); } } };
  const seen = [];
  const off = scheduler.onPullReport((r) => seen.push(r));

  const first = scheduler.pullNow(ENTRY, slow, { now: clock() });
  const second = scheduler.pullNow(GROUP, slow, { now: clock() }); // same collective, other form of its address
  assert.equal(scheduler.isRunning(GROUP), true);

  const logs = [];
  const log = { log: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) };
  const sched = scheduler.startScheduler({
    settings: { enabled: true, collectives: [GROUP], intervalMs: 1000 },
    findIdentity: async () => slow,
    fetchFn: w.fetch,
    log,
    setTimer: () => null,
  });
  await sched.tick();
  assert.ok(logs.some((m) => /still running, skipped/.test(m)));

  release();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.joined, false);
  assert.equal(b.joined, true);
  assert.equal(a.report, b.report);
  assert.equal(seen.length, 1);
  assert.equal(scheduler.lastReport(ENTRY), a.report);
  off();
  sched.stop();
});

test("the schedule runs as the identity that is the collective's agent, or not at all", async () => {
  const w = momTeam();
  const logs = [];
  const log = { log: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) };
  const none = scheduler.startScheduler({ settings: { enabled: true, collectives: [GROUP], intervalMs: 1000 }, findIdentity: async () => null, fetchFn: w.fetch, log, setTimer: () => null });
  await none.tick();
  await none.tick();
  assert.equal(logs.filter((m) => /no loaded identity is its agent/.test(m)).length, 1, "logged once");
  assert.deepEqual(writes(w), []);

  const asked = [];
  const run = scheduler.startScheduler({
    settings: { enabled: true, collectives: [GROUP], intervalMs: 1000 },
    findIdentity: async (webId) => (asked.push(webId), agent(w)),
    passOptions: () => ({ now: clock() }),
    fetchFn: w.fetch,
    log,
    setTimer: () => null,
  });
  const [report] = await run.tick();
  assert.deepEqual(asked, [AGENT]);
  assert.equal(report.stopped, null);
  assert.ok(logs.some((m) => m.startsWith(`[collective-pull] ${GROUP}: 0 announcement(s)`)));
});

test("settings: opt-in by listing collectives; 0 switches the schedule off; a bad interval refuses to boot", () => {
  assert.equal(scheduler.parseSettings({}).enabled, false);
  const s = scheduler.parseSettings({ COLLECTIVE_PULL_COLLECTIVES: ` ${ENTRY} , ` });
  assert.deepEqual(s.collectives, [ENTRY]);
  assert.equal(s.intervalMs, 300000);
  assert.equal(s.enabled, true);
  assert.equal(scheduler.parseSettings({ COLLECTIVE_PULL_COLLECTIVES: ENTRY, COLLECTIVE_PULL_INTERVAL_MS: "0" }).enabled, false);
  assert.throws(() => scheduler.parseSettings({ COLLECTIVE_PULL_INTERVAL_MS: "5m" }));
});
