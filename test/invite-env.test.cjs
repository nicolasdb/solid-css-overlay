// When the invite route is offered (start/invite-env.js): node --test test/invite-env.test.cjs
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { inviteBackoffice } = require("../start/invite-env.js");

const config = path.join(__dirname, "../config/instance.json");
const env = { SMTP_HOST: "smtp.example.org", INVITE_CORS_ORIGINS: "https://b.example.org", BACKOFFICE_URL: "https://b.example.org/app", CSS_CONFIG: config };

test("offered with everything set, by both configs of the image", () => {
  for (const name of ["instance", "suffix"]) {
    assert.equal(inviteBackoffice({ ...env, CSS_CONFIG: path.join(__dirname, `../config/${name}.json`) }), "https://b.example.org/app/");
  }
});

test("off when any setting is missing or the backoffice is not https", () => {
  for (const name of Object.keys(env)) assert.equal(inviteBackoffice({ ...env, [name]: "" }), null, name);
  assert.equal(inviteBackoffice({ ...env, BACKOFFICE_URL: "http://b.example.org/" }), null);
});

test("off with an instance's own config from before the route", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "invite-env-"));
  try {
    const old = path.join(dir, "instance.json");
    fs.writeFileSync(old, fs.readFileSync(config, "utf8").replace(/.*invite\.json.*\n/, ""));
    assert.equal(inviteBackoffice({ ...env, CSS_CONFIG: old }), null);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
