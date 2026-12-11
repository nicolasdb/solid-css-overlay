// Runs before the server, on every start (start/start.sh): writes the invite
// route of invite/ (docs/adr-drafts/invite-by-email.md) into
// config/identity/handler/invite.json, imported by both configs. Only when
// the instance can send mail (SMTP_HOST): an invitation is one mail, and a
// route that answers 502 to everything would only look like a feature.
//
// The route is a plain HTTP handler placed in front of the identity provider,
// not an interaction route: it answers its own statuses and JSON bodies to a
// page on another origin (a backoffice), which CSS's own JSON error format
// would hide. Override restates BaseHttpHandler's list with it inserted;
// the CSS bump check in the README says to compare it with http/handler/default.json.
//
//   INVITE_CORS_ORIGINS  comma-separated origins of the backoffices allowed to call
//   INVITE_PER_HOUR      invitations one collective may send per hour (default 20)
const fs = require("fs");

const out = "config/identity/handler/invite.json";
const env = process.env;
const context = [
  "https://linkedsoftwaredependencies.org/bundles/npm/@solid/community-server/^7.0.0/components/context.jsonld",
  "https://linkedsoftwaredependencies.org/bundles/npm/@solid-css-overlay/invite/^1.0.0/components/context.jsonld",
];

let graph = [];
if (env.SMTP_HOST) {
  const origins = (env.INVITE_CORS_ORIGINS || "").split(",").map((o) => o.trim()).filter(Boolean);
  const perHour = Number(env.INVITE_PER_HOUR || 20);
  if (!Number.isInteger(perHour) || perHour < 1) {
    console.error("[solid-css-overlay] INVITE_PER_HOUR must be a whole number, 1 or more");
    process.exit(1);
  }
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
      allowedOrigins: origins,
      perHour,
      targetExtractor: { "@id": "urn:solid-server:default:TargetExtractor" },
      cookieStore: { "@id": "urn:solid-server:default:CookieStore" },
      accountStore: { "@id": "urn:solid-server:default:AccountStore" },
      passwordStore: { "@id": "urn:solid-server:default:PasswordStore" },
      podStore: { "@id": "urn:solid-server:default:PodStore" },
      webIdStore: { "@id": "urn:solid-server:default:WebIdStore" },
      podCreator: { "@id": "urn:solid-server:default:PodCreator" },
      forgotPasswordStorage: { "@id": "urn:solid-server:default:ForgotPasswordStorage" },
      pendingStorage: {
        "@type": "ContainerPathStorage",
        relativePath: "/invite/pending/",
        source: { "@id": "urn:solid-server:default:KeyValueStorage" },
      },
      templateEngine: {
        "@type": "StaticTemplateEngine",
        templateEngine: { "@id": "urn:solid-server:default:TemplateEngine" },
        template: "@css:templates/identity/password/invite-email.html.ejs",
      },
      emailSender: { "@id": "urn:solid-server:default:EmailSender" },
      resetRoute: { "@id": "urn:solid-server:default:ResetPasswordRoute" },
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
console.log(env.SMTP_HOST ? "[solid-css-overlay] invite: route ready at /.account/invite/" : "[solid-css-overlay] invite: off (no SMTP_HOST)");
