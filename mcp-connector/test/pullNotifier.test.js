// The pull's notifier (src/pullNotifier.js): the message, the signature
// Hermes checks, retries, and which routes a report goes to. A stub fetch
// recomputes the HMAC the way Hermes does (generic V2). Run: npm test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const { parseNotifyConfig, composeMessage, deliver, startNotifier, MAX_LINES } = require("../src/pullNotifier");

const ENTRY = "https://mom-team.pod.mapsofmaking.org/collective.ttl";
const GROUP = ENTRY + "#mom-team";
const ROUTE = "https://claw.example/hooks/p/bernard/webhooks/mom-team-matrix";
const SECRET = "s3cret-not-for-logs";
const N = "https://pod.nicolasdb.eu/nicolas/shared/mom-team/";
const J = "https://jason-pettiaux.pod.mapsofmaking.org/shared/mom-team/";

const quiet = () => {
  const lines = [];
  return { lines, log: (...a) => lines.push(a.join(" ")), warn: (...a) => lines.push(a.join(" ")), error: (...a) => lines.push(a.join(" ")) };
};

const report = (snapshots = [], pendingHuman = []) => ({
  collective: GROUP,
  newSnapshots: snapshots.map(([member, file, change]) => ({ member, sourceFile: file, change })),
  announcements: { processed: pendingHuman.length, pendingHuman, notForThisCollective: [] },
  anomalies: [{ kind: "too-large", message: "x" }],
});

/** A Hermes stand-in: checks the V2 signature over the exact bytes, answers from `answers`. */
function hermes(answers = [200]) {
  const calls = [];
  const fetchFn = async (url, init) => {
    const ts = init.headers["X-Webhook-Timestamp"];
    const expected = crypto.createHmac("sha256", SECRET).update(`${ts}.${init.body}`).digest("hex");
    const status = answers.length > 1 ? answers.shift() : answers[0];
    calls.push({ url, ts, body: JSON.parse(init.body), signed: init.headers["X-Webhook-Signature-V2"] === expected, status });
    if (status === "network") throw new Error("ECONNRESET");
    return new Response("{}", { status });
  };
  return { calls, fetchFn };
}

const fast = { sleep: async () => {}, now: () => 1797600000000 };

test("config: one route per entry, a malformed entry skipped without echoing its secret", () => {
  const out = quiet();
  const routes = parseNotifyConfig(
    { COLLECTIVE_PULL_NOTIFY: `${ENTRY} ${ROUTE} ${SECRET}; ${GROUP} https://other.example/hook other-secret\nnot-a-url ${ROUTE} leaked-secret` },
    out
  );
  assert.deepEqual(routes.map((r) => [r.collective, r.url]), [[ENTRY, ROUTE], [ENTRY, "https://other.example/hook"]]);
  assert.equal(out.lines.length, 1);
  assert.doesNotMatch(out.lines[0], /leaked-secret/);
  assert.deepEqual(parseNotifyConfig({}, out), []);
});

test("the message names each member and file, new or changed, and nothing of the content", () => {
  const text = composeMessage(report([["nicolas", N + "script%20video.md", "new"], ["jason-pettiaux", J + "plan.md", "changed"]]));
  assert.equal(text, "mom-team · 2 dépôts\n• nicolas : « script video.md », nouveau\n• jason-pettiaux : « plan.md », modifié");
});

test("nothing new, nothing sent; anomalies alone never make a message", () => {
  assert.equal(composeMessage(report()), null);
});

test("an announcement waiting for a person is said once; a long pass is capped", () => {
  const many = Array.from({ length: MAX_LINES + 3 }, (_, i) => ["nicolas", N + `f${i}.md`, "new"]);
  const text = composeMessage(report(many, [{ actor: "https://elsewhere.example/profile/card#me" }]));
  const lines = text.split("\n");
  assert.equal(lines[0], `mom-team · ${MAX_LINES + 3} dépôts`);
  assert.equal(lines.length, 1 + MAX_LINES + 1);
  assert.equal(lines[lines.length - 1], "… et 4 de plus");
  assert.equal(composeMessage(report([], [{ actor: "https://x.example/me" }])), "mom-team · à voir\n• une annonce de https://x.example/me attend une personne");
});

test("deliver: signed over the exact bytes sent, in epoch seconds", async () => {
  const h = hermes([200]);
  const r = await deliver({ url: ROUTE, secret: SECRET }, { text: "hi" }, { ...fast, fetchFn: h.fetchFn });
  assert.deepEqual(r, { ok: true, status: 200, attempts: 1 });
  assert.equal(h.calls[0].signed, true);
  assert.equal(h.calls[0].ts, "1797600000");
});

test("deliver: a 502 (Matrix not connected yet) or a network error is retried; a 404 is not", async () => {
  const retried = hermes([502, "network", 200]);
  assert.deepEqual(await deliver({ url: ROUTE, secret: SECRET }, { text: "hi" }, { ...fast, fetchFn: retried.fetchFn }), { ok: true, status: 200, attempts: 3 });
  assert.ok(retried.calls.every((c) => c.signed));

  const refused = hermes([404]);
  assert.deepEqual(await deliver({ url: ROUTE, secret: SECRET }, { text: "hi" }, { ...fast, fetchFn: refused.fetchFn }), { ok: false, status: 404, attempts: 1 });

  const down = hermes([503]);
  const r = await deliver({ url: ROUTE, secret: SECRET }, { text: "hi" }, { ...fast, fetchFn: down.fetchFn });
  assert.equal(r.ok, false);
  assert.equal(down.calls.length, 3, "bounded");
});

test("each finished pass goes to its own collective's routes only, once, and is journaled", async () => {
  const h = hermes([200]);
  let listener;
  const audit = [];
  const out = quiet();
  const n = startNotifier({
    routes: [
      { collective: ENTRY, url: ROUTE, secret: SECRET },
      { collective: "https://other.pod.example/collective.ttl", url: "https://other.example/hook", secret: SECRET },
    ],
    onPullReport: (cb) => ((listener = cb), () => {}),
    audit: (e) => audit.push(e),
    log: out,
    deliverOptions: { ...fast, fetchFn: h.fetchFn },
  });
  listener(report([["nicolas", N + "a.md", "new"]]));
  listener(report()); // nothing new: nothing sent
  await n.idle();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, ROUTE);
  assert.deepEqual(h.calls[0].body, { event_type: "collective-pull", collective: GROUP, text: "mom-team · 1 dépôt\n• nicolas : « a.md », nouveau" });
  assert.deepEqual(audit, [{ label: "pull-notifier", tool: "notify", resource: ROUTE, outcome: "delivered" }]);
  assert.ok(out.lines.every((l) => !l.includes(SECRET)));
});

test("no route configured: the notifier does not listen", () => {
  let called = false;
  startNotifier({ routes: [], onPullReport: () => ((called = true), () => {}) });
  assert.equal(called, false);
});
