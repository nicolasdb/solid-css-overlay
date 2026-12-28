# syntax=docker/dockerfile:1
# solid-css-overlay: stock Community Solid Server + the identity-page overlay.
# Tag: <stock version>-<n> (7.2.0-1). A new stock release is a new 7.x.y-1;
# a new overlay on the same stock is -n+1. See CHANGELOG.md.
#
# Nothing in CSS is patched, with one temporary exception (css-patches/,
# solid-kit ADR 014). The image only adds files where stock CSS already
# looks for them (templates/), one config, and four components (PodNameGuard,
# AccountAdminHandler: solid-kit ADR 012, with its terminal tool admin/,
# LoginHintClientInfoHandler and InviteHandler).
ARG CSS_VERSION=7.3.0

# PodNameGuard, built and tested in the stock image it will run in, so on the
# same Node: 18 for CSS 7.0-7.2, 24 from 7.3.0, 22 for 8.0. Until 7.2.0-5 this stage was a pinned
# node:18-slim, which would have kept testing on 18 after the move to 8.0 (and
# 18 is past end of life). The stage only builds; nothing of it but the built
# component reaches the final image.
FROM solidproject/community-server:${CSS_VERSION} AS guard
WORKDIR /guard
COPY pod-name-guard/package.json pod-name-guard/package-lock.json ./
# The optional secret is a CA bundle for a network that re-signs TLS (a proxy):
#   docker build --secret id=npm_ca,src=<ca.crt> .
# Absent everywhere else, and never part of an image layer.
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci --no-audit --no-fund
COPY pod-name-guard/tsconfig.json ./
COPY pod-name-guard/src ./src
COPY pod-name-guard/test ./test
RUN npm test

# account-admin, the second component (solid-kit ADR 012): built and tested
# the same way, in the same stock image.
FROM solidproject/community-server:${CSS_VERSION} AS admin
WORKDIR /admin
COPY account-admin/package.json account-admin/package-lock.json ./
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci --no-audit --no-fund
COPY account-admin/tsconfig.json account-admin/.componentsignore ./
COPY account-admin/src ./src
COPY account-admin/test ./test
RUN npm test

# login-hint, the third component: the consent page's GET answer plus the
# app's OIDC login_hint. Built and tested the same way, in the same stock image.
FROM solidproject/community-server:${CSS_VERSION} AS hint
WORKDIR /hint
COPY login-hint/package.json login-hint/package-lock.json ./
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci --no-audit --no-fund
COPY login-hint/tsconfig.json ./
COPY login-hint/src ./src
COPY login-hint/test ./test
RUN npm test

# invite, the fourth component: POST /.account/invite/ (docs/adr-drafts/invite-by-email.md).
# Built and tested the same way, in the same stock image.
FROM solidproject/community-server:${CSS_VERSION} AS invite
WORKDIR /invite
COPY invite/package.json invite/package-lock.json ./
RUN --mount=type=secret,id=npm_ca,required=false \
    if [ -f /run/secrets/npm_ca ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/npm_ca; fi; \
    npm ci --no-audit --no-fund
COPY invite/tsconfig.json invite/.componentsignore ./
COPY invite/src ./src
COPY invite/test ./test
RUN npm test

FROM solidproject/community-server:${CSS_VERSION}
WORKDIR /community-server

# The one exception to "CSS is never patched" (solid-kit ADR 014): CSS 7.3.0's
# LockingResourceStore with exactly the fix of upstream PR #2298 (issue #2297).
# Without it the hourly cleanup of expired login sessions stalls on a lock and
# the server stops. The build FAILS unless the stock file is exactly 7.3.0's
# (css-patches/stock.sha256): a CSS bump must look at the patch, and drop it
# once a release has the fix. CSS_PATCHES=skip only for the stock-watch
# "ahead" builds on edge/next, whose file is not 7.3.0's.
# The patched file stays in /opt/css-patches/ so a server can check it is live.
ARG CSS_PATCHES=apply
COPY css-patches/ /opt/css-patches/
RUN if [ "$CSS_PATCHES" = skip ]; then echo "css-patches: skipped"; exit 0; fi; \
    grep -v '^#' /opt/css-patches/stock.sha256 | sha256sum -c - \
      || { echo "css-patches: the stock file is not CSS 7.3.0's; see solid-kit ADR 014"; exit 1; }; \
    cp /opt/css-patches/2297-lock-wrapper/LockingResourceStore.js dist/storage/LockingResourceStore.js

# The components go where Components.js discovers modules (node_modules under the
# main module path). At runtime it requires @solid/community-server, which in
# this image is /community-server itself and not a package under node_modules,
# so NODE_PATH points at a folder holding just that name. Not a symlink inside
# node_modules: discovery would then find the CSS module twice.
COPY --from=guard /guard/package.json node_modules/@solid-css-overlay/pod-name-guard/package.json
COPY --from=guard /guard/dist node_modules/@solid-css-overlay/pod-name-guard/dist
COPY --from=admin /admin/package.json node_modules/@solid-css-overlay/account-admin/package.json
COPY --from=admin /admin/dist node_modules/@solid-css-overlay/account-admin/dist
COPY --from=hint /hint/package.json node_modules/@solid-css-overlay/login-hint/package.json
COPY --from=hint /hint/dist node_modules/@solid-css-overlay/login-hint/dist
COPY --from=invite /invite/package.json node_modules/@solid-css-overlay/invite/package.json
COPY --from=invite /invite/dist node_modules/@solid-css-overlay/invite/dist
RUN mkdir -p /opt/css-resolve/@solid && ln -s /community-server /opt/css-resolve/@solid/community-server
ENV NODE_PATH=/opt/css-resolve

# The overlay, at the paths the stock templates live at. Everything under
# templates/ is served by stock /.well-known/css/{styles,scripts,fonts}/.
COPY overlay/main.html.ejs templates/main.html.ejs
COPY overlay/main.css templates/styles/main.css
COPY overlay/pod-ui.js overlay/pod-layout.js templates/scripts/
COPY overlay/templates/identity/ templates/identity/
COPY overlay/templates/pod/ templates/pod/
COPY overlay/doc-view/doc-view.js overlay/doc-view/doc-view.css templates/doc-view/
# The welcome page replaces the stock intro page, which initialize-intro.json
# writes into the root container on first start only; start/welcome.js puts it
# there again at every later start (README, "The welcome page").
COPY overlay/welcome/index.html templates/root/intro/base/index.html
# The root .acl the same initializer writes: public read only. Stock gives the
# public Read, Write, Append and Control on the root (overlay/root/.acl says
# what that let in). First start only, like the page: docs/root-acl.md for an
# instance that already has data.
COPY overlay/root/.acl templates/root/intro/wac/.acl
# The default skin. An instance mounts its own skin.css and fonts over these.
COPY skins/pod/skin.css templates/styles/skin.css
COPY skins/pod/fonts/ templates/fonts/skin/

COPY config/ /config/
ENV CSS_CONFIG=/config/instance.json

# What this instance offers (/.well-known/css/provider.json), its pod layout
# for the pages, its email sender (config/identity/email/overlay.json) and its
# account admin route and its token (config/identity/handler/account-admin.json),
# its invite route (config/identity/handler/invite.json, empty unless set up),
# both imported by both configs, written at every start from the environment, then the stock
# server. The version is the tag (the publish job passes it); local builds say dev.
ARG OVERLAY_VERSION=dev
ENV OVERLAY_VERSION=${OVERLAY_VERSION}
COPY start/describe.js start/email.js start/admins.js start/invites.js start/invite-env.js start/welcome.js start/start.sh /opt/overlay/
# The account admin's terminal tool, run with `docker compose exec css node
# /opt/overlay/admin.js` (scripts/admin.sh does it). Not an entrypoint step.
COPY admin/admin.js /opt/overlay/admin.js
ENTRYPOINT ["/opt/overlay/start.sh"]
# CSS_BASE_URL is the instance's (compose .env); CSS_ROOT_FILE_PATH=/data is stock.
