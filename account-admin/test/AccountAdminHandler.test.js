// What the admin route must get right, on fake stores: that only the token
// opens it, and the deletion order (pod contents through the store, the root
// through the accessor, the account record last), because a pod root left
// behind keeps its name taken and an account deleted first leaves pods
// nobody can reach. And what it must refuse: whatever would take something
// that is not the account's (issue 80).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  ExtensionBasedMapper, FileDataAccessor, NotFoundHttpError, SingleRootIdentifierStrategy, SubdomainExtensionBasedMapper,
  SubdomainIdentifierStrategy,
} = require('@solid/community-server');
const { AccountAdminHandler } = require('../dist');

const STORAGE = 'http://www.w3.org/ns/pim/space#Storage';
const POD = 'https://gone.example.org/';
const TOKEN = 't'.repeat(43);
const BASE = 'https://example.org/';
const ACCOUNTS = `${BASE}.internal/accounts/data/`;

// The check reads the disk itself, so each server gets one: a folder of its own, removed at the end.
const TEMP = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'account-admin-'));
process.on('exit', () => fs.rmSync(TEMP, { recursive: true }));
const write = (file, text = 'x') => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
// An account's record as CSS writes it (JsonResourceStorage, WrappedIndexedStorage), what the check needs of it.
const record = (id, pods) => JSON.stringify({ key: `accounts/data/${id}`,
  payload: { id, '**pod**': Object.fromEntries(pods.map((baseUrl, i) => [`${id}${i}`, { id: `${id}${i}`, baseUrl }])) } });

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
  const root = fs.mkdtempSync(path.join(TEMP, 'w-'));
  for (const file of ['.acl', 'profile/card', 'README', 'README.acl']) write(path.join(root, 'gone', file));
  for (const id of ['keep', 'target', 'halfway']) {
    write(path.join(root, 'www/.internal/accounts/data', `${id}$.json`), record(id, id === 'target' ? [POD] : []));
  }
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
      getMetadata: async ({ path }) => ({ quads: () => (path === POD ? [STORAGE] : []) }),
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
    new SubdomainIdentifierStrategy(BASE), new SubdomainExtensionBasedMapper(BASE, root),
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

const systemError = (code) => Object.assign(new Error(`${code}: opendir`), { code, errno: -2, syscall: 'opendir' });
const inside = (server, url) => path.join(server.root, decodeURIComponent(url.slice(BASE.length)));
// Every file, folder and link of a server, but not its lock files (there are none here).
const disk = (server) => fs.readdirSync(server.root, { recursive: true }).sort();
const pods = (server) => disk(server).filter((file) => !file.startsWith('.internal'));

/**
 * A server with folder pods, on a real folder, read and changed by CSS's own
 * file accessor. `accounts` is account id -> its pods' URLs; `files` is every
 * document on it. A folder in `storages` is marked as a pod root, as CSS marks each one.
 */
function makeServer(accounts, files, { storages = Object.values(accounts).flat() } = {}) {
  const root = fs.mkdtempSync(path.join(TEMP, 's-'));
  const mapper = new ExtensionBasedMapper(BASE, root);
  const accessor = new FileDataAccessor(mapper);
  const world = { root, accounts, accessor };
  const at = (id) => path.join(root, '.internal/accounts/data', `${id}$.json`);
  world.save = (id) => write(at(id), record(id, accounts[id]));
  world.recordAt = at;
  Object.keys(accounts).forEach(world.save);
  for (const url of files) write(inside(world, url));
  world.mark = (url, subject = url) => write(path.join(inside(world, url), '.meta'), `<${subject}> a <${STORAGE}>.`);
  for (const url of storages) if (url.startsWith(BASE) && fs.existsSync(inside(world, url))) world.mark(url.replace(/\/*$/u, '/'));
  world.accountStorage = { has: async (type, id) => id in accounts, delete: async (type, id) => { delete accounts[id]; fs.unlinkSync(at(id)); } };
  world.passwordStore = { findByAccount: async (id) => [{ email: `${id}@example.org` }], findByEmail: async () => undefined };
  world.podStore = { findPods: async (id) => (accounts[id] ?? []).map((baseUrl, i) => ({ id: `${id}${i}`, baseUrl })) };
  // As DataAccessorBasedStore: no pod root, no folder with something in it.
  world.store = { deleteResource: async (id) => {
    if ((await accessor.getMetadata(id)).quads(null, null, STORAGE).length > 0) throw new Error(`405 Cannot delete a root storage container ${id.path}`);
    if (id.path.endsWith('/')) for await (const child of accessor.getChildren(id)) throw new Error(`409 Can only delete empty containers ${child.identifier.value}`);
    await accessor.deleteResource(id);
  } };
  world.handler = new AccountAdminHandler(
    world.accountStorage, world.passwordStore, world.podStore, { findLinks: async () => [] }, world.store, accessor,
    { isAuxiliaryIdentifier: ({ path: url }) => url.endsWith('.acl') }, { withWriteLock: async (id, fn) => fn() }, TOKEN, BASE,
    new SingleRootIdentifierStrategy(BASE), mapper,
  );
  return world;
}

const remove = (world, accountId) => call(world, { token: TOKEN, action: 'delete', accountId });
const check = async (world, accountId) => (await call(world, { token: TOKEN, action: 'check', accountId })).json.check;

// Refused with a 409 that names each of `names`, the dry run says the same (or fails the same), and the disk is as it was.
async function refuses(world, accountId, ...names) {
  const before = disk(world);
  const said = await check(world, accountId).then((answer) => answer.refused, (error) => error.message);
  await assert.rejects(remove(world, accountId), (error) => {
    assert.equal(error.statusCode, 409, error.stack);
    for (const name of names) for (const text of [error.message, said ?? '']) assert.ok(text.includes(name), `"${name}" in: ${text}`);
    return true;
  });
  assert.deepEqual(disk(world), before);
  assert.ok(accountId in world.accounts);
}

test('refuses an account that owns the base URL, and leaves its other pod alone too', async () => {
  const accounts = { root: [`${BASE}root/`, BASE], bob: [`${BASE}bob/`] };
  await refuses(makeServer(accounts, [`${BASE}index.html`, `${BASE}root/a`, `${BASE}bob/a`]), 'root', `${BASE} holds the server's own data`, `${BASE}bob/`);
  // No other pod on the server: the accounts themselves are still under it.
  await refuses(makeServer({ root: [BASE] }, [`${BASE}index.html`]), 'root', `${BASE} holds the server's own data`);
});

test('refuses a pod at or under .internal/, and only there', async () => {
  for (const url of ['.internal/', '.internal/accounts/', '.internal/accounts/data/', '.internal/idp/keys/', '%2Einternal/idp/']) {
    await refuses(makeServer({ ann: [BASE + url] }, [`${BASE}.internal/idp/keys/k`], { storages: [] }), 'ann', "the server's own data");
  }
  const world = makeServer({ ann: [`${BASE}.internals/`] }, [`${BASE}.internals/a`]);
  await remove(world, 'ann');
  assert.deepEqual(pods(world), []);
});

test('refuses in both directions: a pod around another account\'s, and a pod inside one', async () => {
  const world = () => makeServer({ ann: [`${BASE}ann/`], bob: [`${BASE}bob/`, `${BASE}ann/bob/`] }, [`${BASE}ann/a`, `${BASE}ann/bob/b`, `${BASE}bob/b`]);
  await refuses(world(), 'ann', `${BASE}ann/bob/ (account bob)`);
  await refuses(world(), 'bob', `${BASE}ann/ (account ann)`);
});

test('refuses a pod another account also owns', async () => {
  await refuses(makeServer({ ann: [`${BASE}ann/`], bob: [`${BASE}ann/`] }, [`${BASE}ann/a`]), 'ann', '(account bob)');
});

test('compares whole path segments: /ann goes, with or without its final slash, /anna/ and /an/ stay', async () => {
  for (const ann of [`${BASE}ann/`, `${BASE}ann`]) {
    for (const [anna, an] of [[`${BASE}anna/`, `${BASE}an/`], [`${BASE}anna`, `${BASE}an`]]) {
      const world = makeServer({ ann: [ann], anna: [anna], an: [an] }, [`${BASE}ann/a`, `${BASE}ann/.acl`, `${BASE}anna/a`, `${BASE}an/a`], { storages: [] });
      await remove(world, 'ann');
      assert.deepEqual(pods(world), ['an', 'an/a', 'anna', 'anna/a']);
    }
  }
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
  await refuses(makeServer({ ann: [`${BASE}%C3%A9/`], bob: [`${BASE}%c3%a9/x/`] }, [`${BASE}%C3%A9/a`], { storages: [] }), 'ann', '(account bob)');
  await remove(makeServer({ ann: [`${BASE}ann/`], bob: [`${BASE}ann%2Fx/`] }, [`${BASE}ann/a`], { storages: [] }), 'ann');
});

test('refuses a pod that holds one whose account is gone, whatever address its mark carries', async () => {
  for (const subject of [`${BASE}ann/x/`, 'http://example.org/ann/x/', 'https://old.example/ann/x/']) {
    const world = makeServer({ ann: [`${BASE}ann/`] }, [`${BASE}ann/x/a`]);
    world.mark(`${BASE}ann/x/`, subject);
    await refuses(world, 'ann', `${BASE}ann/x/ (no account)`);
  }
});

test('an account\'s own pod inside its own pod is no conflict, and goes first', async () => {
  const world = makeServer({ ann: [`${BASE}ann/`, `${BASE}ann/x/`], bob: [`${BASE}bob/`] }, [`${BASE}ann/a`, `${BASE}ann/x/a`, `${BASE}bob/a`]);
  await remove(world, 'ann');
  assert.deepEqual(pods(world), ['bob', 'bob/.meta', 'bob/a']);
});

test('refuses a pod whose address this server does not serve', async () => {
  await refuses(makeServer({ ann: ['https://old.example/ann/'] }, []), 'ann', 'https://old.example/ann/ is not an address of this server');
});

test('refuses symbolic links: the pod, anything in it, a folder on the way to it, one that leads nowhere', async () => {
  const links = {
    'a folder in it': (world) => fs.symlinkSync(inside(world, `${BASE}bob`), inside(world, `${BASE}ann/f/link`)),
    'a file in it': (world) => fs.symlinkSync(inside(world, `${BASE}bob/a`), inside(world, `${BASE}ann/link`)),
    'an .acl in it': (world) => fs.symlinkSync(inside(world, `${BASE}bob/a`), inside(world, `${BASE}ann/f/b.acl`)),
    'one to nowhere in it': (world) => fs.symlinkSync('/nowhere/at/all', inside(world, `${BASE}ann/link`)),
    'the pod': (world) => { fs.renameSync(inside(world, `${BASE}ann`), inside(world, `${BASE}moved`)); fs.symlinkSync('moved', inside(world, `${BASE}ann`)); },
    'the pod, to nowhere': (world) => { fs.renameSync(inside(world, `${BASE}ann`), inside(world, `${BASE}moved`)); fs.symlinkSync('nowhere', inside(world, `${BASE}ann`)); },
  };
  for (const [what, link] of Object.entries(links)) {
    const world = makeServer({ ann: [`${BASE}ann/`], bob: [`${BASE}bob/`] }, [`${BASE}ann/f/a`, `${BASE}bob/a`]);
    link(world);
    await refuses(world, 'ann', 'symbolic link').catch((error) => { throw new Error(`${what}: ${error.message}`); });
  }
  const world = makeServer({ ann: [`${BASE}way/ann/`] }, [`${BASE}real/ann/a`]);
  fs.symlinkSync('real', inside(world, `${BASE}way`));
  await refuses(world, 'ann', 'symbolic link', inside(world, `${BASE}way`));
});

test('refuses a pod that another account\'s pod folder is a link into', async () => {
  const world = makeServer({ ann: [`${BASE}ann/`], bob: [`${BASE}bob/`] }, [`${BASE}ann/f/a`]);
  fs.symlinkSync('ann/f', inside(world, `${BASE}bob`));
  await refuses(world, 'ann', `${BASE}bob/ (account bob)`);
});

test('refuses when another account\'s record cannot be read, or gives no pod list', async () => {
  const damage = {
    'cut short': '{"key":"accounts/data/bob","payl', empty: '', null: 'null', 'no payload': '{}', 'empty payload': '{"payload":{}}',
    'null payload': '{"payload":null}', 'no address': '{"payload":{"**pod**":{"p":{}}}}',
  };
  for (const [what, text] of Object.entries(damage)) {
    const world = makeServer({ ann: [`${BASE}ann/`], bob: [`${BASE}ann/x/`] }, [`${BASE}ann/x/a`], { storages: [] });
    fs.writeFileSync(world.recordAt('bob'), text);
    await refuses(world, 'ann', 'cannot all be read', 'bob$.json').catch((error) => { throw new Error(`${what}: ${error.message}`); });
  }
  const linked = makeServer({ ann: [`${BASE}ann/`], bob: [`${BASE}bob/`] }, [`${BASE}ann/a`]);
  fs.unlinkSync(linked.recordAt('bob'));
  fs.symlinkSync('/nowhere/at/all', linked.recordAt('bob'));
  await refuses(linked, 'ann', 'cannot all be read', 'bob$.json');
});

test('refuses when the accounts folder does not list the account itself, or is not there', async () => {
  const world = makeServer({ ann: [`${BASE}ann/`], bob: [`${BASE}bob/`] }, [`${BASE}ann/a`]);
  fs.renameSync(world.recordAt('ann'), path.join(world.root, 'elsewhere'));
  await refuses(world, 'ann', 'does not list this account');
  fs.renameSync(path.join(world.root, '.internal/accounts'), path.join(world.root, 'moved'));
  await refuses(world, 'ann', 'cannot all be read', 'ENOENT');
});

test('a missing pod folder: nothing to delete, the account and its other pod go', async () => {
  const world = makeServer({ ann: [`${BASE}ann/`, `${BASE}here/`], bob: [`${BASE}bob/`] }, [`${BASE}here/a`, `${BASE}bob/a`]);
  assert.deepEqual((await check(world, 'ann')).contents, [
    { pod: `${BASE}ann/`, found: false, resources: 0 }, { pod: `${BASE}here/`, found: true, resources: 1 },
  ]);
  await remove(world, 'ann');
  assert.deepEqual(Object.keys(world.accounts), ['bob']);
  assert.deepEqual(pods(world), ['bob', 'bob/.meta', 'bob/a']);
});

test('a pod folder that cannot be read is not a missing one: the deletion stops', async () => {
  const world = makeServer({ ann: [`${BASE}ann/`] }, [`${BASE}ann/a`]);
  const { getMetadata } = world.accessor;
  world.accessor.getMetadata = async (id) => { if (id.path === `${BASE}ann/`) throw systemError('EACCES'); return getMetadata.call(world.accessor, id); };
  await assert.rejects(remove(world, 'ann'), /EACCES/u);
  assert.ok('ann' in world.accounts);
  // A file where the folder should be, too.
  const file = makeServer({ ann: [`${BASE}ann/`] }, [`${BASE}ann`], { storages: [] });
  await assert.rejects(remove(file, 'ann'), /ENOTDIR/u);
  assert.deepEqual(pods(file), ['ann']);
});

test('check counts folders and documents without .acl and .meta files, says why it would refuse, and changes nothing', async () => {
  const world = makeServer({ ann: [`${BASE}ann/`], root: [BASE] }, [`${BASE}ann/.acl`, `${BASE}ann/a`, `${BASE}ann/f/b`, `${BASE}ann/f/b.acl`]);
  const before = disk(world);
  const root = await check(world, 'root');
  assert.deepEqual(root.contents.map(({ pod, found }) => [pod, found]), [[BASE, true]]);
  assert.match(root.refused, /base URL/u);
  // a, f/ and f/b
  assert.equal((await check(world, 'ann')).contents[0].resources, 3);
  assert.deepEqual(disk(world), before);

  // Folders CSS hides, but the deletion takes: x.meta/, x.meta/a, .internal/ and .internal/a.
  const alone = await check(makeServer({ ann: [`${BASE}ann/`] }, [`${BASE}ann/x.meta/a`, `${BASE}ann/.internal/a`]), 'ann');
  assert.equal(alone.refused, undefined);
  assert.equal(alone.contents[0].resources, 4);
});

// Runs `then` once, right after the first pod root is gone.
function afterFirstPod(world, then) {
  const { deleteResource } = world.accessor;
  world.accessor.deleteResource = async (id) => {
    await deleteResource.call(world.accessor, id);
    if (!world.accounts.ann?.some((pod) => pod === id.path)) return;
    world.accessor.deleteResource = deleteResource;
    then();
  };
}
function bobTakes(world, url) {
  world.accounts.bob = [url];
  world.save('bob');
  write(inside(world, `${url}a`));
}

test('a missing pod\'s name taken during the deletion: the new pod stays, the account goes', async () => {
  const world = makeServer({ ann: [`${BASE}long-name/`, `${BASE}free/`] }, [`${BASE}long-name/a`]);
  afterFirstPod(world, () => bobTakes(world, `${BASE}free/`));
  await remove(world, 'ann');
  assert.deepEqual(pods(world), ['free', 'free/a']);
  assert.deepEqual(Object.keys(world.accounts), ['bob']);
});

test('a pod gone and its name taken during the deletion (another deletion of the account ran): refused there', async () => {
  const world = makeServer({ ann: [`${BASE}long-name/`, `${BASE}ann/`] }, [`${BASE}long-name/a`, `${BASE}ann/a`]);
  afterFirstPod(world, () => {
    fs.renameSync(inside(world, `${BASE}ann`), path.join(world.root, '.internal/old'));
    bobTakes(world, `${BASE}ann/`);
  });
  await assert.rejects(remove(world, 'ann'), (error) => error.statusCode === 409 && error.message.includes('(account bob)'));
  assert.deepEqual(pods(world), ['ann', 'ann/a']);
});

test('a pod gone during the deletion is no error', async () => {
  const world = makeServer({ ann: [`${BASE}long-name/`, `${BASE}ann/`] }, [`${BASE}long-name/a`, `${BASE}ann/a`]);
  afterFirstPod(world, () => fs.renameSync(inside(world, `${BASE}ann`), path.join(world.root, '.internal/old')));
  await remove(world, 'ann');
  assert.deepEqual(Object.keys(world.accounts), []);
});

test('a pod made while the others go is not left without its account', async () => {
  const world = makeServer({ ann: [`${BASE}ann/`] }, [`${BASE}ann/a`]);
  afterFirstPod(world, () => { world.accounts.ann.push(`${BASE}late/`); write(inside(world, `${BASE}late/a`)); });
  await assert.rejects(remove(world, 'ann'), (error) => error.statusCode === 409 && /run it again/u.test(error.message));
  await remove(world, 'ann');
  assert.deepEqual(pods(world), []);
});
