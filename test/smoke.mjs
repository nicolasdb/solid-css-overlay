// Drives a CSS instance's identity pages in a real browser and checks what a
// mockup cannot: that the server's own scripts still work on our markup.
//
//   POD_LAYOUT=subdomain node test/smoke.mjs http://localhost:3123 <screenshots dir>
//
// Run it against try-local.sh (a fresh data folder: it creates an account and
// pods) — never against a live server. Exits 1 with the list of what failed;
// the screenshots are for a person to look at either way. POD_LAYOUT must be
// the one try-local.sh was started with (subdomain by default, or suffix).
//
// `playwright` comes from test/node_modules (npm ci in test/, once). A browser
// comes from PLAYWRIGHT_BROWSERS_PATH, or CHROMIUM_PATH if set.
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";
import crypto from "node:crypto";
import http from "node:http";
import { execFileSync } from "node:child_process";

const base = (process.argv[2] || "http://localhost:3123").replace(/\/$/, "");
const out = process.argv[3] || "smoke-shots";
mkdirSync(out, { recursive: true });
const layout = process.env.POD_LAYOUT || "subdomain";
// Where CSS puts the pod called `name`: what the preview must announce and the
// server must answer with.
const podUrl = (name) => {
  const u = new URL(`${base}/`);
  return layout === "subdomain" ? `${u.protocol}//${name}.${u.host}/` : `${base}/${name}/`;
};

const failures = [];
const check = (ok, what) => { if (!ok) failures.push(what); console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`); };

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
const desk = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await desk.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
const shot = (p, name) => p.screenshot({ path: `${out}/${name}.png`, fullPage: true });
const submitReady = (p) => p.waitForFunction(() => { const b = document.querySelector("button[type=submit]"); return b && !b.disabled; });
const email = `smoke-${Date.now()}@example.org`;
const password = "smoke-pass-123";

// Sign up -> account
await page.goto(`${base}/.account/login/password/register/`);
await submitReady(page);
await shot(page, "01-register");
await page.fill("#email", email);
await page.fill("#password", password);
await page.fill("#confirmPassword", password);
await page.click("button[type=submit]");
await page.waitForURL(/\/\.account\/account\//);

// A new account has no pod: the page points to the instance's backoffice when
// it names one (BACKOFFICE_URL -> provider.json apps.backoffice), and says
// nothing otherwise. The CI's subdomain run sets it, the folder run does not.
const backoffice = process.env.BACKOFFICE_URL || "";
await page.waitForLoadState("networkidle");
const startHere = await page.$eval("#startHere", (p) => ({ shown: !p.classList.contains("hidden"), href: p.querySelector("a").href }));
check(backoffice ? startHere.shown && startHere.href === backoffice : !startHere.shown,
  `account without a pod: ${backoffice ? `points to ${backoffice}` : "no backoffice line"} (shown ${startHere.shown}, ${startHere.href})`);
await shot(page, "01b-account-no-pod");

// With subdomain pods the name becomes a hostname: a name that cannot be one
// is refused by the form before any request, and by the server (PodNameGuard)
// when the form is not used, with a reserved name refused too. The API calls
// go to the bare domain, which node can reach; pod subdomains it cannot.
if (layout === "subdomain") {
  await page.waitForFunction(() => document.getElementById("createPod")?.getAttribute("href"));
  await page.click("#createPod");
  await submitReady(page);
  await page.fill("#name", "open_fab");
  await page.click("button[type=submit]");
  const refused = await page.waitForFunction(() => document.getElementById("error")?.textContent.trim(), null, { timeout: 5000 })
    .then((h) => h.jsonValue(), () => "");
  check(/cannot be a pod name/.test(refused), `create pod: the form refuses "open_fab" (got "${refused}")`);
  // Until 7.2.0-5 the preview still showed https://open_fab.<host>/ beside the refusal.
  const badPreview = await page.textContent("#podUrlPreview");
  check(!/open_fab\./.test(badPreview) && /cannot be a pod name/.test(badPreview), `create pod: the preview gives the reason, not an address, for "open_fab" (got "${badPreview}")`);
  check(await page.$eval("#response", (r) => r.classList.contains("hidden")), "create pod: no pod made for \"open_fab\"");
  await shot(page, "02b-create-pod-refused");
  const { controls } = await (await page.request.get(`${base}/.account/`, { headers: { accept: "application/json" } })).json();
  for (const [name, why] of [["open_fab", /cannot be a pod name/], ["mcp", /reserved/], ["x".repeat(64), /63 characters/]]) {
    const res = await page.request.post(controls.account.pod, { data: { name } });
    const message = (await res.json().catch(() => ({}))).message || "";
    check(res.status() === 400 && why.test(message), `create pod: the server refuses "${name.slice(0, 12)}" without the form (${res.status()} "${message.slice(0, 50)}")`);
  }
  await page.click("#account-link");
}

// Two pods, so consent has a choice to make. The address preview on the way.
for (const name of ["Atelier", "nicolas"]) {
  const lower = name.toLowerCase();
  await page.waitForFunction(() => document.getElementById("createPod")?.getAttribute("href"));
  await page.click("#createPod");
  await submitReady(page);
  await page.fill("#name", name);
  const preview = await page.textContent("#podUrlPreview");
  check(preview === podUrl(lower), `create pod: the address preview reads ${podUrl(lower)} (got "${preview}")`);
  if (name === "Atelier") await shot(page, "02-create-pod");
  await page.click("button[type=submit]");
  await page.waitForSelector("#response:not(.hidden)");
  check((await page.textContent("#response-podBaseUrl")) === podUrl(lower), `create pod: the server made ${podUrl(lower)}`);
  check((await page.textContent("#response-webId")) === `${podUrl(lower)}profile/card#me`, `create pod: the WebID is ${podUrl(lower)}profile/card#me`);
  await page.click("#response-account-link");
}
// The README a new pod starts with is ours (issue #13): stock's sent people to
// the Databrowser. Public, like stock's.
// Fetched by the browser: node cannot resolve <name>.localhost (try-local.sh).
const readme = await page.evaluate((u) => fetch(u, { headers: { accept: "text/markdown" } }).then((r) => r.text()), `${podUrl("nicolas")}README`);
check(readme.startsWith("# Welcome to your pod") && /What is here already/.test(readme) && !/Databrowser|\{\{/.test(readme),
  `pod README: ours, filled in, no Databrowser (got "${readme.slice(0, 40)}")`);
check(readme.includes(`${podUrl("nicolas")}profile/card#me`), "pod README: names the pod's WebID");

// The pod root is a storage an app can read: Turtle, marked pim:Storage. With
// static-root.json every pod root answered the welcome page instead (CSS
// matches static assets on the path, not the host). Asked from the browser,
// which resolves *.localhost; CSS exposes Link to scripts.
const root = await page.evaluate(async (url) => {
  const res = await fetch(url, { headers: { accept: "text/turtle" } });
  return { status: res.status, type: res.headers.get("content-type"), link: res.headers.get("link") || "" };
}, podUrl("atelier"));
check(root.status === 200 && /turtle/.test(root.type) && /pim\/space#Storage>; rel="type"/.test(root.link),
  `pod root: ${podUrl("atelier")} answers Turtle and pim:Storage (${root.status} ${root.type})`);
// A new pod's profile, straight from the account flow (no app has touched it):
// pim:storage and the two Type Index links come from the template itself.
// 7.3.0-1 put them under stock's `linkStorage`, which nothing sets: no pod got
// them, and only a profile read like this one shows it.
const newCard = await page.evaluate(async (url) => (await fetch(url, { headers: { accept: "text/turtle" } })).text(), `${podUrl("atelier")}profile/card`);
for (const [what, re] of [["pim:storage", /storage> <[^>]+>|pim:storage </], ["solid:publicTypeIndex", /publicTypeIndex/], ["pim:preferencesFile", /preferencesFile/]]) {
  check(re.test(newCard), `new pod profile: ${what} from the template`);
}
const index = await page.evaluate(async (url) => (await fetch(url, { headers: { accept: "text/turtle" }, credentials: "omit" })).status, `${podUrl("atelier")}settings/publicTypeIndex.ttl`);
check(index === 200, `new pod: the public Type Index reads without signing in (${index})`);
await page.waitForFunction(() => document.querySelectorAll("#podEntries li").length >= 2);
await shot(page, "03-account");

// Theme (solid-kit ADR 008): Light, Dark, Same as this device; kept across a reload
const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
check((await theme()) === "light", "theme: Light by default, stamped");
await page.click("[data-theme-button]");
await page.reload();
await page.waitForLoadState("domcontentloaded");
check((await theme()) === "dark", "theme: Dark survives a reload");
check((await page.getAttribute("[data-theme-button]", "aria-label")) === "Theme: dark. Change it", "theme: the button names Dark");
await shot(page, "04-account-dark");
// Same as this device, on a system asking for more contrast: High contrast.
await page.emulateMedia({ contrast: "more" });
await page.click("[data-theme-button]");
check((await theme()) === "contrast", "theme: same as this device gives High contrast when the system asks for it");
await shot(page, "05-account-contrast");
// The media query's change event arrives after emulateMedia returns: wait for it.
await page.emulateMedia({ contrast: "no-preference", colorScheme: "dark" });
const followed = await page.waitForFunction(() => document.documentElement.dataset.theme === "dark", null, { timeout: 3000 })
  .then(() => true, () => false);
check(followed, "theme: same as this device follows the system while the page is open");
await page.emulateMedia({ colorScheme: "light" });
await page.click("[data-theme-button]");
check((await theme()) === "light" && (await page.evaluate(() => localStorage.getItem("solid-kit:theme"))) === null,
  "theme: back to Light, the stored choice cleared");

// Consent through a real OIDC flow
const reg = await (await fetch(`${base}/.oidc/reg`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ client_name: "Smoke test app", redirect_uris: ["http://localhost:9/cb"], grant_types: ["authorization_code"], response_types: ["code"], token_endpoint_auth_method: "none" }),
})).json();
const challenge = crypto.createHash("sha256").update(crypto.randomBytes(32).toString("base64url")).digest("base64url");
const auth = `${base}/.oidc/auth?client_id=${encodeURIComponent(reg.client_id)}&redirect_uri=${encodeURIComponent("http://localhost:9/cb")}` +
  `&response_type=code&scope=openid%20webid&code_challenge=${challenge}&code_challenge_method=S256&state=s&prompt=consent`;
const toConsent = async (p, extra = "") => {
  await p.goto(auth + extra);
  await p.waitForURL(/consent/, { timeout: 15000 });
  await p.waitForFunction(() => document.querySelectorAll("#webIdList input").length > 0);
};
await toConsent(page);
await page.waitForTimeout(300);
await shot(page, "06-consent");
const rows = await page.$$eval("#webIdList label", (ls) => ls.map((l) => ({ key: l.querySelectorAll(".webid-key").length, value: l.querySelector("input").value })));
check(rows.length >= 2, `consent: lists the account's WebIDs (${rows.length})`);
check(rows.every((r) => r.key >= 2), "consent: every WebID shows its pod and document as key parts");
check((await page.evaluate(() => document.activeElement?.tagName)) === "H1", "consent: focus starts on the heading");
check(!(await page.$eval("#client", (dl) => dl.innerHTML.includes("<script"))), "consent: client info is text");
// A dynamically registered app proves nothing about where it runs (ADR 010, point 6).
check(/did not say where it runs/.test(await page.textContent("#client-origin")), "consent: a registered app is said not to have shown where it runs");
const chosen = rows[rows.length - 1].value;
await page.check(`#webIdList input[value="${chosen}"]`);
await Promise.all([page.waitForURL(/localhost:9\//, { timeout: 15000 }).catch(() => {}), page.click("#authorize")]);
const again = await desk.newPage();
await toConsent(again);
check((await again.$eval("#webIdList input:checked", (i) => i.value).catch(() => null)) === chosen, "consent: the last WebID chosen is pre-selected");
// The app's OIDC login_hint (login-hint/): preselected when the account has
// that WebID, over the last one chosen; ignored when it does not.
const hinted = rows.find((r) => r.value !== chosen).value;
const withHint = await desk.newPage();
await toConsent(withHint, `&login_hint=${encodeURIComponent(hinted)}`);
check((await withHint.$eval("#webIdList input:checked", (i) => i.value).catch(() => null)) === hinted, "consent: the app's login_hint is pre-selected when the account has it");
await withHint.close();
const foreignHint = await desk.newPage();
await toConsent(foreignHint, `&login_hint=${encodeURIComponent("https://elsewhere.invalid/profile/card#me")}`);
check((await foreignHint.$eval("#webIdList input:checked", (i) => i.value).catch(() => null)) === chosen, "consent: a login_hint not on the account changes nothing");
check(!(await foreignHint.content()).includes("elsewhere.invalid"), "consent: a login_hint is never shown");
await foreignHint.close();

// The account's agents apart (issue #25). An agent WebID in the account's own
// pod links without an ownership check (CSS: the account made that pod). The
// person's card is what says it is an agent: the connector writes
// `<card#me> acl:delegates <agent#me>`, here added to the served card by the
// browser, as this run has no Solid session to write the card with.
const card = `${podUrl("nicolas")}profile/card#me`;
const agentId = `${podUrl("nicolas")}profile/agent#me`;
const accountControls = (await (await page.request.get(`${base}/.account/`, { headers: { accept: "application/json" } })).json()).controls;
const linked = await page.request.post(accountControls.account.webId, { data: { webId: agentId } });
check(linked.ok(), `consent: an agent WebID links to the account (${linked.status()})`);
// The link page has its own heading (stock says "Create account" there).
await page.goto(accountControls.html.account.linkWebId);
await page.waitForSelector("#mainForm");
check((await page.textContent("h1")).trim() === "Link a WebID from elsewhere", "link WebID page: its own heading");
await shot(page, "01c-link-webid");
const delegating = async (route) => {
  const res = await route.fetch();
  const body = (await res.text()) + `\n<${card}> <http://www.w3.org/ns/auth/acl#delegates> <${agentId}> .\n`;
  await route.fulfill({ response: res, body });
};
const withAgent = await desk.newPage();
await withAgent.route(card.replace(/#.*/, ""), delegating);
await toConsent(withAgent);
const placed = await withAgent.evaluate((a) => ({
  inMain: [...document.querySelectorAll("#webIdList input")].some((i) => i.value === a),
  inAgents: [...document.querySelectorAll("#agentList input")].some((i) => i.value === a),
  open: document.getElementById("agents").open,
  hidden: document.getElementById("agents").hidden,
}), agentId);
check(placed.inAgents && !placed.inMain && !placed.hidden && !placed.open, `consent: an agent is listed apart, closed (${JSON.stringify(placed)})`);
check(await withAgent.$$eval("#webIdList input", (is, c) => is.some((i) => i.value === c), card), "consent: the person's own card stays in the main list");
await withAgent.click("#agents summary");
await shot(withAgent, "06c-consent-agents");
await withAgent.close();
// No profile readable: nothing is moved, the agent is listed as before.
const blind = await desk.newPage();
await blind.route(card.replace(/#.*/, ""), (route) => route.abort());
await toConsent(blind);
check(await blind.$$eval("#webIdList input", (is, a) => is.some((i) => i.value === a), agentId) && (await blind.$eval("#agents", (d) => d.hidden)),
  "consent: an unreadable card hides nothing");
await blind.close();

// An app with a Client ID Document: the server fetched it and sends the sign-in
// only to its redirect URIs, so the page names the document's host. Served
// here, on the machine running the smoke run; the server must reach it, which
// it does with TRY_NETWORK=host (try-local.sh, and CI).
const DOC_PORT = 3199;
const docId = `http://localhost:${DOC_PORT}/id.jsonld`;
const docServer = http.createServer((req, res) => {
  res.writeHead(200, { "content-type": "application/ld+json" });
  res.end(JSON.stringify({
    "@context": ["https://www.w3.org/ns/solid/oidc-context.jsonld"],
    client_id: docId, client_name: "Smoke test app (document)",
    redirect_uris: ["http://localhost:9/cb"], grant_types: ["authorization_code"],
    response_types: ["code"], scope: "openid webid", token_endpoint_auth_method: "none",
  }));
}).listen(DOC_PORT);
const docPage = await desk.newPage();
await docPage.goto(auth.replace(`client_id=${encodeURIComponent(reg.client_id)}`, `client_id=${encodeURIComponent(docId)}`));
const docReached = await docPage.waitForURL(/consent/, { timeout: 15000 }).then(() => true, () => false);
if (docReached) {
  await docPage.waitForFunction(() => document.getElementById("client-origin")?.textContent.trim());
  const said = await docPage.textContent("#client-origin");
  check(said.includes(`This app runs at localhost:${DOC_PORT}`), `consent: a Client ID Document's host is named (got "${said.slice(0, 60)}")`);
  await shot(docPage, "06b-consent-client-id-document");
} else {
  check(false, `consent: the server could not use the Client ID Document at ${docId} (is it reachable from the server? TRY_NETWORK=host)`);
}
docServer.close();

// Log in: a wrong password, then a server that never answers
const fresh = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const login = await fresh.newPage();
login.on("pageerror", (e) => pageErrors.push(e.message));
await login.goto(`${base}/.account/login/password/`);
await submitReady(login);
await login.fill("#email", email);
await login.fill("#password", "not-the-password");
await login.click("button[type=submit]");
await login.waitForFunction(() => document.getElementById("error")?.textContent.trim());
check(true, "log in: a wrong password shows the server's message");
await shot(login, "07-login-error");
const cut = await fresh.newPage();
await cut.route("**/.account/", (r) => r.abort());
await cut.goto(`${base}/.account/login/password/`);
const reached = await cut.waitForFunction(() => document.getElementById("error")?.textContent.trim(), null, { timeout: 15000 }).then(() => true, () => false);
check(reached, "log in: when the server never answers, #error says so");
await shot(cut, "08-login-unreachable");

// 360px: no sideways scroll on the two densest pages
const phone = await browser.newContext({ viewport: { width: 360, height: 780 }, storageState: await desk.storageState() });
const p360 = await phone.newPage();
await p360.goto(`${base}/.account/login/password/`);
await p360.waitForLoadState("networkidle");
check(!(await p360.evaluate(() => document.documentElement.scrollWidth > innerWidth)), "360px: log in has no sideways scroll");
await shot(p360, "09-login-360");
await toConsent(p360);
check(!(await p360.evaluate(() => document.documentElement.scrollWidth > innerWidth)), "360px: consent has no sideways scroll");
await shot(p360, "10-consent-360");

// Welcome page and forgot password
const w = await fresh.newPage();
await w.goto(`${base}/`);
await w.waitForLoadState("networkidle");
check(/skin\.css/.test(await w.content()), "welcome: the root page is ours (links skin.css)");
// Until 7.2.0-4 the generic page shipped placeholders an instance had to
// replace, and one went live showing them (pod.example.org, a dead app link).
check((await w.textContent("#server-host")) === new URL(base).host, "welcome: the header names this server's host");
check(!/example\.org/.test(await w.innerText("body")) && !(await w.$$eval("a[href*=\"example.org\"]", (a) => a.length)), "welcome: no placeholder host or link a visitor sees");
const signUp = await w.$eval("#registration-link", (a) => ({ text: a.textContent.trim(), href: a.href }));
// ?start=signup opens the backoffice on its sign-up form (#66).
const startHref = backoffice ? Object.assign(new URL(backoffice), { search: "?start=signup" }).href : null;
check(backoffice ? signUp.text === "Start here" && signUp.href === startHref : signUp.text === "Create an account",
  `welcome: the first button is ${backoffice ? "Start here, to the backoffice" : "the server's own sign-up"} (got "${signUp.text}" ${signUp.href})`);
const descriptor = await (await w.request.get(`${base}/.well-known/css/provider.json`)).json();
check((descriptor.apps?.backoffice?.url || "") === backoffice, `provider.json: apps.backoffice is ${backoffice || "absent"}`);
const integrator = process.env.INTEGRATOR_URL || "";
check((descriptor.apps?.integrator?.url || "") === integrator, `provider.json: apps.integrator is ${integrator || "absent"}`);
await shot(w, "11-welcome");
await w.goto(`${base}/.account/login/password/forgot/`);
await submitReady(w);
await shot(w, "12-forgot");

// Account admin (account-admin/ + admin/admin.js, solid-kit ADR 012). Stock
// CSS lists no other account and deletes none, so a pod name once taken
// stayed taken and every test round burned names. The gate: the admin tool,
// run inside the container as scripts/admin.sh runs it, lists an account
// with a pod and deletes it, and the same pod name can be taken again (a pod
// root left behind answers 409). From outside, the route refuses whatever
// token is sent. Account API calls go to the bare domain, which node reaches.
{
  const container = process.env.SMOKE_CONTAINER || `try-css-overlay-${new URL(base).port}`;
  const docker = process.env.DOCKER || "docker";
  const admin = (...args) => {
    try {
      return JSON.parse(execFileSync(docker, ["exec", container, "node", "/opt/overlay/admin.js", ...args, "--json"],
        { encoding: "utf-8", timeout: 60000 }));
    } catch (error) {
      // What the server said is the only clue when the tool dies without a word.
      let logs = "";
      try { logs = execFileSync(docker, ["logs", "--tail", "60", container], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }); } catch (e) { logs = `${e.stdout || ""}${e.stderr || ""}` || e.message; }
      console.log(`--- admin.js ${args.join(" ")} failed (${error.status ?? error.signal}): ${error.stderr || error.message}\n--- server log:\n${logs}`);
      throw error;
    }
  };
  const api = async (url, { token, data } = {}) => {
    const res = await fetch(url, {
      method: data === undefined ? "GET" : "POST",
      // No content-type on a GET: CSS then parses the empty body as JSON and
      // answers 400 without controls (first CI run of 7.3.0-4).
      headers: {
        accept: "application/json",
        ...(data === undefined ? {} : { "content-type": "application/json" }),
        ...(token ? { authorization: `CSS-Account-Token ${token}` } : {}),
      },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    return { status: res.status, json: await res.json().catch(() => ({})) };
  };
  const controlsFor = async (token) => {
    const { status, json } = await api(`${base}/.account/`, { token });
    if (!json.controls) {
      throw new Error(`account admin: GET /.account/ gave no controls (${status} ${JSON.stringify(json).slice(0, 200)})`);
    }
    return json.controls;
  };
  // Account, password login, and a pod: what the register page does.
  const signUp = async (who, podName) => {
    const { json: { authorization: token } } = await api((await controlsFor()).account.create, { data: {} });
    check(Boolean(token), `account admin: the JSON API makes an account for ${who} (an authorization token)`);
    const controls = await controlsFor(token);
    await api(controls.password.create, { token, data: { email: who, password } });
    return api(controls.account.pod, { token, data: { name: podName } });
  };
  const doomed = `gone-${Date.now()}`;
  const doomedEmail = `${doomed}@example.org`;

  const first = await signUp(doomedEmail, doomed);
  check(first.status < 300, `account admin: a throwaway account gets pod "${doomed}" (${first.status})`);

  const outside = await api(`${base}/.account/admin/accounts/`, { data: { token: "x".repeat(43), action: "list" } });
  check(outside.status === 403, `account admin: the route refuses a guessed token from outside (${outside.status})`);

  const listed = admin("list").find((a) => a.emails.includes(doomedEmail));
  check(listed?.pods.length === 1, `account admin: the tool lists it with its pod (${JSON.stringify(listed?.pods)})`);
  check(admin("list").some((a) => a.emails.includes(email)), "account admin: the tool lists the smoke run's own account too");

  const [gone] = admin("delete", doomedEmail, "--yes");
  check(gone?.pods?.[0] === listed?.pods?.[0], `account admin: the tool deletes it and its pod (${JSON.stringify(gone?.pods)})`);
  check(!admin("list").some((a) => a.emails.includes(doomedEmail)), "account admin: it is no longer listed");
  const login = await api((await controlsFor()).password.login, { data: { email: doomedEmail, password } });
  check(login.status >= 400, `account admin: its login no longer works (${login.status})`);

  // The name is free again: until this component, 409 "There already is a resource".
  const again = await signUp(`again-${doomedEmail}`, doomed);
  check(again.status < 300, `account admin: pod name "${doomed}" can be taken again (${again.status} ${again.json.message || ""})`);
}

// The invite journey (invite/): needs an instance started with mail, pointing at test/smtp-sink.mjs,
// and INVITE_CORS_ORIGINS holding this base's origin (the page below is the "backoffice").
//   node test/smtp-sink.mjs & SMTP_HOST=host.docker.internal SMTP_PORT=2587 SMTP_USER=u SMTP_PASS=p \
//     EMAIL_FROM=smoke@example.org INVITE_CORS_ORIGINS=http://localhost:3123 test/try-local.sh 3123
//   SMOKE_SINK=http://127.0.0.1:2599 BACKOFFICE_URL=https://backoffice.invalid/ node test/smoke.mjs ...
const sink = process.env.SMOKE_SINK;
if (sink) {
  const provider = await (await fetch(`${base}/.well-known/css/provider.json`)).json();
  check(provider.invite?.endpoint === `${base}/.account/invite/`, `invite: provider.json offers ${base}/.account/invite/ (got ${JSON.stringify(provider.invite)})`);
  await fetch(`${sink}/mails`, { method: "DELETE" });
  // A quiet page of the signed-in context (the main one may be mid-redirect): asks from this origin.
  const owner = await desk.newPage();
  await owner.goto(`${base}/.well-known/css/provider.json`);
  // The signed-in owner of the pod "nicolas", asking from the page (its origin is in INVITE_CORS_ORIGINS).
  const inviteBody = (to, where) => ({ email: to, collective: `${podUrl(where)}collective/collective.ttl` });
  const ask = (body, cookie = true) => owner.evaluate(async ([url, payload, credentials]) => {
    const res = await fetch(url, { method: "POST", credentials, headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    return { status: res.status, json: await res.json().catch(() => null) };
  }, [`${base}/.account/invite/`, body, cookie ? "include" : "omit"]);
  const invitee = `invited-${Date.now()}@example.org`;
  check((await ask(inviteBody(invitee, "nicolas"), false)).status === 401, "invite: no cookie, 401");
  check((await ask(inviteBody(invitee, "someone-elses"))).status === 403, "invite: a pod the account does not own, 403");
  check((await ask({ email: "nope", collective: inviteBody(invitee, "nicolas").collective })).status === 400, "invite: a bad email, 400");
  const made = await ask(inviteBody(invitee, "nicolas"));
  check(made.status === 201 && made.json?.pod === podUrl(invitee.split("@")[0].toLowerCase().replace(/[^a-z0-9]+/g, "-")), `invite: 201 with the new pod (${made.status} ${JSON.stringify(made.json)})`);
  const again = await ask(inviteBody(invitee, "nicolas"));
  check(again.status === 409 && again.json?.error === "exists", `invite: the same address again, 409 exists (${again.status})`);
  const mails = await (await fetch(`${sink}/mails`)).json();
  check(mails.length === 1 && mails[0].to.includes(invitee), `invite: one mail, to the invitee (${mails.length})`);
  const link = (mails[0]?.raw.match(/https?:\/\/[^\s"<>]+\/\.account\/login\/password\/reset\/\?[^\s"<>]+/) || [""])[0].replace(/&amp;/g, "&");
  check(Boolean(link) && !/password=|passphrase=/.test(link), "invite: the mail holds one link to the reset page, with no password in it");
  // Open the link as the invitee: a fresh browser context, no cookie of the owner's.
  const guest = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const gp = await guest.newPage();
  const gotoBackoffice = [];
  await guest.route(/backoffice\.invalid/, (route) => { gotoBackoffice.push(route.request().url()); return route.fulfill({ status: 200, contentType: "text/html", body: "<title>backoffice</title><p>backoffice stand-in</p>" }); });
  await gp.goto(link);
  await submitReady(gp).catch(() => {});
  await shot(gp, "20-invite-choose-passphrase");
  check((await gp.textContent("#input-partial h1")) === "Choose your passphrase" && !/\bnew\b/i.test(await gp.innerText("#input-partial")), "invite: the page asks to choose a passphrase, not a new one");
  const chosen = "invited-pass-123";
  await gp.fill("#password", chosen);
  await gp.fill("#confirmPassword", chosen);
  await gp.click("button[type=submit]");
  if (backoffice) {
    await gp.waitForURL(/backoffice\.invalid/, { timeout: 8000 }).catch(() => {});
    const landed = new URL(gp.url());
    check(landed.host === new URL(backoffice).host && landed.searchParams.get("collective") === inviteBody(invitee, "nicolas").collective && landed.searchParams.get("start") === "signin",
      `invite: after choosing a passphrase the person lands on the backoffice with ?collective= and ?start=signin (${gp.url()})`);
    await shot(gp, "21-invite-backoffice");
  } else {
    await gp.waitForSelector("#response-partial:not(.hidden)");
    await shot(gp, "21-invite-done");
  }
  const { controls: guestControls } = await (await fetch(`${base}/.account/`, { headers: { accept: "application/json" } })).json();
  const loginRes = await fetch(guestControls.password.login, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: invitee, password: chosen }) });
  check(loginRes.status < 300, `invite: the person logs in with the passphrase she chose (${loginRes.status})`);
  const reuse = (await fetch(guestControls.password.reset, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ recordId: new URL(link).searchParams.get("rid"), password: "second-use-1" }) })).status;
  check(reuse >= 400, `invite: the link works once (second use ${reuse})`);
  await guest.close();
}

check(pageErrors.length === 0, `no script errors in the pages${pageErrors.length ? `: ${pageErrors.join(" | ")}` : ""}`);
await browser.close();

console.log(failures.length ? `\n${failures.length} check(s) failed. Screenshots: ${out}/` : `\nsmoke: all checks passed. Screenshots: ${out}/`);
process.exit(failures.length ? 1 : 0);
