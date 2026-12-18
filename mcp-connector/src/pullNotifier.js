/**
 * pullNotifier.js
 *
 * Tells a collective's channel what its pull brought in (overlay#88). The
 * end of the pipeline: trigger → pull → diff → ingest → notify, through a
 * route a person declared (notification → agent → channel). No model in
 * the path: the message is written here and POSTed to a Hermes webhook
 * route in direct-delivery mode (`deliver_only`), which posts it as is.
 *
 * What goes out, and nothing else:
 * - each new snapshot: the member's nick, the file's name, new or changed.
 *   Never a line of the file. The member hears of the pull through this
 *   same message: the pull writes nothing on their pod (no read receipts
 *   since 2026-12-18), so the message has to name them and the file.
 * - each announcement waiting for a person (pendingHuman), once: an
 *   announcement is processed once.
 * Anomalies are left out on purpose: several recur on every pass (a file
 * too large stays too large) and would flood the room every 5 minutes.
 * They need a dedup before they can go out (overlay#88).
 *
 * A pass with nothing new sends nothing. One message per pass, at most
 * MAX_LINES lines, then "… et N de plus".
 *
 * Configuration (env, never collective.ttl, which is public):
 *   COLLECTIVE_PULL_NOTIFY="<collective> <route URL> <secret>[; ...]"
 * One entry per channel route; a collective may have several. <collective>
 * is its address (collective.ttl or its IRI). The secret is the route's
 * HMAC secret: it is never logged.
 *
 * Signature: Hermes's generic V2, hex HMAC-SHA256 of "<timestamp>.<body>"
 * in X-Webhook-Signature-V2, with X-Webhook-Timestamp in epoch seconds.
 * The exact bytes signed are the bytes sent. Hermes dedupes on that pair,
 * so a retry (new timestamp) is a new message: only a 429, a 5xx (502:
 * the target refused, e.g. Matrix not connected yet after a restart) or a
 * network error is retried, a bounded number of times.
 *
 * Delivery never holds the pull: the listener starts it and returns.
 */

const crypto = require("crypto");
const { keyOf } = require("./pullScheduler");

const MAX_LINES = 5;
const RETRY_DELAYS_MS = [15 * 1000, 60 * 1000];
const TIMEOUT_MS = 15 * 1000;

/** The routes, from env. A malformed entry is skipped with a warning, never fatal. */
function parseNotifyConfig(env, log = console) {
  const raw = String(env.COLLECTIVE_PULL_NOTIFY || "");
  const routes = [];
  raw
    .split(/[;\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .forEach((entry, i) => {
      const [collective, url, secret, ...rest] = entry.split(/\s+/);
      let ok = Boolean(collective && url && secret) && rest.length === 0;
      try {
        if (ok) ok = ["https:", "http:"].includes(new URL(url).protocol) && Boolean(new URL(collective));
      } catch {
        ok = false;
      }
      // Never echo the entry: it holds the secret.
      if (!ok) return log.warn(`[pull-notify] COLLECTIVE_PULL_NOTIFY entry ${i + 1} is not "<collective> <route URL> <secret>": skipped.`);
      routes.push({ collective: keyOf(collective), url, secret });
    });
  return routes;
}

/** "mom-team" from …/collective.ttl#mom-team, else the host's first label. */
function collectiveName(iri) {
  try {
    const u = new URL(iri);
    return decodeURIComponent(u.hash.slice(1)) || u.hostname.split(".")[0];
  } catch {
    return String(iri);
  }
}

function fileName(url) {
  const last = String(url).split("/").filter(Boolean).pop() || String(url);
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

/** The message for one pass, or null when there is nothing to say. */
function composeMessage(report, { maxLines = MAX_LINES } = {}) {
  const lines = [];
  for (const s of report.newSnapshots || []) {
    lines.push(`• ${s.member} : « ${fileName(s.sourceFile)} », ${s.change === "changed" ? "modifié" : "nouveau"}`);
  }
  for (const p of (report.announcements && report.announcements.pendingHuman) || []) {
    lines.push(`• une annonce de ${p.actor} attend une personne`);
  }
  if (!lines.length) return null;
  const count = (report.newSnapshots || []).length;
  const head = `${collectiveName(report.collective)} · ${count ? `${count} dépôt${count > 1 ? "s" : ""}` : "à voir"}`;
  const shown = lines.slice(0, maxLines);
  if (lines.length > maxLines) shown.push(`… et ${lines.length - maxLines} de plus`);
  return [head, ...shown].join("\n");
}

function sign(secret, timestamp, body) {
  return crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
}

/**
 * POSTs one message to one route, retrying what may pass later. Resolves
 * { ok, status, attempts }; never throws.
 */
async function deliver(route, payload, { fetchFn = globalThis.fetch, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), delays = RETRY_DELAYS_MS } = {}) {
  const body = JSON.stringify(payload);
  let status = null;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    if (attempt > 0) await sleep(delays[attempt - 1]);
    const timestamp = String(Math.floor(now() / 1000));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const res = await fetchFn(route.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Webhook-Timestamp": timestamp, "X-Webhook-Signature-V2": sign(route.secret, timestamp, body) },
        body,
        signal: controller.signal,
      });
      status = res.status;
      if (res.ok) return { ok: true, status, attempts: attempt + 1 };
      if (status !== 429 && status < 500) return { ok: false, status, attempts: attempt + 1 };
    } catch {
      status = null; // network error or timeout: retried
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, status, attempts: delays.length + 1 };
}

/**
 * Listens to every finished pass (pullScheduler.onPullReport) and sends its
 * message to the collective's routes. Returns { stop, idle } (idle: a
 * promise for the deliveries under way, for tests and shutdown).
 */
function startNotifier({ routes, onPullReport, audit = () => {}, log = console, deliverOptions = {} }) {
  if (!routes.length) return { stop() {}, idle: async () => {} };
  const underway = new Set();
  const stop = onPullReport((report) => {
    const text = composeMessage(report);
    if (!text) return;
    for (const route of routes.filter((r) => r.collective === keyOf(report.collective))) {
      const job = deliver(route, { event_type: "collective-pull", collective: report.collective, text }, deliverOptions).then((r) => {
        const outcome = r.ok ? "delivered" : `error ${r.status === null ? "network" : r.status}`;
        audit({ label: "pull-notifier", tool: "notify", resource: route.url, outcome });
        if (!r.ok) log.warn(`[pull-notify] ${route.url}: not delivered after ${r.attempts} attempt(s) (${outcome})`);
      });
      underway.add(job);
      job.finally(() => underway.delete(job));
    }
  });
  log.log(`[pull-notify] ${routes.length} route(s)`);
  return { stop, idle: () => Promise.all([...underway]) };
}

module.exports = { MAX_LINES, parseNotifyConfig, composeMessage, deliver, sign, startNotifier };
