// Whether this instance offers invitations by email, asked by invites.js (the
// route) and describe.js (provider.json), so that the two cannot disagree.
// Returns the backoffice address the mail links to, ending in a slash, or null.
const fs = require("fs");

// The config must import the route: an instance that mounts its own copy from before it has none.
const imported = (config) => {
  try {
    return fs.readFileSync(config, "utf8").includes("css:config/identity/handler/invite.json");
  } catch {
    return false;
  }
};

exports.inviteBackoffice = (env) => {
  if (!env.SMTP_HOST || !(env.INVITE_CORS_ORIGINS || "").replace(/[\s,]/g, "")) return null;
  if (!imported(env.CSS_CONFIG)) return null;
  let url;
  try {
    url = new URL((env.BACKOFFICE_URL || "").trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url.href;
};
