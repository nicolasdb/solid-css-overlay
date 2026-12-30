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
await shot(w, "11-welcome");
await w.goto(`${base}/.account/login/password/forgot/`);
await submitReady(w);
await shot(w, "12-forgot");

// An address that is not public (templates/error/descriptions/H401.md.hbs).
// Stock said "Not logged in" and linked a list of Solid apps and server
// recipes. A private file, a private folder and an address where nothing
// exists must read the same, or the page tells which files exist.
{
  const closed = await fresh.newPage();
  closed.on("pageerror", (e) => pageErrors.push(e.message));
  const pod = podUrl("nicolas");
  // What must never be on the page, whatever the instance.
  const unwanted = async (p) => p.$eval("main", (m) => ({
    links: [...m.querySelectorAll("a[href]")].map((a) => a.href),
    words: m.innerText.match(/\bagents?\b|\bresource|solid app|configure|log(ged)? in|technical details|no further details/gi) || [],
  }));
  const texts = [];
  for (const [what, path] of [["file", "settings/privateTypeIndex.ttl"], ["folder", "settings/"], ["missing", "settings/nothing-here.ttl"],
    // Tries to close the attribute, add markup, and add its own ?open= and host.
    ["hostile", "settings/\"><img src=x id=injected>'&open=https://evil.example/?a=1&open=https://evil.example/#@evil.example"]]) {
    const res = await closed.goto(pod + path);
    await closed.waitForLoadState("networkidle");
    check(res.status() === 401, `not public, ${what}: the status stays 401 (${res.status()})`);
    texts.push(await closed.innerText("main"));
    const { links, words } = await unwanted(closed);
    check(words.length === 0, `not public, ${what}: none of stock's words (${words.join(", ")})`);
    const visible = await closed.isVisible("#openHereLink");
    if (backoffice) {
      const address = await closed.evaluate(() => location.href.replace(/#.*/, ""));
      const target = new URL(links[0] || "about:blank");
      check(visible && links.length === 1 && target.href.startsWith(`${backoffice}?open=`),
        `not public, ${what}: one link, to the backoffice (${links.join(" ")})`);
      check([...target.searchParams.keys()].join() === "open" && target.searchParams.get("open") === address && !target.hash,
        `not public, ${what}: it carries exactly this address (${target.searchParams.get("open")})`);
      check(!(await closed.isVisible("#openElsewhere")), `not public, ${what}: the words for no button are gone`);
    } else {
      check(!visible && links.length === 0 && (await closed.isVisible("#openElsewhere")), `not public, ${what}: no backoffice, words and no link (${links.join(" ")})`);
    }
    const head = await closed.$eval("body > header", (h) => ({ links: h.querySelectorAll("a").length, words: h.innerText.trim() }));
    check(head.links === 0 && head.words === new URL(base).host, `not public, ${what}: the header is the server's name, no link (${head.links}, ${head.words})`);
    check((await closed.$("#injected")) === null, `not public, ${what}: the address adds no markup`);
    if (what === "file") await shot(closed, "13-not-public");
  }
  check(/Was this shared with your account\?[\s\S]*No account, or not sure\?[\s\S]*Ask the person who sent you the link/.test(texts[0]), "not public: the two cases, in order");
  check(new Set(texts).size === 1, "not public: a file, a folder and nothing at all read the same");

  const plain = await browser.newContext({ javaScriptEnabled: false });
  const noScript = await plain.newPage();
  await noScript.goto(`${pod}settings/privateTypeIndex.ttl`);
  check(!(await noScript.isVisible("#openHereLink")) && (await noScript.isVisible("#openElsewhere")) && (await noScript.isVisible("text=Ask the person who sent you the link")),
    "not public, no JavaScript: the words and the second case, no dead button");
  await plain.close();

  // Programs get stock's answer, byte for byte (the blank node's id apart).
  const ask = async (accept) => {
    const res = await fetch(`${base}/.acl`, { headers: { accept } });
    return `${res.status} ${res.headers.get("content-type")} ${(await res.text()).replace(/_:\w+|<b\d+>/g, "<b>")}`;
  };
  const json = await ask("application/json");
  check(json === '401 application/json {"name":"UnauthorizedHttpError","message":"","statusCode":401,"errorCode":"H401","details":{}}', `not public: JSON is stock's (${json})`);
  const turtle = await ask("text/turtle");
  check(turtle === '401 text/turtle <b> <http://purl.org/dc/terms/title> "UnauthorizedHttpError";\n    <http://purl.org/dc/terms/description> "".\n', `not public: Turtle is stock's (${JSON.stringify(turtle)})`);

  // The other stock page that linked the list of apps: a sign-in step posted
  // to outside a sign-in (E0002), what a form does without scripts.
  const step = await fetch(`${base}/.account/oidc/consent/`, { method: "POST", headers: { accept: "text/html", "content-type": "application/json" }, body: "{}" });
  // Only <main>: main.html.ejs names technical details in its own script.
  const mainOf = async (res) => (await res.text()).replace(/^[\s\S]*?<main>|<\/main>[\s\S]*$/g, "");
  const stepHtml = await mainOf(step);
  check(step.status === 400 && /one step of a sign-in/.test(stepHtml) && !/<a /.test(stepHtml), `a sign-in step outside a sign-in: our words, no link (${step.status})`);

  // A page with nothing more to say does not announce technical details.
  const gone = await fetch(`${base}/.account/nothing-here/`, { headers: { accept: "text/html" } });
  check(gone.status === 404 && !/Technical details/.test(await mainOf(gone)), `not found: no empty "Technical details" (${gone.status})`);
  await closed.close();
}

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
  // What the tool says when it refuses: its exit code and its words.
  const refusal = (...args) => {
    try {
      execFileSync(docker, ["exec", container, "node", "/opt/overlay/admin.js", ...args], { encoding: "utf-8", timeout: 60000, stdio: ["ignore", "pipe", "pipe"] });
      return "";
    } catch (error) { return `${error.stdout}${error.stderr}`; }
  };
  const inside = (script) => execFileSync(docker, ["exec", container, "node", "-e", script], { encoding: "utf-8" });
  const doomed = `gone-${Date.now()}`;
  const doomedEmail = `${doomed}@example.org`;

  const first = await signUp(doomedEmail, doomed);
  check(first.status < 300, `account admin: a throwaway account gets pod "${doomed}" (${first.status})`);

  const outside = await api(`${base}/.account/admin/accounts/`, { data: { token: "x".repeat(43), action: "list" } });
  check(outside.status === 403, `account admin: the route refuses a guessed token from outside (${outside.status})`);

  const listed = admin("list").find((a) => a.emails.includes(doomedEmail));
  check(listed?.pods.length === 1, `account admin: the tool lists it with its pod (${JSON.stringify(listed?.pods)})`);
  check(admin("list").some((a) => a.emails.includes(email)), "account admin: the tool lists the smoke run's own account too");

  // Issue 80. First what must change nothing: a dry run, and a deletion where
  // one of the accounts does not exist, or owns the base URL (the real server
  // got such an account; no request makes one, so its record is edited here).
  const [dry] = admin("delete", doomedEmail, "--dry-run");
  check(dry?.contents?.[0]?.resources > 3 && !dry.refused, `account admin: a dry run counts what is in the pod (${JSON.stringify(dry?.contents)})`);
  check(/delete deletes for good/.test(refusal("delete", doomedEmail)), "account admin: neither --yes nor --dry-run deletes nothing");
  check(/unknown option --dryrun/.test(refusal("delete", doomedEmail, "--dryrun", "--yes")), "account admin: a mistyped --dry-run beside --yes deletes nothing");
  check(/no such account/.test(refusal("delete", doomedEmail, "nobody@example.org", "--yes")), "account admin: one unknown account and none is deleted");
  const rootName = `root-${Date.now()}`;
  await signUp(`${rootName}@example.org`, rootName);
  const rootId = admin("list").find((a) => a.emails.includes(`${rootName}@example.org`)).accountId;
  const record = `${layout === "subdomain" ? "/data/www" : "/data"}/.internal/accounts/data/${rootId}$.json`;
  inside(`const fs = require("fs"), file = "${record}", doc = JSON.parse(fs.readFileSync(file, "utf-8"));
    fs.copyFileSync(file, "/tmp/root-record");
    const pods = doc.payload["**pod**"], [pod] = Object.values(pods);
    pods.root = { ...pod, id: "root", baseUrl: "${base}/", "**owner**": {} };
    fs.writeFileSync(file, JSON.stringify(doc));`);
  const said = refusal("delete", doomedEmail, `${rootName}@example.org`, "--yes");
  // With folder pods the other account is refused too: its pod lies inside the root pod.
  check(new RegExp(`${layout === "subdomain" ? 1 : 2} of 2 account\\(s\\) refused`).test(said) && said.includes(`${base}/ holds the server's own data`), `account admin: an account owning the base URL is refused (${said.trim().split("\n").pop()})`);
  inside(`require("fs").copyFileSync("/tmp/root-record", "${record}")`);
  const kept = admin("delete", doomedEmail, "--dry-run")[0];
  check(kept?.contents?.[0]?.resources === dry?.contents?.[0]?.resources, "account admin: after those, the other account's pod is whole");
  check((await fetch(`${base}/`)).status === 200, "account admin: and the welcome page is there");

  // A pod whose folder is gone from the disk: the account goes all the same.
  const orphan = `orphan-${Date.now()}`;
  await signUp(`${orphan}@example.org`, orphan);
  inside(`require("fs").renameSync("/data/${orphan}", "/data/moved-${orphan}")`);
  const [orphaned] = admin("delete", `${orphan}@example.org`, "--yes");
  check(orphaned?.pods?.length === 1 && !admin("list").some((a) => a.accountId === orphaned.accountId), "account admin: an account whose pod folder is gone is deleted");

  const [gone] = admin("delete", doomedEmail, "--yes");
  check(gone?.pods?.[0] === listed?.pods?.[0], `account admin: the tool deletes it and its pod (${JSON.stringify(gone?.pods)})`);
  check(!admin("list").some((a) => a.emails.includes(doomedEmail)), "account admin: it is no longer listed");
  const login = await api((await controlsFor()).password.login, { data: { email: doomedEmail, password } });
  check(login.status >= 400, `account admin: its login no longer works (${login.status})`);

  // The name is free again: until this component, 409 "There already is a resource".
  const again = await signUp(`again-${doomedEmail}`, doomed);
  check(again.status < 300, `account admin: pod name "${doomed}" can be taken again (${again.status} ${again.json.message || ""})`);
}

check(pageErrors.length === 0, `no script errors in the pages${pageErrors.length ? `: ${pageErrors.join(" | ")}` : ""}`);
await browser.close();

console.log(failures.length ? `\n${failures.length} check(s) failed. Screenshots: ${out}/` : `\nsmoke: all checks passed. Screenshots: ${out}/`);
process.exit(failures.length ? 1 : 0);
