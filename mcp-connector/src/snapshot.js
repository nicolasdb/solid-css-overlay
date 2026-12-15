/**
 * snapshot.js
 *
 * The pull's primitive (solid-kit ADR 006 §8, collective-pipeline.md A): copy
 * one resource's exact bytes from a member's pod to the collective's, with
 * the agent's own session, and nothing in between. No model ever holds them.
 *
 * Why it is not solid_read_resource + solid_write_resource: those read with
 * `res.text()`, so a .docx, a .pdf or a picture came back corrupted, and a
 * tool call's body is capped near 100 kB. The pull marked binaries
 * `binaire-en-attente` for that reason (the 6 MB PNG of 2026-10-01). Here
 * the bytes are an ArrayBuffer from GET to PUT, never decoded.
 *
 * Two rules hold by construction, not by care:
 * - procedure-pull rule 5 (exact bytes, original Content-Type): the PUT sends
 *   the Buffer the GET returned, with the Content-Type the source served.
 * - rule 2 (a snapshot is never overwritten): every PUT carries
 *   `If-None-Match: *`, so a resource already at the target makes the server
 *   answer 412 and nothing is written. The caller reports it; it never retries
 *   under another name.
 *
 * The two halves are separate because the pull decides between them: it
 * hashes what it read and writes nothing when the hash equals the last
 * snapshot's (ADR 006 §3, "only when the bytes changed": CSS's ETag holds no
 * content hash, so a re-save of the same text would otherwise be a version).
 */

const crypto = require("crypto");

/** The pull's size cap, in bytes. Over it: reported, not snapshotted. */
const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;

function parseMaxBytes(raw) {
  if (raw === undefined || raw === "") return DEFAULT_MAX_BYTES;
  const value = Number(raw);
  // Validated, not Number(...) alone: NaN would make every `size > cap` false
  // and silently lift the cap.
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`Invalid COLLECTIVE_PULL_MAX_BYTES "${raw}": must be a positive integer.`);
  }
  return value;
}

/** An HTTP failure, with the status kept so callers can map it to a source status. */
function httpError(method, url, res) {
  const err = new Error(`${method} ${url} failed: [${res.status}] ${res.statusText || ""}`.trim());
  err.statusCode = res.status;
  return err;
}

function sha256(buffer) {
  return crypto.createHash("sha256").update(buffer).digest("hex");
}

/**
 * GET `url` as raw bytes. Throws an httpError on a non-2xx answer, and an
 * error with `tooLarge` set when the body exceeds `maxBytes` (checked on
 * Content-Length first, so an announced 2 GB file is not downloaded to be
 * refused).
 *
 * @returns {Promise<{buffer: Buffer, size: number, sha256: string, contentType: string|null, etag: string|null, lastModified: string|null}>}
 */
async function readBytes(url, fetchFn, { maxBytes = DEFAULT_MAX_BYTES } = {}) {
  const res = await fetchFn(url, { method: "GET" });
  if (!res.ok) throw httpError("GET", url, res);
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    if (res.body && typeof res.body.cancel === "function") await res.body.cancel().catch(() => {});
    const err = new Error(`${url} is ${declared} bytes, over the pull's cap of ${maxBytes} (COLLECTIVE_PULL_MAX_BYTES).`);
    err.tooLarge = true;
    err.size = declared;
    err.bodyRead = false; // refused on Content-Length: no byte was read
    throw err;
  }
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > maxBytes) {
    const err = new Error(`${url} is ${buffer.length} bytes, over the pull's cap of ${maxBytes} (COLLECTIVE_PULL_MAX_BYTES).`);
    err.tooLarge = true;
    err.size = buffer.length;
    err.bodyRead = true;
    throw err;
  }
  return {
    buffer,
    size: buffer.length,
    sha256: sha256(buffer),
    contentType: res.headers.get("content-type"),
    etag: res.headers.get("etag"),
    lastModified: res.headers.get("last-modified"),
  };
}

/**
 * PUT `body` at `url` only if nothing is there yet (`If-None-Match: *`).
 * A 412 throws an error with `exists` set: the target was not touched.
 */
async function writeNew(url, body, contentType, fetchFn) {
  const headers = { "If-None-Match": "*" };
  // No Content-Type at the source is kept as none, never guessed: a guessed
  // type is how a .md once became a fake Turtle (procedure-pull §4d).
  if (contentType) headers["Content-Type"] = contentType;
  const res = await fetchFn(url, { method: "PUT", headers, body });
  if (res.status === 412) {
    const err = new Error(`${url} already exists; nothing was overwritten (If-None-Match: *).`);
    err.statusCode = 412;
    err.exists = true;
    throw err;
  }
  if (!res.ok) throw httpError("PUT", url, res);
  return { status: res.status };
}

/**
 * The whole primitive: GET `source`, PUT the same bytes with the same
 * Content-Type at `target`, never over an existing resource.
 *
 * @returns {Promise<{source: string, target: string, size: number, sha256: string, contentType: string|null, sourceKeys: {etag: string|null, lastModified: string|null}}>}
 */
async function snapshot(source, target, fetchFn, options = {}) {
  const read = await readBytes(source, fetchFn, options);
  await writeNew(target, read.buffer, read.contentType, fetchFn);
  return {
    source,
    target,
    size: read.size,
    sha256: read.sha256,
    contentType: read.contentType,
    sourceKeys: { etag: read.etag, lastModified: read.lastModified },
  };
}

module.exports = { DEFAULT_MAX_BYTES, parseMaxBytes, readBytes, writeNew, snapshot, sha256 };
