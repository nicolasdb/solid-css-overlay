// Runs before the server, on every start (start/start.sh): writes the invite
// route of invite/ (docs/adr-drafts/invite-by-email.md) into
// config/identity/handler/invite.json, imported by both configs. Only when
// it can work: the instance sends mail (SMTP_HOST), has a backoffice for the
// mail to link to (BACKOFFICE_URL) and lets a backoffice call. describe.js
// lists the route under the same condition (start/invite-env.js).
//
// The route is a plain HTTP handler placed in front of the identity provider,
// not an interaction route: it answers its own statuses and JSON bodies to a
// page on another origin (a backoffice), which CSS's own JSON error format
// would hide. Override restates BaseHttpHandler's list with it inserted;
// scripts/check-overrides.sh fails when stock changes http/handler/default.json.
//
//   INVITE_CORS_ORIGINS  comma-separated origins of the backoffices allowed to call
//   INVITE_PER_HOUR      invitations one account may send per hour (default 20)
//   INVITE_PER_DAY       invitations the whole server may send per day (default 200)
const fs = require("fs");
const { inviteBackoffice } = require("./invite-env.js");

const out = "config/identity/handler/invite.json";
const env = process.env;
const context = [
  "https://linkedsoftwaredependencies.org/bundles/npm/@solid/community-server/^7.0.0/components/context.jsonld",
  "https://linkedsoftwaredependencies.org/bundles/npm/@solid-css-overlay/invite/^1.0.0/components/context.jsonld",
];

let graph = [];
const backofficeUrl = inviteBackoffice(env);
if (backofficeUrl) {
  const origins = (env.INVITE_CORS_ORIGINS || "").split(",").map((o) => o.trim()).filter(Boolean);
  const count = (name, fallback) => {
    const value = Number(env[name] || fallback);
    if (Number.isInteger(value) && value >= 1) return value;
    console.error(`[solid-css-overlay] ${name} must be a whole number, 1 or more`);
    process.exit(1);
  };
  const perHour = count("INVITE_PER_HOUR", 20);
  const perDay = count("INVITE_PER_DAY", 200);
  for (const origin of origins) {
    // An origin is scheme://host[:port], nothing after: a path or a * would never match a browser's Origin.
    let url;
    try { url = new URL(origin); } catch {}
    if (!url || url.origin !== origin) {
      console.error(`[solid-css-overlay] INVITE_CORS_ORIGINS: "${origin}" is not an origin (https://host, no path, no trailing slash)`);
      process.exit(1);
    }
  }
  graph = [
    {
      comment: "Written by start/invites.js at every start. invite/src/InviteHandler.ts says why each piece is used.",
      "@id": "urn:solid-server:overlay:InviteHandler",
      "@type": "InviteHandler",
      baseUrl: { "@id": "urn:solid-server:default:variable:baseUrl" },
      cookieName: { "@id": "urn:solid-server:default:value:accountCookieName" },
      backofficeUrl,
      allowedOrigins: origins,
      perHour,
      perDay,
      targetExtractor: { "@id": "urn:solid-server:default:TargetExtractor" },
      cookieStore: { "@id": "urn:solid-server:default:CookieStore" },
      podStore: { "@id": "urn:solid-server:default:PodStore" },
      resourceStore: { "@id": "urn:solid-server:default:ResourceStore" },
      limitStorage: {
        "@type": "WrappedExpiringStorage",
        source: {
          "@type": "ContainerPathStorage",
          relativePath: "/invite/limits/",
          source: { "@id": "urn:solid-server:default:KeyValueStorage" },
        },
      },
      templateEngine: {
        "@type": "StaticTemplateEngine",
        templateEngine: { "@id": "urn:solid-server:default:TemplateEngine" },
        template: "@css:templates/identity/password/invite-email.html.ejs",
      },
      emailSender: { "@id": "urn:solid-server:default:EmailSender" },
    },
    {
      comment: "BaseHttpHandler of http/handler/default.json with the invite route before the identity provider (and the LDP handler, which would take any POST).",
      "@id": "urn:solid-server:overlay:BaseHttpHandlerInvite",
      "@type": "Override",
      overrideInstance: { "@id": "urn:solid-server:default:BaseHttpHandler" },
      overrideParameters: {
        "@type": "WaterfallHandler",
        handlers: [
          { "@id": "urn:solid-server:default:StaticAssetHandler" },
          { "@id": "urn:solid-server:default:OidcHandler" },
          { "@id": "urn:solid-server:default:NotificationHttpHandler" },
          { "@id": "urn:solid-server:default:StorageDescriptionHandler" },
          { "@id": "urn:solid-server:default:AuthResourceHttpHandler" },
          { "@id": "urn:solid-server:overlay:InviteHandler" },
          { "@id": "urn:solid-server:default:IdentityProviderHandler" },
          { "@id": "urn:solid-server:default:LdpHandler" },
        ],
      },
    },
  ];
}

fs.writeFileSync(out, JSON.stringify({ "@context": context, "@graph": graph }, null, 2) + "\n", { mode: 0o600 });
console.log(backofficeUrl ? "[solid-css-overlay] invite: route ready at /.account/invite/" : "[solid-css-overlay] invite: off (needs SMTP_HOST, INVITE_CORS_ORIGINS, an https BACKOFFICE_URL, and a config that imports identity/handler/invite.json)");
