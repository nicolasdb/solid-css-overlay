// What POST /.account/invite/ must get right, over a real HTTP request on fake
// stores. The expiring storage is the stock class, since a limit that forgets
// or never forgets is the property at stake. The template is the real one.
const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const { Readable } = require('node:stream');
const { MemoryMapStorage, NotFoundHttpError, WrappedExpiringStorage } = require('@solid/community-server');
const { Parser } = require('n3');
const { InviteHandler } = require('../dist');

const BASE = 'https://pod.example.org/';
const BACKOFFICE = 'https://backoffice.example.org';
const OWNER_COOKIE = 'owner-cookie';
const OWNER_POD = 'https://collective.pod.example.org/';
const OWNER_POD_2 = 'https://second.pod.example.org/';
const COLLECTIVE = `${OWNER_POD}collective.ttl`;
const COLLECTIVE_2 = `${OWNER_POD_2}config.ttl`;
const sc = '<#c> a <https://w3id.org/solid-collective/vocab#Collective>; <http://xmlns.com/foaf/0.1/name> "C".';

function makeWorld({ perHour = 20, perDay = 200, origins = [BACKOFFICE], failMail = 0, failure = { code: 'ESOCKET', syscall: 'connect' }, limits = new MemoryMapStorage() } = {}) {
  const world = {
    mails: [],
    limits,
    files: { [COLLECTIVE]: sc, [COLLECTIVE_2]: '<#c> a <https://pod.nicolasdb.eu/hyperscope/vocab#Collective>.' },
  };
  world.handler = new InviteHandler({
    baseUrl: BASE, cookieName: 'css-account', backofficeUrl: `${BACKOFFICE}/`, allowedOrigins: origins, perHour, perDay,
    targetExtractor: { handleSafe: async ({ request }) => ({ path: new URL(request._full ?? request.url, BASE).href }) },
    cookieStore: { get: async (c) => ({ [OWNER_COOKIE]: 'owner', 'other-cookie': 'other' })[c] ?? (/^owner-\d$/.test(c) ? c : undefined) },
    podStore: {
      findPods: async (accountId) => accountId.startsWith('owner') ?
        [{ id: 'op', baseUrl: OWNER_POD }, { id: 'op2', baseUrl: OWNER_POD_2 }] :
        [{ id: 'xp', baseUrl: 'https://other.pod.example.org/' }],
    },
    resourceStore: {
      getRepresentation: async ({ path }) => {
        if (!(path in world.files)) throw new NotFoundHttpError();
        return { data: Readable.from(new Parser({ baseIRI: path }).parse(world.files[path])) };
      },
    },
    limitStorage: new WrappedExpiringStorage(limits, 0),
    templateEngine: { handleSafe: async ({ contents }) => template(contents) },
    emailSender: {
      handleSafe: async (mail) => {
        if (failMail > 0) { failMail -= 1; throw Object.assign(new Error('smtp down'), failure); }
        world.mails.push(mail);
      },
    },
  });
  return world;
}

const TEMPLATE = `${__dirname}/../../overlay/templates/identity/password/invite-email.html.ejs`;
// In the image build only invite/ is copied; the smoke test reads the real mail there.
const template = fs.existsSync(TEMPLATE) ?
  (contents) => require('ejs').render(fs.readFileSync(TEMPLATE, 'utf8'), contents) :
  ({ link }) => `<a href="${link}">Open the invitation</a>`;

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
async function nothingWritten(world) {
  const stored = [];
  for await (const entry of world.limits.entries()) stored.push(entry);
  assert.deepEqual([stored, world.mails], [[], []]);
}

test('401 without the account cookie, or with one that names no account; nothing is written', async () => {
  const world = makeWorld();
  assert.equal((await invite(world, 'alice@example.org', { cookie: null })).status, 401);
  assert.equal((await invite(world, 'alice@example.org', { cookie: 'forged' })).status, 401);
  await nothingWritten(world);
});

test('403 unless the address is the description at the root of a pod of this account', async () => {
  const world = makeWorld();
  assert.equal((await invite(world, 'alice@example.org', { cookie: 'other-cookie' })).status, 403);
  for (const collective of [
    'https://collective.pod.example.org.other.pod.example.org/collective.ttl', // a look-alike prefix
    `${OWNER_POD}notes/collective.ttl`,
    `${OWNER_POD}collective.ttl?x=1`,
    OWNER_POD,
  ]) {
    world.files[collective] = sc;
    assert.equal((await post(world, { email: 'a@example.org', collective })).status, 403, collective);
  }
  await nothingWritten(world);
});

test('403 when no collective is there: no file, a file about something else, a file that is not Turtle', async () => {
  const world = makeWorld();
  for (const file of [undefined, '<#me> a <http://xmlns.com/foaf/0.1/Person>.', '<#c> <http://www.w3.org/2002/07/owl#sameAs> <#d>.', 'not turtle {']) {
    if (file === undefined) delete world.files[COLLECTIVE]; else world.files[COLLECTIVE] = file;
    const res = await invite(world);
    assert.equal(res.status, 403, String(file));
    assert.deepEqual(res.json, { error: 'no collective there' });
  }
  await nothingWritten(world);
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
  await nothingWritten(world);
});

test('403 for an origin outside INVITE_CORS_ORIGINS, with no CORS grant; a request with no Origin still works', async () => {
  const world = makeWorld();
  const res = await invite(world, 'alice@example.org', { origin: 'https://pod-of-someone.pod.example.org' });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
  await nothingWritten(world);
  assert.equal((await invite(world, 'alice@example.org', { origin: null })).status, 202);
  const none = makeWorld({ origins: [] });
  assert.equal((await invite(none, 'alice@example.org')).status, 403);
});

test('an allowed origin is answered with its own CORS grant, credentials included', async () => {
  const world = makeWorld();
  const res = await invite(world);
  assert.equal(res.headers.get('access-control-allow-origin'), BACKOFFICE);
  assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
});

test('one mail, whose one link is the backoffice with the collective; nothing about the address in the answer', async () => {
  const world = makeWorld();
  const res = await invite(world, 'Alice.Martin@Example.org');
  assert.equal(res.status, 202);
  assert.deepEqual(res.json, {});
  assert.equal(world.mails.length, 1);
  const [mail] = world.mails;
  assert.equal(mail.recipient, 'alice.martin@example.org');
  const link = `${BACKOFFICE}/?collective=${encodeURIComponent(COLLECTIVE)}`;
  assert.deepEqual([...mail.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]), [link]);
  assert.ok(mail.text.includes(link));
});

test('a config.ttl collective in the vocabulary before can invite, and a #fragment is ignored', async () => {
  const world = makeWorld();
  assert.equal((await post(world, { email: 'a@example.org', collective: `${COLLECTIVE_2}#c` })).status, 202);
  assert.ok(world.mails[0].text.includes(encodeURIComponent(COLLECTIVE_2)));
});

test('429 after the hourly limit, counted per account whatever the pod, and free again an hour later', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  try {
    const world = makeWorld({ perHour: 3 });
    for (let i = 0; i < 3; i++) assert.equal((await invite(world, `p${i}@example.org`)).status, 202);
    const secondPod = await post(world, { email: 'p9@example.org', collective: COLLECTIVE_2 });
    assert.equal(secondPod.status, 429);
    assert.deepEqual(secondPod.json, { error: 'account' });
    mock.timers.tick(60 * 60 * 1000 + 1);
    assert.equal((await invite(world, 'p9@example.org')).status, 202);
  } finally {
    mock.timers.reset();
  }
});

test('one address gets three mails a day at most, whoever sends them and whatever its +tag', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  try {
    const world = makeWorld();
    for (const address of ['alice@example.org', 'alice+1@example.org', 'alice+a+b@example.org']) assert.equal((await invite(world, address)).status, 202);
    assert.deepEqual((await invite(world, 'alice+2@example.org', { cookie: 'owner-1' })).json, { error: 'address' });
    assert.deepEqual((await invite(world, 'ALICE@example.org')).json, { error: 'address' });
    assert.equal((await invite(world, 'b@example.org')).status, 202);
    assert.deepEqual(world.mails.map((mail) => mail.recipient), ['alice@example.org', 'alice+1@example.org', 'alice+a+b@example.org', 'b@example.org']);
    mock.timers.tick(24 * 60 * 60 * 1000 + 1);
    assert.equal((await invite(world)).status, 202);
  } finally {
    mock.timers.reset();
  }
});

test('the server sends its daily number at most, and one account a quarter of it', async () => {
  const world = makeWorld({ perDay: 8 });
  for (let sender = 1; sender <= 4; sender++) {
    for (let i = 0; i < 2; i++) assert.equal((await invite(world, `p${sender}${i}@example.org`, { cookie: `owner-${sender}` })).status, 202);
    if (sender === 1) assert.deepEqual((await invite(world, 'more@example.org', { cookie: 'owner-1' })).json, { error: 'account' });
  }
  assert.deepEqual((await invite(world, 'late@example.org', { cookie: 'owner-5' })).json, { error: 'server' });
  assert.equal(world.mails.length, 8);
});

test('a restart does not empty the limits, and the addresses are not readable in what is stored', async () => {
  const limits = new MemoryMapStorage();
  await invite(makeWorld({ perHour: 1, limits }));
  assert.equal((await invite(makeWorld({ perHour: 1, limits }), 'b@example.org')).status, 429);
  const stored = [];
  for await (const entry of limits.entries()) stored.push(entry);
  assert.equal(stored.length, 4);
  assert.ok(!JSON.stringify(stored).includes('alice'));
});

test('invitations sent at the same moment are each counted', async () => {
  const world = makeWorld({ perHour: 3 });
  const answers = await Promise.all(Array.from({ length: 8 }, (_, i) => invite(world, `p${i}@example.org`)));
  assert.equal(answers.filter((a) => a.status === 202).length, 3);
  assert.equal(world.mails.length, 3);
});

test('a refused request (400, 401, 403) does not use up the limit', async () => {
  const world = makeWorld({ perHour: 1 });
  await invite(world, 'bad', {});
  await invite(world, 'alice@example.org', { cookie: null });
  await invite(world, 'alice@example.org', { cookie: 'other-cookie' });
  assert.equal((await invite(world, 'alice@example.org')).status, 202);
});

test('a mail server that cannot be reached is 502, and counts only for the hour', async () => {
  for (const failure of [
    { code: 'ESOCKET', syscall: 'connect' },
    { code: 'ESOCKET', errors: [{ syscall: 'connect' }, { syscall: 'connect' }] },
    { code: 'ETIMEDOUT', timeoutType: 'CONNECT_TIMEOUT' },
    { code: 'EDNS', syscall: 'getaddrinfo' },
    { code: 'EAUTH', command: 'AUTH PLAIN' },
  ]) await neverSent(failure);
});

async function neverSent(failure) {
  const world = makeWorld({ failMail: 4, perDay: 4, failure });
  for (let i = 0; i < 4; i++) {
    const res = await invite(world);
    assert.equal(res.status, 502);
    assert.deepEqual(res.json, { error: 'mail' });
  }
  assert.equal((await invite(world)).status, 202);
  const counts = [];
  for await (const [, entry] of world.limits.entries()) counts.push(entry.payload.length);
  assert.deepEqual(counts.sort(), [1, 1, 1, 5], JSON.stringify(failure));
}

test('a mail that may have gone, or was refused, counts everywhere: failures are no way around the limits', async () => {
  for (const failure of [{ code: 'ETIMEDOUT', command: 'CONN' }, { code: 'ECONNECTION', command: 'CONN' }, { code: 'EENVELOPE', command: 'RCPT TO' }]) {
    const world = makeWorld({ failMail: 3, failure });
    for (let i = 0; i < 3; i++) assert.equal((await invite(world)).status, 502);
    assert.deepEqual((await invite(world)).json, { error: 'address' });
  }
});

test('addresses that start with a + are each their own', async () => {
  const world = makeWorld();
  for (const address of ['+a@example.org', '+b@example.org', '+c@example.org', '+d@example.org']) assert.equal((await invite(world, address)).status, 202);
});

test('every address accepted here is one CSS lets sign up with', async () => {
  const yup = require('yup');
  const stock = yup.string().trim().email().required();
  const addresses = ['a@example.org', "o'neil+x@example.org", 'a_b.c-d@sub.example.co.uk', 'élodie@example.org', '(x)a@example.org', 'a@-x.org', 'a@exämple.org', 'a..b@example.org', 'a@x_y.org', 'a@b'];
  const accepted = [];
  for (const email of addresses) {
    const { status } = await invite(makeWorld(), email);
    if (status === 202) {
      accepted.push(email);
      assert.ok(await stock.isValid(email), email);
    }
  }
  assert.deepEqual(accepted.slice(0, 3), addresses.slice(0, 3));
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
