import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

test('push notifications preserve grouping and safely open their workspace destination', async () => {
  const handlers = {};
  const displayed = [];
  const opened = [];
  let focused = 0;
  let clients = [];
  const self = {
    location: { origin: 'https://applytrack.test' },
    addEventListener(name, handler) { handlers[name] = handler; },
    registration: { async showNotification(title, options) { displayed.push({ title, options }); } },
    clients: {
      async matchAll() { return clients; },
      async openWindow(url) { opened.push(url); }
    }
  };
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), { self, URL, console });
  let pending;
  handlers.push({ data: { json: () => ({ title: 'Apply-by deadline', body: 'Today', tag: 'saved-123', url: '/?view=saved' }) }, waitUntil(value) { pending = value; } });
  await pending;
  assert.equal(displayed[0].options.tag, 'saved-123');
  assert.equal(displayed[0].options.data.url, '/?view=saved');
  const click = async url => {
    handlers.notificationclick({ notification: { close() {}, data: { url } }, waitUntil(value) { pending = value; } });
    await pending;
  };
  await click('/?view=saved');
  assert.equal(opened[0], 'https://applytrack.test/?view=saved');
  clients = [{ url: 'https://applytrack.test/?view=saved', focus() { focused++; } }];
  await click('/?view=saved');
  assert.equal(focused, 1);
  await click('https://attacker.test');
  assert.equal(opened.at(-1), 'https://applytrack.test/');
});
