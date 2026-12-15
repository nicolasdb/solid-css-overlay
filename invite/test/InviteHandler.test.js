// What POST /.account/invite/ must get right, over a real HTTP request on fake
// stores (the stock classes where the property is theirs: the reset link's
// lifetime and single use are WrappedExpiringStorage + ResetPasswordHandler,
// so those two run for real). The order matters as much as the answers: the
// refusals come before any write, and a half-made invite must resume.
const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {
  BadRequestHttpError, ConflictHttpError, MemoryMapStorage, ResetPasswordHandler, WrappedExpiringStorage,
} = require('@solid/community-server');
const { InviteHandler } = require('../dist');

const BASE = 'https://pod.example.org/';
const BACKOFFICE = 'https://backoffice.example.org';
const OWNER_COOKIE = 'owner-cookie';
const OWNER_POD = 'https://collective.pod.example.org/';
const OWNER_POD_2 = 'https://second.pod.example.org/';
const COLLECTIVE = `${OWNER_POD}collective/collective.ttl`;

function makeWorld({ perHour = 20, origins = [BACKOFFICE], failMailOnce = false, failPodOnce = false } = {}) {
  const log = [];
  const logins = []; // { id, accountId, email, password }
  const pods = []; // { id, accountId, baseUrl }
  const taken = new Set(['https://admin.pod.example.org/']); // what PodNameGuard's reserved list refuses
  let counter = 0;
  const forgotStorage = new WrappedExpiringStorage(new MemoryMapStorage(), 0);
  const world = {
    log, logins, pods, mails: [], forgotStorage, perHour,
    cookieStore: { get: async (c) => ({ [OWNER_COOKIE]: 'owner', 'other-cookie': 'other' })[c] },
    accountStore: { create: async () => { log.push('account'); return `acc${++counter}`; } },
    passwordStore: {
      findByEmail: async (email) => logins.find((l) => l.email === email.toLowerCase()),
      create: async (email, accountId, password) => {
        if (logins.some((l) => l.email === email)) {
          throw new BadRequestHttpError('There already is a login for this e-mail address.');
        }
        const id = `login${++counter}`;
        logins.push({ id, accountId, email, password });
        log.push('login');
        return id;
      },
      confirmVerification: async () => {},
      update: async (id, password) => { logins.find((l) => l.id === id).password = password; },
    },
    podStore: {
      findPods: async (accountId) => {
        if (accountId === 'owner') return [{ id: 'op', baseUrl: OWNER_POD }, { id: 'op2', baseUrl: OWNER_POD_2 }];
        return pods.filter((p) => p.accountId === accountId).map(({ id, baseUrl }) => ({ id, baseUrl }));
      },
    },
    webIdStore: {
      findLinks: async (accountId) => pods.filter((p) => p.accountId === accountId)
        .map((p) => ({ id: p.id, webId: `${p.baseUrl}profile/card#me` })),
    },
    podCreator: {
      handleSafe: async ({ accountId, name }) => {
        world.podTries = (world.podTries ?? 0) + 1;
        // As BasePodStore does: every failure becomes a 400, the real one its cause.
        if (failPodOnce) { failPodOnce = false; throw new BadRequestHttpError('Pod creation failed: disk full', { cause: new Error('disk full') }); }
        const baseUrl = `https://${name}.pod.example.org/`;
        if (taken.has(baseUrl)) throw new BadRequestHttpError('Pod creation failed: taken', { cause: new ConflictHttpError('taken') });
        taken.add(baseUrl);
        pods.push({ id: `pod${++counter}`, accountId, baseUrl });
        log.push(`pod:${name}`);
        return { podUrl: baseUrl, webId: `${baseUrl}profile/card#me`, podId: `pod${counter}` };
      },
    },
    pendingStorage: new MemoryMapStorage(),
    templateEngine: { handleSafe: async ({ contents }) => `<a href="${contents.resetLink}">Choose</a>` },
    emailSender: {
      handleSafe: async (mail) => {
        if (failMailOnce) { failMailOnce = false; throw new Error('smtp down'); }
        world.mails.push(mail);
      },
    },
    resetRoute: { getPath: () => `${BASE}.account/login/password/reset/` },
    targetExtractor: { handleSafe: async ({ request }) => ({ path: new URL(request._full ?? request.url, BASE).href }) },
  };
  world.handler = new InviteHandler({
    baseUrl: BASE, cookieName: 'css-account', allowedOrigins: origins, perHour,
    targetExtractor: world.targetExtractor, cookieStore: world.cookieStore, accountStore: world.accountStore,
    passwordStore: world.passwordStore, podStore: world.podStore, webIdStore: world.webIdStore,
    podCreator: world.podCreator, forgotPasswordStorage: forgotStorage, pendingStorage: world.pendingStorage,
    templateEngine: world.templateEngine, emailSender: world.emailSender, resetRoute: world.resetRoute,
  });
  return world;
}

// A real request into the handler, so headers, body limits and status codes
// are the ones a browser would meet.
async function post(world, body, { cookie = OWNER_COOKIE, origin = BACKOFFICE, type = 'application/json', path = '/.account/invite/', raw } = {}) {
  const server = http.createServer((request, response) => {
    world.handler.handleSafe({ request, response }).catch((error) => {
      response.statusCode = 500;
      response.end(String(error));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const headers = {};
    if (cookie) headers.cookie = `css-account=${cookie}`;
    if (origin) headers.origin = origin;
    if (type) headers['content-type'] = type;
    const res = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
      method: 'POST', headers, body: raw ?? JSON.stringify(body),
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, json: text ? JSON.parse(text) : undefined };
  } finally {
    server.close();
  }
}

const invite = (world, email = 'alice@example.org', extra) => post(world, { email, collective: COLLECTIVE }, extra);
const nothingWritten = (world) => assert.deepEqual([world.log, world.mails], [[], []]);

test('401 without the account cookie, or with one that names no account; nothing is written', async () => {
  const world = makeWorld();
  assert.equal((await invite(world, 'alice@example.org', { cookie: null })).status, 401);
  assert.equal((await invite(world, 'alice@example.org', { cookie: 'forged' })).status, 401);
  nothingWritten(world);
});

test('403 when the account owns no pod holding the collective, a look-alike prefix included', async () => {
  const world = makeWorld();
  assert.equal((await invite(world, 'alice@example.org', { cookie: 'other-cookie' })).status, 403);
  // https://collective.pod.example.org.evil / a pod whose name starts the same: not "inside" the pod root.
  const lookalike = await post(world, { email: 'a@example.org', collective: 'https://collective.pod.example.org.other.pod.example.org/c.ttl' });
  assert.equal(lookalike.status, 403);
  nothingWritten(world);
});

test('400 for a bad email, a bad or foreign collective, a body that is not JSON, or a form post; nothing is written', async () => {
  const world = makeWorld();
  const cases = [
    { email: 'not-an-email', collective: COLLECTIVE },
    { email: 'a b@example.org', collective: COLLECTIVE },
    { email: 'a@example.org\r\nBcc: x@example.org', collective: COLLECTIVE },
    { email: 42, collective: COLLECTIVE },
    { email: 'élodie@example.org', collective: COLLECTIVE }, // CSS's sign-in form would refuse it
    { email: '(x)someone@example.org', collective: COLLECTIVE }, // a comment: the mail would go to someone@
    { email: 'a@localhost', collective: COLLECTIVE },
    { email: 'a@example.org' },
    { email: 'a@example.org', collective: 'not a url' },
    { email: 'a@example.org', collective: 'http://collective.pod.example.org/c.ttl' }, // not this server's scheme
    { email: 'a@example.org', collective: 'https://elsewhere.example.com/c.ttl' },
    { email: 'a@example.org', collective: 'https://user:pw@collective.pod.example.org/c.ttl' },
    { email: 'a@example.org', collective: 'javascript:alert(1)' },
  ];
  for (const body of cases) {
    const res = await post(world, body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(typeof res.json.error, 'string');
  }
  assert.equal((await post(world, null, { raw: '{not json' })).status, 400);
  assert.equal((await post(world, null, { raw: JSON.stringify({ email: 'a@example.org', collective: COLLECTIVE }), type: 'text/plain' })).status, 400);
  assert.equal((await post(world, null, { raw: 'x'.repeat(10000) })).status, 400);
  nothingWritten(world);
});

test('403 for an origin outside INVITE_CORS_ORIGINS, with no CORS grant; a request with no Origin still works', async () => {
  const world = makeWorld();
  const res = await invite(world, 'alice@example.org', { origin: 'https://pod-of-someone.pod.example.org' });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  nothingWritten(world);
  assert.equal((await invite(world, 'alice@example.org', { origin: null })).status, 201);
  const none = makeWorld({ origins: [] });
  assert.equal((await invite(none, 'alice@example.org')).status, 403);
});

test('an allowed origin is answered with its own CORS grant, credentials included', async () => {
  const world = makeWorld();
  const res = await invite(world);
  assert.equal(res.headers.get('access-control-allow-origin'), BACKOFFICE);
  assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
});

test('happy path: account, a password login, a pod; one mail with one link and no password', async () => {
  const world = makeWorld();
  const res = await invite(world, 'Alice.Martin@Example.org');
  assert.equal(res.status, 201);
  assert.deepEqual(res.json, { webId: 'https://alice-martin.pod.example.org/profile/card#me', pod: 'https://alice-martin.pod.example.org/' });
  assert.deepEqual(world.log, ['account', 'login', 'pod:alice-martin']);
  assert.equal(world.logins.length, 1);
  assert.equal(world.logins[0].email, 'alice.martin@example.org');
  const password = world.logins[0].password;
  assert.ok(password.length >= 40, 'random, long');
  assert.equal(world.mails.length, 1);
  const [mail] = world.mails;
  assert.equal(mail.recipient, 'alice.martin@example.org');
  const links = [...(mail.text + mail.html).matchAll(/https?:\/\/[^\s"<]+/g)].map((m) => m[0]);
  assert.equal(new Set(links).size, 1, 'one link');
  assert.match(links[0], new RegExp(`^${BASE.replace(/\./g, '\\.')}\\.account/login/password/reset/\\?rid=`));
  assert.ok(links[0].includes(`collective=${encodeURIComponent(COLLECTIVE)}`));
  for (const text of [mail.text, mail.html, mail.subject, res.text]) {
    assert.ok(!text.includes(password), 'the password is in no mail and no answer');
  }
  const rid = new URL(links[0]).searchParams.get('rid');
  assert.ok(!res.text.includes(rid), 'the token is not in the answer');
});

test('pod name: local part made safe, a number added while taken, a reserved name moves on too', async () => {
  const world = makeWorld();
  const names = [];
  for (const email of ['jean_luc+news@example.org', 'jean_luc@example.com', 'Elodie.Dupre@example.org', 'admin@example.org', '---@example.org', `${'x'.repeat(80)}@example.org`]) {
    names.push(new URL((await invite(world, email)).json.pod).hostname.split('.')[0]);
  }
  assert.deepEqual(names, ['jean-luc-news', 'jean-luc', 'elodie-dupre', 'admin2', 'member', 'x'.repeat(40)]);
  for (const name of names) {
    assert.match(name, /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/);
    assert.ok(name.length <= 63);
  }
});

test('409 {"error":"exists"} for an address that has a login, before anything is created', async () => {
  const world = makeWorld();
  await invite(world, 'alice@example.org');
  const before = [world.log.length, world.mails.length];
  const res = await invite(world, 'ALICE@example.org');
  assert.equal(res.status, 409);
  assert.deepEqual(res.json, { error: 'exists' });
  assert.deepEqual([world.log.length, world.mails.length], before);
});

test('429 after the hourly limit, counted per account whatever the pod, and free again an hour later', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  try {
    const world = makeWorld({ perHour: 3 });
    for (let i = 0; i < 3; i++) assert.equal((await invite(world, `p${i}@example.org`)).status, 201);
    // Another path, or another pod of the same account, is the same sender.
    const other = await post(world, { email: 'p9@example.org', collective: `${OWNER_POD}other/config.ttl` });
    assert.equal(other.status, 429);
    const secondPod = await post(world, { email: 'p9@example.org', collective: `${OWNER_POD_2}config.ttl` });
    assert.equal(secondPod.status, 429);
    // Nor can one go on asking which addresses have an account.
    assert.equal((await invite(world, 'p0@example.org')).status, 429);
    assert.equal((await invite(world, 'p9@example.org')).status, 429);
    assert.equal(world.logins.length, 3);
    mock.timers.tick(60 * 60 * 1000 + 1);
    assert.equal((await invite(world, 'p9@example.org')).status, 201);
  } finally {
    mock.timers.reset();
  }
});

test('a refused request (400, 401, 403) does not use up the limit', async () => {
  const world = makeWorld({ perHour: 1 });
  await invite(world, 'bad', {});
  await invite(world, 'alice@example.org', { cookie: null });
  await invite(world, 'alice@example.org', { cookie: 'other-cookie' });
  assert.equal((await invite(world, 'alice@example.org')).status, 201);
});

// The reset link is the stock one, so its lifetime and single use are the
// stock handler's: run it for real on a record the invite made.
async function ridOf(world) {
  return new URL([...world.mails[0].html.matchAll(/href="([^"]+)"/g)][0][1]).searchParams.get('rid');
}

test('the token is 256 bits of randomness, lasts 7 days, and the stock reset page uses it once', async () => {
  mock.timers.enable({ apis: ['Date'], now: 5_000_000 });
  try {
    const world = makeWorld();
    await invite(world);
    const rid = await ridOf(world);
    assert.match(rid, /^[A-Za-z0-9_-]{43,}$/, '32 bytes, base64url');
    const reset = new ResetPasswordHandler(world.passwordStore, {
      get: (id) => world.forgotStorage.get(id),
      delete: (id) => world.forgotStorage.delete(id),
    });
    // Alive after 6 days 23 hours, gone after 7 days.
    mock.timers.tick(7 * 24 * 3600 * 1000 - 3600 * 1000);
    assert.equal(await world.forgotStorage.has(rid), true);
    mock.timers.tick(3600 * 1000 + 1000);
    assert.equal(await world.forgotStorage.has(rid), false, 'expired');
    await assert.rejects(reset.handle({ json: { recordId: rid, password: 'chosen-by-her' } }), /no longer valid/);
  } finally {
    mock.timers.reset();
  }
});

test('the person sets a password with the link once; a second use is refused', async () => {
  const world = makeWorld();
  await invite(world);
  const rid = await ridOf(world);
  const reset = new ResetPasswordHandler(world.passwordStore, {
    get: (id) => world.forgotStorage.get(id),
    delete: (id) => world.forgotStorage.delete(id),
  });
  await reset.handle({ json: { recordId: rid, password: 'chosen-by-her' } });
  assert.equal(world.logins[0].password, 'chosen-by-her');
  await assert.rejects(reset.handle({ json: { recordId: rid, password: 'someone-else' } }), /no longer valid/);
  assert.equal(world.logins[0].password, 'chosen-by-her');
  await assert.rejects(reset.handle({ json: { recordId: `${rid.slice(0, -1)}${rid.endsWith('A') ? 'B' : 'A'}`, password: 'x' } }), /no longer valid/);
});

test('the mail failing leaves a marker, not a lock-out: the same invite again resumes and mails', async () => {
  const world = makeWorld({ failMailOnce: true });
  const first = await invite(world);
  assert.equal(first.status, 502);
  assert.deepEqual(first.json, { error: 'mail' });
  assert.equal(world.mails.length, 0);
  assert.equal(world.logins.length, 1);
  const second = await invite(world);
  assert.equal(second.status, 201, 'resumed, not 409');
  assert.deepEqual(world.log, ['account', 'login', 'pod:alice'], 'nothing is created twice');
  assert.equal(world.mails.length, 1);
  assert.equal(world.logins.length, 1);
  // And now it is a real invite: a third try is "exists".
  assert.equal((await invite(world)).status, 409);
});

test('every address accepted here is one CSS lets sign in', async () => {
  const yup = require('yup');
  const stock = yup.string().trim().email().required();
  const addresses = ['a@example.org', "o'neil+x@example.org", 'a_b.c-d@sub.example.co.uk', 'élodie@example.org', '(x)a@example.org', 'a@-x.org', 'a@exämple.org', 'a..b@example.org', 'a@x_y.org', 'a@b'];
  const accepted = [];
  for (const email of addresses) {
    const { status } = await invite(makeWorld(), email);
    if (status === 201) {
      accepted.push(email);
      assert.ok(await stock.isValid(email), email);
    }
  }
  assert.deepEqual(accepted.slice(0, 3), addresses.slice(0, 3));
});

test('a half-made invite whose account was deleted since starts afresh', async () => {
  const world = makeWorld({ failMailOnce: true });
  assert.equal((await invite(world)).status, 502);
  world.logins.length = 0;
  world.pods.length = 0;
  assert.equal((await invite(world)).status, 201);
  assert.equal(world.logins.length, 1);
  assert.equal(world.mails.length, 1);
});

test('the pod failing after the login resumes at the pod, with the same account', async () => {
  const world = makeWorld({ failPodOnce: true });
  assert.equal((await invite(world)).status, 500);
  assert.equal(world.podTries, 1, 'a full disk is not a taken name: no other name is tried');
  assert.equal(world.mails.length, 0, 'no link goes out before there is a pod');
  const res = await invite(world);
  assert.equal(res.status, 201);
  assert.deepEqual(world.log, ['account', 'login', 'pod:alice']);
  assert.equal(world.mails.length, 1);
});

test('a pod name that never frees up gives up cleanly (500) and keeps the invite resumable', async () => {
  const world = makeWorld();
  world.podCreator.handleSafe = async () => { throw new BadRequestHttpError('Pod creation failed: taken', { cause: new ConflictHttpError('taken') }); };
  assert.equal((await invite(world)).status, 500);
  assert.equal(world.mails.length, 0);
  assert.equal(world.logins.length, 1);
});

test('only POST on the invite route is its business; other paths and hosts fall through', async () => {
  const world = makeWorld();
  for (const [method, url] of [['GET', `${BASE}.account/invite/`], ['POST', `${BASE}.account/login/`], ['POST', 'https://alice.pod.example.org/.account/invite/']]) {
    await assert.rejects(
      world.handler.canHandle({ request: { method, url: new URL(url).pathname, _full: url }, response: {} }),
      (error) => error.statusCode === 501 || error.statusCode === 405 || error.statusCode === 404,
      `${method} ${url}`,
    );
  }
  await world.handler.canHandle({ request: { method: 'POST', url: '/.account/invite/' }, response: {} });
});
