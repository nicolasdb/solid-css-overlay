/**
 * podClient's conditional writes: an agent that reads, thinks and writes back
 * must not erase what someone else wrote in between.
 */
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { writeFile, appendFile } = require("../src/podClient");

const URL_ = "https://pod.example/shared/note.md";

/** One resource behind real precondition rules. `beforePut` runs as each PUT arrives. */
function fakePod({ text = null, etags = true, beforePut = () => {} } = {}) {
  const pod = { text, version: 1, puts: [] };
  const etag = () => `"${pod.version}-text/markdown"`;
  pod.edit = (next) => {
    pod.text = next;
    pod.version += 1;
  };
  pod.etag = etag;
  pod.session = {
    fetch: async (_url, init = {}) => {
      if ((init.method || "GET") === "GET") {
        if (pod.text === null) return new Response("", { status: 404 });
        return new Response(pod.text, { headers: { "content-type": "text/markdown", ...(etags ? { etag: etag() } : {}) } });
      }
      const headers = new Headers(init.headers);
      pod.puts.push(headers);
      beforePut(pod);
      const match = headers.get("if-match");
      if (match && (pod.text === null || match !== etag())) return new Response("", { status: 412 });
      if (headers.get("if-none-match") === "*" && pod.text !== null) return new Response("", { status: 412 });
      pod.edit(Buffer.from(await new Response(init.body).arrayBuffer()).toString("utf-8"));
      return new Response(null, { status: 205 });
    },
  };
  return pod;
}

const is412 = (err) => err.statusCode === 412;

test("a write naming the version it was based on is refused once the note changed", async () => {
  const pod = fakePod({ text: "one" });
  const read = pod.etag();
  pod.edit("one, and a person's line");
  await assert.rejects(writeFile(URL_, "agent's version", "text/markdown", pod.session, { ifMatch: read }), is412);
  assert.equal(pod.text, "one, and a person's line");
});

test("a write naming the current version goes through, content type kept", async () => {
  const pod = fakePod({ text: "one" });
  await writeFile(URL_, "deux é", "text/markdown", pod.session, { ifMatch: pod.etag() });
  assert.equal(pod.text, "deux é");
  assert.equal(pod.puts[0].get("content-type"), "text/markdown");
});

test("an etag a model passed without its quotes still matches", async () => {
  const pod = fakePod({ text: "one" });
  await writeFile(URL_, "two", "text/markdown", pod.session, { ifMatch: pod.etag().slice(1, -1) });
  assert.equal(pod.text, "two");
});

test("a create is refused when someone created the note first", async () => {
  const pod = fakePod({ text: "theirs" });
  await assert.rejects(writeFile(URL_, "mine", "text/markdown", pod.session, { ifAbsent: true }), is412);
  assert.equal(pod.text, "theirs");
});

test("a write with no condition sends none (uploads, scripts)", async () => {
  const pod = fakePod({ text: "one" });
  await writeFile(URL_, "two", "text/markdown", pod.session);
  assert.equal(pod.text, "two");
  assert.equal(pod.puts[0].get("if-match"), null);
  assert.equal(pod.puts[0].get("if-none-match"), null);
});

test("an append that collides reads again and keeps both", async () => {
  let once = true;
  const pod = fakePod({
    text: "a\n",
    beforePut: (p) => {
      if (once) p.edit(p.text + "person\n");
      once = false;
    },
  });
  const result = await appendFile(URL_, "agent\n", "text/markdown", pod.session);
  assert.equal(pod.text, "a\nperson\nagent\n");
  assert.deepEqual(result, { existed: true, bytesBefore: 9, bytesAfter: 15 });
});

test("an append to a note created meanwhile adds to it", async () => {
  let once = true;
  const pod = fakePod({
    beforePut: (p) => {
      if (once) p.edit("person\n");
      once = false;
    },
  });
  await appendFile(URL_, "agent\n", "text/markdown", pod.session);
  assert.equal(pod.text, "person\nagent\n");
});

test("an append that always collides stops and loses nothing", async () => {
  const pod = fakePod({ text: "", beforePut: (p) => p.edit(p.text + "x") });
  await assert.rejects(appendFile(URL_, "agent", "text/markdown", pod.session), is412);
  assert.equal(pod.puts.length, 5);
  assert.equal(pod.text, "xxxxx");
});

test("a server that sends no etag is appended to as before", async () => {
  const pod = fakePod({ text: "a", etags: false });
  await appendFile(URL_, "b", "text/markdown", pod.session);
  assert.equal(pod.text, "ab");
});
