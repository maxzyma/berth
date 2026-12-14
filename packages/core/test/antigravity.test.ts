import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { generatedTitle } from '../src/agents/titles.js';
import { sandbox } from './helpers.js';

test('Antigravity: the generated title comes from its own title column, never the preview', { skip: spawnSync('sqlite3', ['-version']).status !== 0 }, (t) => {
  const sb = sandbox(t), dir = join(sb.env.HOME!, '.gemini', 'antigravity-cli');
  mkdirSync(dir, { recursive: true });
  const sql = "CREATE TABLE conversation_summaries (conversation_id text, title text NOT NULL DEFAULT '', preview text NOT NULL DEFAULT '');"
    + "INSERT INTO conversation_summaries VALUES ('titled-1', 'Repair saved search', 'first prompt'), ('untitled-1', '', 'first prompt');";
  assert.equal(spawnSync('sqlite3', [join(dir, 'conversation_summaries.db'), sql]).status, 0);
  assert.equal(generatedTitle('antigravity', sb.root, 'titled-1', sb.env), 'Repair saved search');
  assert.equal(generatedTitle('antigravity', sb.root, 'untitled-1', sb.env), undefined);
  assert.equal(generatedTitle('antigravity', sb.root, 'absent', sb.env), undefined);
  assert.equal(generatedTitle('antigravity', sb.root, "x' OR '1'='1", sb.env), undefined);
});
