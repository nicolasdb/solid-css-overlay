// What the admin route must get right, on fake stores: that only the token
// opens it, and the deletion order (pod contents through the store, the root
// through the accessor, the account record last), because a pod root left
// behind keeps its name taken and an account deleted first leaves pods
// nobody can reach. And what it must refuse: whatever would take something
// that is not the account's (issue 80).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { NotFoundHttpError, SingleRootIdentifierStrategy, SubdomainIdentifierStrategy } = require('@solid/community-server');
const { AccountAdminHandler } = require('../dist');

const STORAGE = 'http://www.w3.org/ns/pim/space#Storage';
const POD = 'https://gone.example.org/';
const TOKEN = 't'.repeat(43);
const BASE = 'https://example.org/';
const ACCOUNTS = `${BASE}.internal/accounts/data/`;

// A pod as the file backend lists it: containers end in '/', .acl files are
// listed as children, .meta files are not.
function makeWorld({ failOn, token = TOKEN } = {}) {
  const tree = {
    [POD]: [`${POD}.acl`, `${POD}profile/`, `${POD}README`, `${POD}README.acl`],
    [`${POD}profile/`]: [`${POD}profile/card`],
    // The accounts folder as the file backend lists it, plus a stray entry
    // the account storage does not know.
    [ACCOUNTS]: ['keep', 'target', 'halfway', 'stale'].map((id) => `${ACCOUNTS}${id}`),
  };
  const log = [];
  const logins = {
    keep: [{ id: 'l2', email: 'keep@example.org' }],
    target: [{ id: 'l3', email: 'gone@example.org' }],
    halfway: [],
  };
  const world = {
    log,
    accountStorage: {
      delete: async (type, id) => { log.push(`account:${type}:${id}`); },
      has: async (type, id) => type === 'account' && id in logins,
      entries: async function* () {
        throw new Error('entries() walks the lock files too and stalls the server: never call it');
      },
    },
    passwordStore: {
      findByAccount: async (id) => logins[id] ?? [],
      findByEmail: async (email) => {
        const entry = Object.entries(logins).find(([, list]) => list.some((login) => login.email === email));
        return entry && { accountId: entry[0], id: 'x' };
      },
    },
    podStore: { findPods: async (id) => (id === 'target' ? [{ id: 'p1', baseUrl: POD }] : []) },
    webIdStore: { findLinks: async (id) => (id === 'target' ? [{ id: 'w1', webId: `${POD}profile/card#me` }] : []) },
    store: {
      deleteResource: async ({ path }) => {
        if (path === failOn) {
          throw new Error('disk full');
        }
        if (path.endsWith('.acl')) {
          // The store removes an auxiliary with its subject; never asked alone here.
          throw new Error(`asked to delete auxiliary ${path}`);
        }
        log.push(`store:${path}`);
      },
    },
    accessor: {
      getChildren: async function* ({ path }) {
        for (const child of tree[path] ?? []) {
          yield { identifier: { value: child } };
        }
      },
      getMetadata: async ({ path }) => ({ getAll: () => (path === POD ? [{ value: STORAGE }] : []) }),
      deleteResource: async ({ path }) => { log.push(`accessor:${path}`); },
    },
    auxiliaryStrategy: { isAuxiliaryIdentifier: ({ path }) => path.endsWith('.acl') },
    locker: {
      withWriteLock: async ({ path }, fn) => {
        log.push(`lock:${path}`);
        const result = await fn();
        log.push(`unlock:${path}`);
        return result;
      },
    },
  };
  world.handler = new AccountAdminHandler(
    world.accountStorage, world.passwordStore, world.podStore, world.webIdStore,
    world.store, world.accessor, world.auxiliaryStrategy, world.locker, token, BASE,
    new SubdomainIdentifierStrategy(BASE),
  );
  return world;
}

const call = (world, json) => world.handler.handle({ json, method: 'POST', target: { path: 'x' } });

test('refuses a wrong, missing or same-length-but-different token (403), and deletes nothing', async () => {
  const world = makeWorld();
  for (const token of [undefined, '', 'nope', 'u'.repeat(43), 42]) {
    await assert.rejects(call(world, { token, action: 'delete', email: 'gone@example.org' }),
      (error) => error.statusCode === 403, String(token));
  }
  assert.deepEqual(world.log, []);
});

test('a configured token shorter than 32 characters refuses everyone, even when it is sent back', async () => {
  for (const token of ['', 'short']) {
    const world = makeWorld({ token });
    await assert.rejects(call(world, { token, action: 'list' }), (error) => error.statusCode === 403);
  }
});

test('an empty server (no accounts folder yet) lists nothing', async () => {
  const world = makeWorld();
  world.accessor.getChildren = async function* () { throw new NotFoundHttpError(); };
  assert.deepEqual((await call(world, { token: TOKEN, action: 'list' })).json.accounts, []);
});

test('lists every account with its logins, pods and WebIDs, a halfway sign-up included', async () => {
  const { json } = await call(makeWorld(), { token: TOKEN, action: 'list' });
  assert.deepEqual(json.accounts, [
    { accountId: 'keep', emails: ['keep@example.org'], pods: [], webIds: [] },
    { accountId: 'target', emails: ['gone@example.org'], pods: [POD], webIds: [`${POD}profile/card#me`] },
    { accountId: 'halfway', emails: [], pods: [], webIds: [] },
  ]);
});

test('deletes contents depth first through the store, the root through the accessor, the account last', async () => {
  const world = makeWorld();
  const result = await call(world, { token: TOKEN, action: 'delete', email: 'Gone@Example.org ' });
  assert.deepEqual(world.log, [
    `store:${POD}profile/card`,
    `store:${POD}profile/`,
    `store:${POD}README`,
    `lock:${POD}`,
    `accessor:${POD}`,
    `unlock:${POD}`,
    'account:account:target',
  ]);
  assert.deepEqual(result.json.deleted, {
    accountId: 'target',
    emails: ['gone@example.org'],
    pods: [POD],
    webIds: [`${POD}profile/card#me`],
  });
});

test('deletes an account without a login by its id', async () => {
  const world = makeWorld();
  await call(world, { token: TOKEN, action: 'delete', accountId: 'halfway' });
  assert.deepEqual(world.log, ['account:account:halfway']);
});

test('a failure inside a pod leaves the account in place, so the call can run again', async () => {
  const world = makeWorld({ failOn: `${POD}README` });
  await assert.rejects(call(world, { token: TOKEN, action: 'delete', email: 'gone@example.org' }), /disk full/u);
  assert.ok(!world.log.some((entry) => entry.startsWith('account:')));
  assert.ok(!world.log.some((entry) => entry.startsWith('accessor:')));
});

test('a resource already gone is not an error', async () => {
  const world = makeWorld();
  world.store.deleteResource = async ({ path }) => {
    if (path.endsWith('README')) {
      throw new NotFoundHttpError();
    }
    world.log.push(`store:${path}`);
  };
  await call(world, { token: TOKEN, action: 'delete', email: 'gone@example.org' });
  assert.equal(world.log.at(-1), 'account:account:target');
});

test('unknown email or id is a 404; no target or no action is a 400', async () => {
  const world = makeWorld();
  await assert.rejects(call(world, { token: TOKEN, action: 'delete', email: 'nobody@example.org' }),
    (error) => error.statusCode === 404);
  await assert.rejects(call(world, { token: TOKEN, action: 'delete', accountId: 'nope' }),
    (error) => error.statusCode === 404);
  await assert.rejects(call(world, { token: TOKEN, action: 'delete' }), (error) => error.statusCode === 400);
  await assert.rejects(call(world, { token: TOKEN }), (error) => error.statusCode === 400);
});

// ---- What a deletion must never take (issue 80), with folder pods.

// The file backend's own words for a folder that is not there: a bare system
// error, not a NotFoundHttpError. That is what made orphan accounts undeletable.
const systemError = (code) => Object.assign(new Error(`${code}: opendir`), { code, errno: -2, syscall: 'opendir' });

/**
 * A server with folder pods. `accounts` is account id -> its pods' URLs;
 * `files` is every document on it. Folders follow from the documents, and a
 * folder in `storages` is marked as a pod root, as CSS marks each one.
 * Deleting a folder or document really removes it, so `files` is the disk.
 */
function makeServer(accounts, files, { storages = Object.values(accounts).flat(), base = BASE } = {}) {
  const disk = new Set(files);
  const accountsAt = `${base}.internal/accounts/data/`;
  for (const id of Object.keys(accounts)) disk.add(accountsAt + id);
  const exists = (path) => [...disk].some((file) => file === path || (path.endsWith('/') && file.startsWith(path)));
  const remove = (path) => { for (const file of disk) if (file.startsWith(path)) disk.delete(file); };
  const world = {
    disk,
    accounts,
    accountStorage: { has: async (type, id) => id in accounts, delete: async (type, id) => { delete accounts[id]; disk.delete(accountsAt + id); } },
    passwordStore: { findByAccount: async (id) => [{ email: `${id}@example.org` }], findByEmail: async () => undefined },
    podStore: { findPods: async (id) => (accounts[id] ?? []).map((baseUrl, i) => ({ id: `${id}${i}`, baseUrl })) },
    webIdStore: { findLinks: async () => [] },
    store: {
      deleteResource: async ({ path }) => {
        if (storages.includes(path)) throw new Error(`405 Cannot delete a root storage container ${path}`);
        remove(path);
      },
    },
    accessor: {
      getChildren: async function* ({ path }) {
        if (!exists(path)) throw systemError('ENOENT');
        const children = new Set([...disk].filter((file) => file.startsWith(path) && file !== path)
          .map((file) => path + /^[^/]*\/?/u.exec(file.slice(path.length))[0]));
        for (const value of children) yield { identifier: { value } };
      },
      getMetadata: async ({ path }) => {
        if (!exists(path)) throw new NotFoundHttpError();
        return { getAll: () => (storages.includes(path) ? [{ value: STORAGE }] : []) };
      },
      deleteResource: async ({ path }) => {
        if (!exists(path)) throw new NotFoundHttpError();
        remove(path);
      },
    },
    auxiliaryStrategy: { isAuxiliaryIdentifier: ({ path }) => path.endsWith('.acl') },
    locker: { withWriteLock: async (id, fn) => fn() },
  };
  world.handler = new AccountAdminHandler(
    world.accountStorage, world.passwordStore, world.podStore, world.webIdStore,
    world.store, world.accessor, world.auxiliaryStrategy, world.locker, TOKEN, base,
    new SingleRootIdentifierStrategy(base),
  );
  return world;
}

const remove = (world, accountId) => call(world, { token: TOKEN, action: 'delete', accountId });
const check = async (world, accountId) => (await call(world, { token: TOKEN, action: 'check', accountId })).json.check;

// Refused with a 409 that names each of `names`, and the disk is as it was.
async function refuses(world, accountId, ...names) {
  const before = [...world.disk];
  await assert.rejects(remove(world, accountId), (error) => {
    assert.equal(error.statusCode, 409, error.stack);
    for (const name of names) assert.ok(error.message.includes(name), `"${name}" in: ${error.message}`);
    return true;
  });
  assert.deepEqual([...world.disk], before);
  assert.ok(accountId in world.accounts);
}

test('refuses an account that owns the base URL, and leaves its other pod alone too', async () => {
  const pods = { root: [`${BASE}root/`, BASE], bob: [`${BASE}bob/`] };
  await refuses(makeServer(pods, [`${BASE}index.html`, `${BASE}root/a`, `${BASE}bob/a`]), 'root', `${BASE} is the server's base URL`, `${BASE}bob/`);
  // No other pod on the server: the accounts themselves are still under it.
  await refuses(makeServer({ root: [BASE] }, [`${BASE}index.html`]), 'root', `${BASE} is the server's base URL`);
});

test('refuses in both directions: a pod around another account\'s, and a pod inside one', async () => {
  const world = () => makeServer({ ann: [`${BASE}ann/`], bob: [`${BASE}bob/`, `${BASE}ann/bob/`] }, [`${BASE}ann/a`, `${BASE}ann/bob/b`, `${BASE}bob/b`]);
  await refuses(world(), 'ann', `${BASE}ann/bob/ (account bob)`);
  await refuses(world(), 'bob', `${BASE}ann/ (account ann)`);
});

test('refuses a pod another account also owns', async () => {
  await refuses(makeServer({ ann: [`${BASE}ann/`], bob: [`${BASE}ann/`] }, [`${BASE}ann/a`]), 'ann', '(account bob)');
});

test('compares whole path segments: /ann/ goes, /anna/ and /an/ stay', async () => {
  const world = makeServer({ ann: [`${BASE}ann/`], anna: [`${BASE}anna/`], an: [`${BASE}an/`] },
    [`${BASE}ann/a`, `${BASE}anna/a`, `${BASE}an/a`]);
  await remove(world, 'ann');
  assert.deepEqual([...world.disk].filter((file) => !file.includes('.internal')), [`${BASE}anna/a`, `${BASE}an/a`]);
});

for (const [what, spelling] of Object.entries({
  'host case': 'https://EXAMPLE.org/ann/x/',
  'default port': 'https://example.org:443/ann/x/',
  scheme: 'http://example.org/ann/x/',
  'percent-encoding': 'https://example.org/%61nn/x/',
  'no final slash': 'https://example.org/ann/x',
  'doubled slash': 'https://example.org//ann/x/',
})) {
  test(`sees another account's pod inside, however its address is spelt: ${what}`, async () => {
    await refuses(makeServer({ ann: [`${BASE}ann/`], bob: [spelling] }, [`${BASE}ann/a`], { storages: [] }), 'ann', `${spelling} (account bob)`);
  });
}

test('percent-encoding: %c3%a9 and %C3%A9 are one place; an encoded slash is not a slash', async () => {
  await refuses(makeServer({ ann: [`${BASE}%C3%A9/`], bob: [`${BASE}%c3%a9/x/`] }, [`${BASE}%C3%A9/a`]), 'ann', '(account bob)');
  await remove(makeServer({ ann: [`${BASE}ann/`], bob: [`${BASE}ann%2Fx/`] }, [`${BASE}ann/a`]), 'ann');
});

test('an own pod recorded without its final slash is deleted, folder and all', async () => {
  const world = makeServer({ ann: [`${BASE}ann`] }, [`${BASE}ann/a`, `${BASE}ann/.acl`]);
  await remove(world, 'ann');
  assert.deepEqual([...world.disk], []);
});

test('refuses a pod that holds one whose account is gone', async () => {
  const world = makeServer({ ann: [`${BASE}ann/`] }, [`${BASE}ann/x/a`], { storages: [`${BASE}ann/`, `${BASE}ann/x/`] });
  await refuses(world, 'ann', `${BASE}ann/x/ (no account)`);
});

test('an account\'s own pod inside its own pod is no conflict, and goes first', async () => {
  const world = makeServer({ ann: [`${BASE}ann/`, `${BASE}ann/x/`], bob: [`${BASE}bob/`] }, [`${BASE}ann/a`, `${BASE}ann/x/a`, `${BASE}bob/a`]);
  await remove(world, 'ann');
  assert.deepEqual([...world.disk].filter((file) => !file.includes('.internal')), [`${BASE}bob/a`]);
});

test('refuses a pod whose address this server does not serve', async () => {
  await refuses(makeServer({ ann: ['https://old.example/ann/'] }, []), 'ann', 'https://old.example/ann/ is not an address of this server');
});

test('refuses when another account cannot be read, or the accounts folder cannot', async () => {
  const pods = () => ({ ann: [`${BASE}ann/`], bob: [`${BASE}bob/`] });
  const broken = makeServer(pods(), [`${BASE}ann/a`]);
  const { findPods } = broken.podStore;
  broken.podStore.findPods = async (id) => { if (id === 'bob') throw new SyntaxError('Unexpected end of JSON input'); return findPods(id); };
  await refuses(broken, 'ann', 'cannot all be read', 'Unexpected end of JSON input');

  // Not there, not allowed: either way the other accounts are unknown, not absent.
  for (const error of [systemError('ENOENT'), systemError('EACCES'), new NotFoundHttpError()]) {
    const world = makeServer(pods(), [`${BASE}ann/a`]);
    const { getChildren } = world.accessor;
    world.accessor.getChildren = async function* (id) { if (id.path.includes('.internal')) throw error; yield* getChildren(id); };
    await refuses(world, 'ann', 'cannot all be read');
  }
});

test('a missing pod folder: nothing to delete, the account and its other pod go', async () => {
  const world = makeServer({ ann: [`${BASE}ann/`, `${BASE}here/`], bob: [`${BASE}bob/`] }, [`${BASE}here/a`, `${BASE}bob/a`]);
  assert.deepEqual((await check(world, 'ann')).contents, [
    { pod: `${BASE}ann/`, found: false, resources: 0 }, { pod: `${BASE}here/`, found: true, resources: 1 },
  ]);
  await remove(world, 'ann');
  assert.deepEqual(Object.keys(world.accounts), ['bob']);
  assert.deepEqual([...world.disk].filter((file) => !file.includes('.internal')), [`${BASE}bob/a`]);
});

test('a pod folder that cannot be read is not a missing one: the deletion stops', async () => {
  const world = makeServer({ ann: [`${BASE}ann/`] }, [`${BASE}ann/a`]);
  const { getChildren } = world.accessor;
  world.accessor.getChildren = async function* (id) { if (id.path === `${BASE}ann/`) throw systemError('EACCES'); yield* getChildren(id); };
  await assert.rejects(remove(world, 'ann'), /EACCES/u);
  assert.ok('ann' in world.accounts);
});

test('check counts folders and documents without .acl, says why it would refuse, and changes nothing', async () => {
  const world = makeServer({ ann: [`${BASE}ann/`], root: [BASE] }, [`${BASE}ann/.acl`, `${BASE}ann/a`, `${BASE}ann/f/b`, `${BASE}ann/f/b.acl`]);
  const before = [...world.disk];
  const root = await check(world, 'root');
  assert.deepEqual(root.contents.map(({ pod, found }) => [pod, found]), [[BASE, true]]);
  assert.match(root.refused, /base URL/u);
  // a, f/ and f/b
  assert.equal((await check(world, 'ann')).contents[0].resources, 3);
  assert.deepEqual([...world.disk], before);

  const alone = await check(makeServer({ ann: [`${BASE}ann/`] }, [`${BASE}ann/a`]), 'ann');
  assert.equal(alone.refused, undefined);
});

test('a pod made while the others go is not left without its account', async () => {
  const world = makeServer({ ann: [`${BASE}ann/`] }, [`${BASE}ann/.acl`, `${BASE}ann/a`]);
  const { deleteResource } = world.accessor;
  world.accessor.deleteResource = async (id) => {
    await deleteResource(id);
    world.accessor.deleteResource = deleteResource;
    world.accounts.ann.push(`${BASE}late/`);
    world.disk.add(`${BASE}late/a`);
  };
  await assert.rejects(remove(world, 'ann'), (error) => error.statusCode === 409 && /run it again/u.test(error.message));
  await remove(world, 'ann');
  assert.deepEqual([...world.disk], []);
});
