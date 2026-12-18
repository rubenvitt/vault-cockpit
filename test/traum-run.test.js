import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAgentLock } from '../src/lesen/agent-lock.js';

const tick = () => new Promise((r) => setImmediate(r));

test('agent lock runs jobs one after another and survives failures', async () => {
  const lock = createAgentLock();
  const seen = [];
  let active = 0;
  const job = (name, fail = false) => lock.run(async () => {
    active += 1;
    assert.equal(active, 1, 'nie zwei Agenten gleichzeitig');
    seen.push(`${name}:start`);
    await tick();
    seen.push(`${name}:end`);
    active -= 1;
    if (fail) throw new Error(`${name} kaputt`);
    return name;
  });
  const a = job('a', true);
  const b = job('b');
  await assert.rejects(a, /a kaputt/);
  assert.equal(await b, 'b');
  assert.deepEqual(seen, ['a:start', 'a:end', 'b:start', 'b:end']);
});
