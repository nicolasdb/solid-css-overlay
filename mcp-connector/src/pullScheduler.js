/**
 * pullScheduler.js
 *
 * Runs the collective's pull (collectivePull.js) on its own, every
 * COLLECTIVE_PULL_INTERVAL_MS, for the collectives COLLECTIVE_PULL_COLLECTIVES
 * lists, and keeps one pass per collective at a time, whoever asked for it
 * (the schedule, or a person through the collective_pull tool).
 *
 * Opt-in on purpose: a connector serves many identities, and only an
 * operator who names a collective has decided that this connector pulls for
 * it. Nothing listed, nothing runs. The webhook trigger (collective-pipeline
 * C) comes later; this pass stays behind it as the fallback (ADR 006 §4).
 *
 * The pass runs as the loaded identity whose WebID is the collective's
 * sc:agent. None: logged once, skipped, never another identity "close
 * enough" (one WebID per agent, ADR 006 §8).
 *
 * The log says counts only: never a file's content, never a secret.
 */

const { EventEmitter } = require("events");
const collectiveGraph = require("./collectiveGraph");
const { collectivePull } = require("./collectivePull");

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;

const events = new EventEmitter();
const inFlight = new Map(); // collective key -> Promise<report>
const lastReports = new Map(); // collective key -> report

/** One lock per collective, whatever form its address takes (IRI or entry file). */
function keyOf(address) {
  try {
    const u = new URL(address);
    u.hash = "";
    return u.href;
  } catch {
    return address;
  }
}

/**
 * The settings, from env. Throws on a malformed interval rather than read
 * NaN as "never" or "always".
 */
function parseSettings(env) {
  const collectives = String(env.COLLECTIVE_PULL_COLLECTIVES || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  let intervalMs = DEFAULT_INTERVAL_MS;
  const raw = env.COLLECTIVE_PULL_INTERVAL_MS;
  if (raw !== undefined && raw !== "") {
    intervalMs = Number(raw);
    if (!Number.isInteger(intervalMs) || intervalMs < 0) {
      throw new Error(`Invalid COLLECTIVE_PULL_INTERVAL_MS "${raw}": a whole number of milliseconds, 0 to switch the schedule off.`);
    }
  }
  return { collectives, intervalMs, enabled: collectives.length > 0 && intervalMs > 0 };
}

/**
 * A pass over `address` as `identity`, or the one already running for it.
 * `joined` says the caller got another caller's pass.
 */
async function pullNow(address, identity, options = {}) {
  const key = keyOf(address);
  const running = inFlight.get(key);
  if (running) return { report: await running, joined: true };
  const pass = (async () => {
    const report = await collectivePull(address, identity, options);
    lastReports.set(key, report);
    for (const listener of events.listeners("report")) {
      try {
        await listener(report);
      } catch (err) {
        // A listener (the notifier, later) never breaks the pull.
        // eslint-disable-next-line no-console
        console.error("[collective-pull] a report listener failed:", err.message);
      }
    }
    return report;
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, pass);
  return { report: await pass, joined: false };
}

function isRunning(address) {
  return inFlight.has(keyOf(address));
}

/**
 * Called with every finished pass's report, scheduled or by hand. The hook
 * the notifier will use. Returns a function that removes the listener.
 */
function onPullReport(callback) {
  events.on("report", callback);
  return () => events.off("report", callback);
}

function lastReport(address) {
  return lastReports.get(keyOf(address)) || null;
}

/** One line per pass: counts, and why it stopped when it did. */
function summarize(report) {
  const parts = [
    `${report.announcements.processed} announcement(s)`,
    `${report.announcements.pendingHuman.length} pending a person`,
    `${report.newSnapshots.length} new snapshot(s)`,
    `${report.unchanged} unchanged`,
    `${report.statusChanges.length} status change(s)`,
    `${report.anomalies.length} anomaly(ies)`,
  ];
  return `${report.collective}: ${parts.join(", ")}` + (report.stopped ? ` (stopped at step ${report.stopped.step}: ${report.stopped.reason})` : "");
}

/**
 * Starts the schedule. `findIdentity(webId)` returns the loaded identity
 * with that WebID, or null. `passOptions(identity)` gives collectivePull's
 * options (reauth, audit, maxBytes). The collective's entry file is public
 * (ADR 006 §5), so finding its agent needs no identity yet.
 *
 * Timers are chained, never setInterval: a pass longer than the interval
 * delays the next one instead of stacking a second behind it.
 */
function startScheduler({ settings, findIdentity, passOptions = () => ({}), fetchFn = globalThis.fetch, log = console, setTimer = setTimeout, clearTimer = clearTimeout }) {
  if (!settings.enabled) return { stop() {}, tick: async () => [] };
  const warned = new Set();
  let timer = null;
  let stopped = false;

  async function passFor(address) {
    if (isRunning(address)) {
      log.log(`[collective-pull] ${address}: a pass is still running, skipped this turn`);
      return null;
    }
    let collective;
    try {
      collective = await collectiveGraph.loadCollective(address, fetchFn);
    } catch (err) {
      log.warn(`[collective-pull] ${address}: ${err.message}`);
      return null;
    }
    const identity = collective.agent ? await findIdentity(collective.agent) : null;
    if (!identity) {
      if (!warned.has(address)) {
        warned.add(address);
        log.warn(`[collective-pull] ${address}: no loaded identity is its agent (${collective.agent || "none declared"}); skipped until one is.`);
      }
      return null;
    }
    warned.delete(address);
    const { report } = await pullNow(address, identity, passOptions(identity));
    log.log(`[collective-pull] ${summarize(report)}`);
    return report;
  }

  async function tick() {
    const reports = [];
    for (const address of settings.collectives) {
      try {
        reports.push(await passFor(address));
      } catch (err) {
        log.error(`[collective-pull] ${address}: pass failed: ${err.message}`);
      }
    }
    return reports;
  }

  function schedule(delay) {
    if (stopped) return;
    timer = setTimer(async () => {
      await tick();
      schedule(settings.intervalMs);
    }, delay);
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  log.log(`[collective-pull] every ${settings.intervalMs} ms for ${settings.collectives.length} collective(s)`);
  // The first pass soon after boot, not a whole interval later.
  schedule(Math.min(settings.intervalMs, 30 * 1000));
  return {
    tick,
    stop() {
      stopped = true;
      if (timer) clearTimer(timer);
    },
  };
}

module.exports = { DEFAULT_INTERVAL_MS, parseSettings, pullNow, isRunning, onPullReport, lastReport, summarize, startScheduler, keyOf };
