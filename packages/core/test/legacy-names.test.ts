import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { REMOVE_IN, fromStored } from '../src/compat/legacy-names.js';
import { sandbox } from './helpers.js';

test('data an earlier release left on the machine moves to the names of today', (t) => {
  assert.deepEqual(fromStored({ name: 'a', conversation: 'c-1' }), { name: 'a', agentSessionId: 'c-1' });
  assert.deepEqual(fromStored({ name: 'a', agentSessionId: 'stale', conversation: 'c-1' }), { name: 'a', agentSessionId: 'c-1' }, 'an earlier release wrote last');
  assert.deepEqual(fromStored({ name: 'a', agentSessionId: 'c-2' }), { name: 'a', agentSessionId: 'c-2' });

  const sb = sandbox(t), ctx = sb.ctx();
  const option = (name: string) => sb.tmux('show-options', '-v', '-q', '-t', '=old:', name).trim();
  ctx.tmux.newSession('old', sb.makeDir('old'), 'sleep 3600');
  sb.tmux('set-option', '-t', '=old:', '@berth_agent', 'claude');
  sb.tmux('set-option', '-t', '=old:', '@berth_conversation', 'c-old');
  assert.equal(ctx.tmux.listSessions()[0].meta.agentSessionId, 'c-old', 'a session an earlier release stamped');
  ctx.tmux.setMeta('old', { agentSessionId: 'c-old' });
  assert.equal(ctx.tmux.listSessions()[0].meta.boundAt, undefined, 'the same binding under a new spelling is not a new binding');
  assert.deepEqual([option('@berth_agentSessionId'), option('@berth_conversation')], ['c-old', ''], 'one spelling per session');
  sb.tmux('set-option', '-t', '=old:', '@berth_conversation', 'c-earlier');
  assert.equal(ctx.tmux.listSessions()[0].meta.agentSessionId, 'c-earlier', 'an earlier release that wrote last holds');
});

test('the compatibility names are reviewed on schedule', () => {
  const { version } = JSON.parse(readFileSync(fileURLToPath(new URL('../../package.json', import.meta.url)), 'utf8')) as { version: string };
  const number = (v: string) => v.split('.').map(Number).reduce((sum, part) => sum * 1000 + part, 0);
  assert.ok(number(version) < number(REMOVE_IN), `Berth ${version} has reached ${REMOVE_IN}: delete src/compat/legacy-names.ts and every call marked legacy-names.`);
});
