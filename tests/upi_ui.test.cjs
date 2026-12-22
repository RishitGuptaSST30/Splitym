const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const source = readFileSync(path.join(__dirname, '../app.js'), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

async function overview({ upiId = null, roommates = [], balances = {}, clipboard, saveError } = {}) {
  const member = { id: 1, name: 'Alice', colour: 'blue', upi_id: upiId };
  const state = { me: member.id, group: { name: 'Hostel' }, members: [member, ...roommates], balances, entries: [] };
  const app = {};
  const toast = { hidden: true };
  const listeners = new Map();
  const requests = [];
  const prompts = [];
  let timer;
  let focus;
  const controls = { querySelector: selector => ({ focus: () => { focus = selector; } }) };
  const dialog = { addEventListener() {} };
  const document = {
    querySelector: selector => ({ '#app': app, '#dialog': dialog, '#toast': toast, '#upi-controls': controls })[selector],
    addEventListener: (type, handler) => listeners.set(type, handler),
  };
  runInNewContext(source, {
    document,
    navigator: { clipboard },
    window: { prompt: (_label, value) => prompts.push(value) },
    location: { search: '' },
    URLSearchParams,
    setInterval() {},
    setTimeout(callback) { timer = callback; },
    clearTimeout() { timer = null; },
    async fetch(url, options) {
      if (url === '/api/state') return { ok: true, json: async () => state };
      assert.equal(url, '/api/upi');
      assert.equal(options.method, 'POST');
      const payload = JSON.parse(options.body);
      requests.push(payload);
      return { ok: !saveError, json: async () => saveError ? { error: saveError } : payload };
    },
  });
  await flush();
  const click = (action, memberId = member.id) => listeners.get('click')({
    target: { closest: () => ({ dataset: { upi: action, upiMember: String(memberId) } }) },
  });
  const submit = async value => {
    const error = {};
    const input = {
      value,
      setAttribute: (name, attribute) => { input[name] = attribute; },
      removeAttribute: name => { delete input[name]; },
      focus: () => { focus = 'input'; },
    };
    const form = {
      dataset: { form: 'upi' },
      elements: { upi_id: input },
      querySelector: selector => selector === '.error' ? error : null,
      contains: () => true,
    };
    listeners.get('submit')({ target: form, submitter: {}, preventDefault() {} });
    await flush();
    return { error, input };
  };
  const escapeEdit = () => {
    let prevented = false;
    const form = { querySelector: () => ({ click: () => click('cancel') }) };
    listeners.get('keydown')({
      key: 'Escape', target: { closest: () => form }, preventDefault: () => { prevented = true; },
    });
    assert.equal(prevented, true);
  };
  return { app, controls, click, submit, escapeEdit, requests, prompts, toast,
    focus: () => focus, expireFeedback: () => timer() };
}

test('validates the unset form and switches inline to the saved value', async () => {
  const ui = await overview();
  assert.match(ui.app.innerHTML, /<h2 id="upi-title">Your UPI ID/);
  assert.match(ui.app.innerHTML, /type="submit" class="btn primary">Confirm/);
  assert.doesNotMatch(ui.app.innerHTML, /data-upi="cancel"/);
  for (const value of ['', 'alice@', 'alice @bank', 'a'.repeat(124) + '@bank']) {
    const { error, input } = await ui.submit(value);
    assert.match(error.textContent, /Enter a UPI ID/);
    assert.equal(input['aria-invalid'], 'true');
    assert.equal(ui.focus(), 'input');
  }
  assert.deepEqual(ui.requests, []);

  await ui.submit('  alice@bank  ');
  assert.deepEqual(ui.requests, [{ upi_id: 'alice@bank' }]);
  assert.match(ui.controls.innerHTML, />alice@bank</);
  assert.match(ui.controls.innerHTML, /aria-label="Edit UPI ID"/);
  assert.equal(ui.focus(), '[data-upi="copy"]');
});

test('prefills the edit form, supports Cancel and Escape, and saves a new value', async () => {
  const ui = await overview({ upiId: 'alice@bank' });
  ui.click('edit');
  assert.match(ui.controls.innerHTML, /value="alice@bank"/);
  assert.match(ui.controls.innerHTML, /data-upi="cancel"/);
  assert.equal(ui.focus(), '[name="upi_id"]');
  ui.click('cancel');
  assert.match(ui.controls.innerHTML, />alice@bank</);
  ui.click('edit');
  ui.escapeEdit();
  assert.equal(ui.focus(), '[data-upi="edit"]');
  assert.deepEqual(ui.requests, []);

  ui.click('edit');
  await ui.submit('alice.new@bank');
  assert.match(ui.controls.innerHTML, />alice\.new@bank</);
});

test('keeps the editor open and shows a failed save inline', async () => {
  const ui = await overview({ upiId: 'alice@bank', saveError: 'The ledger is unavailable.' });
  ui.click('edit');
  const { error, input } = await ui.submit('alice.new@bank');
  assert.equal(error.textContent, 'The ledger is unavailable.');
  assert.equal(input.readOnly, false);
  assert.match(ui.controls.innerHTML, /data-form="upi"/);
  ui.click('cancel');
  assert.match(ui.controls.innerHTML, />alice@bank</);
});

test('uses matching compact controls and briefly announces a successful copy', async () => {
  const copied = [];
  const ui = await overview({ upiId: 'alice@bank', clipboard: { writeText: async value => copied.push(value) } });
  assert.match(ui.app.innerHTML, /class="square-btn" data-upi="copy"[^>]*aria-label="Copy your UPI ID"/);
  assert.match(ui.app.innerHTML, /class="square-btn" data-upi="edit"[^>]*aria-label="Edit UPI ID"/);
  ui.click('copy');
  await flush();
  assert.deepEqual(copied, ['alice@bank']);
  assert.equal(ui.toast.textContent, 'UPI ID copied');
  assert.equal(ui.toast.hidden, false);
  ui.expireFeedback();
  assert.equal(ui.toast.hidden, true);
});

test('shows a roommate’s UPI ID before their balance status and copies that ID', async () => {
  const copied = [];
  const ui = await overview({
    upiId: 'alice@bank',
    roommates: [{ id: 2, name: 'Bob', colour: 'green', upi_id: 'bob@bank' },
      { id: 3, name: 'Charlie', colour: 'pink', upi_id: null }],
    balances: { 2: 1000, 3: 0 },
    clipboard: { writeText: async value => copied.push(value) },
  });
  assert.match(ui.app.innerHTML, /row-title">Bob<\/span>\s*<div class="row-details">.*bob@bank.*<button[^>]*data-upi-member="2"\s+aria-label="Copy UPI ID for Bob".*<\/button><\/span><span class="row-meta">Owes you<\/span>/s);
  assert.match(ui.app.innerHTML, /row-title">Charlie<\/span>\s*<div class="row-details"><span class="row-meta">Settled up<\/span>/);
  assert.doesNotMatch(ui.app.innerHTML, /data-upi-member="3"/);
  ui.click('copy', 2);
  await flush();
  assert.deepEqual(copied, ['bob@bank']);
});

test('offers manual copy when clipboard access is missing or denied', async () => {
  for (const clipboard of [undefined, { writeText: async () => { throw new Error('Denied'); } }]) {
    const ui = await overview({ upiId: 'alice@bank', clipboard });
    ui.click('copy');
    await flush();
    assert.deepEqual(ui.prompts, ['alice@bank']);
  }
});
