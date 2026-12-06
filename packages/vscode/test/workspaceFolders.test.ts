import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDecision, formerKeys, handoffArrived, type Handoff } from '../src/workspaceFolders.js';

test('W1 a folder is added only for a session outside the workspace, and asked about only when it costs something', () => {
  const base = { outside: true, mode: 'ask', multiRoot: false, remote: false, declined: false };
  assert.equal(addDecision(base), 'ask', 'a single-folder window restarts extensions: ask first');
  assert.equal(addDecision({ ...base, multiRoot: true }), 'add', 'a multi-root window gains the folder at once');
  assert.equal(addDecision({ ...base, mode: 'always' }), 'add');
  assert.equal(addDecision({ ...base, mode: 'never', multiRoot: true }), 'skip');
  assert.equal(addDecision({ ...base, outside: false, mode: 'always' }), 'skip', 'a folder already in the workspace needs nothing');
  assert.equal(addDecision({ ...base, declined: true }), 'skip', 'Not Now is not asked again in this window');
  assert.equal(addDecision({ ...base, declined: true, multiRoot: true }), 'add');
  assert.equal(addDecision({ ...base, mode: 'always', remote: true }), 'skip', 'a remote window would reload');
  assert.equal(addDecision({ ...base, remote: true, multiRoot: true }), 'add');
});

test('W2 carried state lands only in the workspace it was written for', () => {
  const handoff: Handoff = { at: 1000, folders: ['file:///b', 'file:///a'], from: 'old', state: {} };
  assert.equal(handoffArrived(handoff, ['file:///a', 'file:///b'], true, 2000), true);
  assert.equal(handoffArrived(handoff, ['file:///a', 'file:///b'], false, 2000), false, 'still a single folder: the change did not happen');
  assert.equal(handoffArrived(handoff, ['file:///a'], true, 2000), false, 'another workspace');
  assert.equal(handoffArrived(handoff, ['file:///a', 'file:///b', 'file:///c'], true, 2000), false);
  assert.equal(handoffArrived(handoff, ['file:///a', 'file:///b'], true, 1000 + 121_000), false, 'left over from an earlier attempt');
  assert.equal(handoffArrived(undefined, [], true, 0), false);
});

test('W3 a workspace keeps answering to the keys it had before', () => {
  assert.deepEqual(formerKeys('new', undefined, 'legacy', []), ['legacy'], 'first run after upgrading: the earlier formula');
  assert.deepEqual(formerKeys('same', undefined, 'same', []), [], 'a single folder keeps its key');
  assert.deepEqual(formerKeys('new', 'last', 'legacy', ['older']), ['older', 'last'], 'once a key is recorded the earlier formula is not consulted again');
  assert.deepEqual(formerKeys('new', 'new', 'legacy', ['older']), ['older']);
  assert.deepEqual(formerKeys('new', undefined, undefined, [], 'folder-key'), ['folder-key'], 'the single folder the window was');
  assert.deepEqual(formerKeys(undefined, undefined, undefined, []), []);
});
