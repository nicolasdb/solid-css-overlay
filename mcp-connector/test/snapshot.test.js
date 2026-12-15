// The pull's primitive (src/snapshot.js): exact bytes, same type, never over
// an existing resource. Run: npm test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { snapshot, readBytes, parseMaxBytes, DEFAULT_MAX_BYTES } = require("../src/snapshot");

const BYTES = Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff, 0x00, 0xc3, 0x28, 0x0a]); // "%PDF", then not UTF-8

function pod(existing = false) {
  const puts = [];
  const fetchFn = async (url, init = {}) => {
    if ((init.method || "GET") === "GET") return new Response(BYTES, { status: 200, headers: { "content-type": "application/pdf", etag: '"7"' } });
    puts.push({ url, headers: init.headers, body: Buffer.from(init.body) });
    if (existing && init.headers["If-None-Match"] === "*") return new Response(null, { status: 412 });
    return new Response(null, { status: 201 });
  };
  return { fetchFn, puts };
}

test("snapshot copies the bytes and the type, with If-None-Match: *", async () => {
  const { fetchFn, puts } = pod();
  const r = await snapshot("https://a.example/x.pdf", "https://c.example/s/x.pdf", fetchFn);
  assert.equal(r.size, BYTES.length);
  assert.equal(r.contentType, "application/pdf");
  assert.equal(r.sourceKeys.etag, '"7"');
  assert.match(r.sha256, /^[0-9a-f]{64}$/);
  assert.ok(puts[0].body.equals(BYTES));
  assert.equal(puts[0].headers["Content-Type"], "application/pdf");
  assert.equal(puts[0].headers["If-None-Match"], "*");
});

test("a target that exists: 412, reported as exists", async () => {
  const { fetchFn } = pod(true);
  await assert.rejects(snapshot("https://a.example/x.pdf", "https://c.example/s/x.pdf", fetchFn), (err) => err.exists === true && err.statusCode === 412);
});

test("over the cap: refused before reading the body when Content-Length says so", async () => {
  const fetchFn = async () => new Response("x".repeat(20), { status: 200, headers: { "content-length": "20" } });
  await assert.rejects(readBytes("https://a.example/big", fetchFn, { maxBytes: 10 }), (err) => err.tooLarge && err.size === 20);
});

test("COLLECTIVE_PULL_MAX_BYTES: default, valid, invalid", () => {
  assert.equal(parseMaxBytes(undefined), DEFAULT_MAX_BYTES);
  assert.equal(parseMaxBytes("1000"), 1000);
  assert.throws(() => parseMaxBytes("50MB"));
});
