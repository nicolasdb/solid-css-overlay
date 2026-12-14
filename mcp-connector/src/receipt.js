/**
 * receipt.js
 *
 * Story 8.6 AC11 / FR42: read receipts. When this connector reads a
 * resource it does not own, it appends an entry to the DATA SUBJECT's own
 * `access-log/` container — never the reader's own pod (see architecture.md
 * BP-1: a receipt held by the party being audited can be quietly deleted by
 * them; evidence must land where it cannot be retracted).
 *
 * Shape matches Epic 5's `receipt.py` (BP-1) semantics — timestamp, reader,
 * resource, outcome — not its code (that module is Python, lives in the
 * pipeline). This is a Node connector; only the field names and intent are
 * shared so receipts from both systems read as the same kind of artifact.
 *
 * ONE RESOURCE PER RECEIPT (Story 8.9, decided 2026-08-11). Until then this
 * module appended lines to a single `access-log/receipts.jsonl` via
 * `podClient.appendFile`, which is a read-then-overwrite and therefore needed
 * Read + Write on the journal. That meant the agent writing the audit trail
 * could also rewrite it — verified live on 2026-08-11, a PUT of the file's own
 * bytes returned 205. A journal its own writer can rewrite is not a journal.
 *
 * POSTing each receipt as its own resource is the write that an `acl:Append`
 * grant permits: verified live, POST -> 201 while PUT/GET/DELETE against an
 * existing entry are all denied. The agent can add entries and cannot touch
 * the ones already written. This also matches what Epic 5's `receipt.py`
 * already does (one Turtle resource per receipt), so the two systems now agree
 * on shape as well as on field names.
 *
 * Honest limits — all three must survive any rewrite of this file:
 *  1. VOLUNTARY convention, not enforcement. CSS surfaces no per-resource read
 *     log to owners, so a reader that simply declines to write receipts leaves
 *     no trace by this mechanism. Append-only makes the cooperative path
 *     trustworthy; it does not make the record complete.
 *  2. Append-only stops the READER tampering. It does not stop the pod owner
 *     editing receipts about themselves — they hold acl:Control over their own
 *     pod. That follows from BP-1 (evidence lands with the data subject) and
 *     is the price of putting it there.
 *  3. `underGrant` is reserved and currently null: this connector's grants are
 *     raw WAC ACLs with no `poc:ConsentGrant` URI to point at (that vocabulary
 *     shipped in Story 5.5, in the pipeline, not here). The field is written
 *     anyway because a receipt's link to the grant it was made under cannot be
 *     reconstructed after the fact — timestamp correlation is a guess. See the
 *     Story 8.9 change proposal for the consent-request loop that fills it.
 */

const podClient = require("./podClient");
const { storageRootOf, storageOfWebId } = require("./podRoot");

/**
 * The pod `url` belongs to, asked of the server (podRoot.js). Throws when the
 * server does not say: a receipt written to a guessed pod is worse than none,
 * and the caller logs the failure.
 */
async function podRootOf(url, fetchFn) {
  const root = await storageRootOf(url, fetchFn);
  if (!root) throw new Error(`no pod root found for ${url}`);
  return root;
}

/**
 * "Not mine" check: the resource's pod against the reader's storage. Both are
 * cached by podRoot.js, so after the first read in a container this costs no
 * round trip. Throws on a malformed resourceUrl/readerWebId, or when either
 * pod cannot be found, rather than silently defaulting to "not foreign" — a
 * misconfigured identity must not silently and permanently disable receipts
 * with no trace. The read itself is never gated on this: callers log the
 * failure and let the read proceed regardless (receipts are a side effect,
 * not a gate).
 */
async function isForeignResource(resourceUrl, readerWebId, fetchFn) {
  new URL(readerWebId); // malformed -> throws, see above
  const [resourceRoot, readerRoot] = await Promise.all([
    podRootOf(resourceUrl, fetchFn),
    storageOfWebId(readerWebId, fetchFn),
  ]);
  if (!readerRoot) throw new Error(`no storage found for ${readerWebId}`);
  return resourceRoot !== readerRoot;
}

/**
 * Slug hint for a receipt: sortable-by-name, collision-resistant, and safe as
 * a URL path segment. The server may ignore or alter it, so it is only a hint —
 * the authoritative URL is whatever the POST returns.
 */
function receiptSlug(ts) {
  const stamp = ts.replace(/[:.]/g, "-");
  const rand = Math.random().toString(36).slice(2, 8);
  return `${stamp}-${rand}.json`;
}

/**
 * Write a read receipt into the subject's own access-log/ container, as its
 * own resource. Requires the reader's session to hold acl:Append on that
 * container (this module mints no grants — that is a human, out-of-band act,
 * the same boundary as every other grant in this story).
 *
 * @returns {Promise<{url: string, status: number}>} the created receipt's URL
 */
async function writeReadReceipt({ resourceUrl, readerLabel, readerWebId, outcome, underGrant, grantId, podRoot }, session) {
  // `podRoot`: the subject's storage when the caller already knows it from
  // the owner's own pim:storage (the collective's pull does). The walk up
  // ends at the first container the reader cannot read, and a member who
  // shared one folder grants nothing above it, so the walk would find no pod.
  const accessLogUrl = `${podRoot || (await podRootOf(resourceUrl, session.fetch))}access-log/`;
  const ts = new Date().toISOString();
  const body = JSON.stringify(
    {
      ts,
      reader: readerLabel,
      readerWebId,
      resource: resourceUrl,
      outcome,
      // Story 7.9 AC13: per-grant attribution. The RAW SLUG must never appear
      // here — receipts land in the DATA SUBJECT's own pod (BP-1), and the
      // slug is a bearer credential; writing it there hands a third party a
      // working key in the exact artifact meant to be shown to third
      // parties. grantId is the non-secret stand-in, meaningless without the
      // identities.json table that maps it back. null when the identity
      // predates 7.9 or was never re-minted through it.
      grantId: grantId === undefined ? null : grantId,
      // Reserved — see honest limit 3 in this file's header. Explicitly null
      // rather than omitted, so a later reader can tell "no grant was recorded"
      // apart from "this receipt predates the field".
      underGrant: underGrant === undefined ? null : underGrant,
    },
    null,
    2
  );
  return podClient.postResource(accessLogUrl, body, "application/json", session, {
    slug: receiptSlug(ts),
  });
}

module.exports = { podRootOf, isForeignResource, writeReadReceipt, receiptSlug };
