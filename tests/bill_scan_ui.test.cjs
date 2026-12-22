const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

test('pauses the bill choice and restores it automatically at the reset time', () => {
  const start = Date.parse('2026-12-22T12:00:00Z');
  let clock = start;
  let timer;
  let delay;
  const hint = {};
  const choice = { querySelector: () => hint };
  const manual = { focus() { document.activeElement = manual; } };
  const dialog = {
    open: true,
    addEventListener() {},
    querySelector(selector) {
      return { '[data-action="bill-expense"]': choice, '[data-action="manual-expense"]': manual }[selector];
    },
  };
  const document = {
    activeElement: choice,
    querySelector(selector) { return selector === '#dialog' ? dialog : {}; },
    addEventListener() {},
  };
  const source = readFileSync(join(__dirname, '../app.js'), 'utf8');
  const context = {
    document,
    Date: class extends Date { static now() { return clock; } },
    fetch: () => new Promise(() => {}),
    setInterval() {},
    clearTimeout() { timer = null; },
    setTimeout(callback, ms) { timer = callback; delay = ms; },
  };
  runInNewContext(source, context);
  runInNewContext('updateBillScanPause(Date.now() / 1000 + 60)', context);
  assert.equal(choice.disabled, true);
  assert.equal(document.activeElement, manual);
  assert.match(hint.textContent, /Available again after/);
  assert.ok(delay >= 60_000 && delay < 60_100);

  clock += 60_020;
  timer();
  assert.equal(choice.disabled, false);
  assert.match(hint.textContent, /Scan or upload a bill/);
});
