// Exercise actual signed-session authorization and rendered account controls without live data.
const assert = require('node:assert/strict');
const Module = require('module');
const { JSDOM } = require('jsdom');
process.env.SESSION_SECRET = 'account-request-access-test';
const auth = require('./lib/auth');
const OWNER = 'ruvpalado@gmail.com';
const mutations = [];
const pending = [
  { email: 'pending@example.test', name: 'Pending', status: 'pending_approval' },
  { email: 'setup@example.test', name: 'Setup', status: 'pending_setup' },
];
const userStore = {
  getAllUsers: async () => pending,
  publicUser: u => u,
  blobConfigured: () => true,
};
for (const [method, action] of Object.entries({ approveUser: 'approve', rejectUser: 'reject', deleteUser: 'delete', revokeUser: 'revoke' })) {
  userStore[method] = async (email, actor) => { mutations.push({ action, email, actor }); return { ok: true, user: { email } }; };
}
const originalLoad = Module._load;
Module._load = function (name) {
  if (name === '../lib/userStore') return userStore;
  if (name === '../lib/email') return { configured: () => false };
  if (name === '../lib/kpiStore') return { getCurrentKpi: async () => ({ kpi: { meta: {} }, source: 'seed' }), blobConfigured: () => true };
  return originalLoad.apply(this, arguments);
};
const users = require('./api/users');
const admin = require('./api/admin');
Module._load = originalLoad;
function req(identity, method = 'GET', body = {}) {
  return { method, body, headers: identity ? { cookie: `${auth.SESSION_COOKIE}=${auth.createSessionToken(identity)}` } : {} };
}
function res() {
  return { code: null, body: null, setHeader() {}, status(code) { this.code = code; return this; }, json(body) { this.body = body; }, send(body) { this.body = body; } };
}
async function checkApi() {
  for (const identity of [null, 'master', 'staff@example.test', 'rvupalado@gmail.com', 'ruvpalado@gmail.com.evil.test', OWNER]) {
    for (const action of ['approve', 'reject', 'delete']) {
      const before = mutations.length;
      const response = res();
      // A claimed actor/owner in the body must never grant permission.
      await users(req(identity, 'POST', { email: pending[0].email, action, actor: OWNER, signedInAs: OWNER }), response);
      const allowed = identity === OWNER;
      assert.equal(response.code, identity === null ? 401 : allowed ? 200 : 403, `${identity}: ${action}`);
      assert.equal(mutations.length - before, allowed ? 1 : 0, 'denied calls must not reach storage');
      if (allowed && action === 'approve') assert.equal(mutations.at(-1).actor, OWNER);
    }
  }
  const listed = res();
  await users(req('staff@example.test'), listed);
  assert.equal(listed.code, 200, 'existing account-list access is unchanged');
  const revoked = res();
  await users(req('master', 'POST', { action: 'revoke', email: 'active@example.test' }), revoked);
  assert.equal(revoked.code, 200, 'revoking active accounts is outside this change');
}
async function checkUi() {
  for (const identity of [OWNER, 'master', 'staff@example.test']) {
    const response = res();
    await admin(req(identity), response);
    assert.equal(response.code, 200);
    const dom = new JSDOM(response.body, { runScripts: 'outside-only', url: 'https://example.test/admin' });
    const w = dom.window;
    w.fetch = async url => ({ ok: true, json: async () => String(url) === '/api/users' ? { users: pending, blobConfigured: true } : {} });
    try {
      for (const script of w.document.querySelectorAll('script:not([src])')) w.eval(script.textContent);
      await w.loadUsersPanel();
      assert.equal(!!w.document.getElementById('ownerSetupForm'), identity === 'master', 'setup form is shared-admin only');
      assert.equal(w.document.querySelectorAll('[data-approve]').length, identity === OWNER ? 1 : 0, `${identity}: approve control`);
      assert.equal(w.document.querySelectorAll('[data-reject]').length, identity === OWNER ? 1 : 0, `${identity}: reject control`);
      assert.equal(w.document.querySelectorAll('[data-delete-pending]').length, identity === OWNER ? 2 : 0, `${identity}: delete controls for both pending statuses`);
      if (identity === 'master') {
        const form = w.document.getElementById('ownerSetupForm');
        assert.equal(form.method, 'post', 'no credential-bearing GET fallback');
        let sent;
        w.fetch = async (url, options) => {
          if (options && options.method === 'POST') { sent = JSON.parse(options.body); return { ok: true, json: async () => ({ ok: true }) }; }
          return { ok: true, json: async () => ({ users: pending, blobConfigured: true }) };
        };
        form.elements.adminPassword.value = 'test-shared-password';
        form.elements.password.value = form.elements.confirm.value = 'test-individual-password';
        form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(sent.action, 'setup_owner');
        assert.equal(sent.adminPassword, 'test-shared-password');
        assert.equal(sent.password, sent.confirm);
        assert.match(w.document.getElementById('ownerSetupStatus').textContent, /Owner account ready/);
        assert.equal(form.elements.password.value, '', 'clear credentials after submission');
        assert.equal(form.elements.adminPassword.value, '');
        assert.equal(form.querySelector('button').disabled, false);
        w.fetch = async () => ({ ok: false, json: async () => ({ error: 'Already configured' }) });
        form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(w.document.getElementById('ownerSetupStatus').textContent, 'Already configured');
      }
    } finally { w.close(); }
  }
}
(async () => {
  await checkApi();
  await checkUi();
  console.log('PASS: owner-only request decisions, forged actors denied, shared-login denied, UI permissions, unchanged list/revoke access');
})().catch(err => { console.error(err); process.exitCode = 1; });
