// The handler only passes the app's login_hint on, and only when it can be a
// WebID. Everything else of the answer must stay stock ClientInfoHandler's.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { LoginHintClientInfoHandler, webIdHint } = require('../dist');

const providerFactory = {
  getProvider: async () => ({
    Client: { find: async (id) => ({ metadata: () => ({ client_id: id, client_name: 'App', client_secret: 'never shown' }) }) },
  }),
};
const interaction = (params) => ({
  oidcInteraction: { params: { client_id: 'https://app.example/id', ...params }, session: { accountId: 'https://a.example.org/profile/card#me' } },
});

test('accepts an http(s) URL, unchanged', () => {
  for (const hint of ['https://alice.example.org/profile/card#me', 'http://localhost:3000/alice/profile/card#me', 'https://Alice.Example.org']) {
    assert.equal(webIdHint(hint), hint);
  }
});

test('ignores what cannot be a WebID', () => {
  for (const hint of [undefined, null, 42, ['https://a.example/'], '', 'alice', 'alice@example.org', 'urn:uuid:1', 'javascript:alert(1)', 'mailto:a@b.c', 'https://' + 'x'.repeat(2048)]) {
    assert.equal(webIdHint(hint), undefined, String(hint));
  }
});

test('adds loginHint to the stock answer', async () => {
  const handler = new LoginHintClientInfoHandler(providerFactory);
  const { json } = await handler.handle(interaction({ login_hint: 'https://b.example.org/profile/card#me' }));
  assert.equal(json.loginHint, 'https://b.example.org/profile/card#me');
  assert.equal(json.webId, 'https://a.example.org/profile/card#me');
  assert.equal(json.client.client_name, 'App');
  assert.equal(json.client.client_secret, undefined);
});

test('without a usable hint, the answer is exactly stock', async () => {
  const handler = new LoginHintClientInfoHandler(providerFactory);
  for (const params of [{}, { login_hint: 'alice' }, { login_hint: 'urn:x' }]) {
    const { json } = await handler.handle(interaction(params));
    assert.ok(!('loginHint' in json), JSON.stringify(params));
    assert.deepEqual(Object.keys(json).sort(), ['client', 'webId']);
  }
});

test('refuses a request without an OIDC interaction, like stock', async () => {
  const handler = new LoginHintClientInfoHandler(providerFactory);
  await assert.rejects(handler.handle({}), (error) => error.statusCode === 400);
});
