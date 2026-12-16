// Runs before the server, on every start (start/start.sh): writes what this
// instance offers where the pages and apps read it, from the image's version
// and the instance's environment. Nothing is mounted for it and nothing in an
// instance's checkout is edited (CLAUDE.md).
//
//   templates/provider.json        -> /.well-known/css/provider.json
//     solid-kit ADR 010: apps read the issuer's descriptor and offer what it
//     lists; no capability listed means not offered. A public contract: fields
//     are only ever added, never renamed or removed.
//   templates/scripts/pod-layout.js -> /.well-known/css/scripts/pod-layout.js
//     the same layout fact for the pages. Until 7.2.0-6 a suffix instance had
//     to mount its own copy, and forgetting it showed wrong addresses.
const fs = require("fs");

const env = process.env;
const layout = /(^|\/)suffix\.json$/.test(env.CSS_CONFIG || "") ? "suffix" : "subdomain";

const capabilities = { account: { path: "/.account/" } };
// The connector runs only with the compose profile on (instance-template); its
// public URL is another host, listed for apps to show, never to call with the
// person's credentials (ADR 010, point 2).
const profiles = (env.COMPOSE_PROFILES || "").split(",").map((p) => p.trim());
if (profiles.includes("connector") && env.MCP_PUBLIC_BASE) {
  capabilities.onboard = { path: "/onboard/" };
  capabilities.connector = { url: env.MCP_PUBLIC_BASE };
}

// Open registration is the instance's own declaration, never a guess: stock CSS
// always lets anyone create an account, so only the operator can say "this is
// meant to be public" (ADR 010 point 11: after the gateway rate-limits
// /.account/). Unlisted means apps send the person to the provider's own page.
// podNames repeats `layout`: it is the form an app suggests an address in.
if ((env.OPEN_REGISTRATION || "").trim().toLowerCase() === "true") {
  capabilities.register = { path: "/.account/", podNames: layout };
}

const descriptor = {
  software: "solid-css-overlay",
  version: env.OVERLAY_VERSION || "dev",
  layout,
  capabilities,
};

// The instance's backoffice, where a newcomer starts (ADR 010 amendment,
// point 12). Not a capability: an app beside the server, not something the
// server does. The welcome page and the account page read it here to say
// "start here"; a fresh instance without it left people on an account page
// with no pod, no WebID and no next step (found on pod.syntonie.be,
// 2026-11-23). https only; anything else is left out, never guessed at.
const backoffice = (env.BACKOFFICE_URL || "").trim();
if (backoffice) {
  let url = null;
  try {
    url = new URL(backoffice);
  } catch {}
  if (url && url.protocol === "https:") {
    if (!url.pathname.endsWith("/")) url.pathname += "/";
    descriptor.apps = { backoffice: { url: url.href } };
    // The account features need the server's cookie, sent same-site only.
    const site = (h) => h.split(".").slice(-2).join(".");
    try {
      if (site(url.hostname) !== site(new URL(env.CSS_BASE_URL).hostname)) {
        console.warn(`[solid-css-overlay] BACKOFFICE_URL ${url.href} is not on this server's site: its account features will not work (ADR 010)`);
      }
    } catch {}
  } else {
    console.warn(`[solid-css-overlay] BACKOFFICE_URL ignored: not an https:// address (${backoffice})`);
  }
}

// The ideas board members are sent to after joining (HyperActive, hyperquest.html):
// listed for the backoffice to link, never called.
// https only, like the backoffice.
const integrator = (env.INTEGRATOR_URL || "").trim();
if (integrator) {
  let url = null;
  try {
    url = new URL(integrator);
  } catch {}
  if (url && url.protocol === "https:") {
    descriptor.apps = { ...descriptor.apps, integrator: { url: url.href } };
  } else {
    console.warn(`[solid-css-overlay] INTEGRATOR_URL ignored: not an https:// address (${integrator})`);
  }
}

// The invitation endpoint (invite/, docs/adr-drafts/invite-by-email.md): listed
// only when start/invites.js turns it on, which is when mail can be sent, and
// a backoffice is allowed to call it: without one every page is refused. An
// absolute URL: the app that calls it is on another origin.
if (env.SMTP_HOST && env.CSS_BASE_URL && (env.INVITE_CORS_ORIGINS || "").replace(/[\s,]/g, "")) {
  descriptor.invite = { endpoint: new URL(".account/invite/", env.CSS_BASE_URL.replace(/\/?$/, "/")).href };
}

const write = (path, text) => {
  try {
    fs.writeFileSync(path, text);
  } catch (err) {
    // A read-only mount from an older instance setup wins; say so, start anyway.
    console.warn(`[solid-css-overlay] could not write ${path} (${err.code}); keeping what is there`);
  }
};
write("templates/provider.json", JSON.stringify(descriptor, null, 2) + "\n");
write(
  "templates/scripts/pod-layout.js",
  "// Written at start by solid-css-overlay (start/describe.js), from CSS_CONFIG.\n" +
    `window.podLayout = ${JSON.stringify(layout)};\n`
);
console.log(`[solid-css-overlay] ${descriptor.version}, ${layout} pods, offers: ${Object.keys(capabilities).join(", ")}` +
  (descriptor.apps?.backoffice ? `, backoffice ${descriptor.apps.backoffice.url}` : "") +
  (descriptor.apps?.integrator ? `, ideas board ${descriptor.apps.integrator.url}` : ""));
