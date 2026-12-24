// Integration tests in a real VS Code instance (implementation §5.3).
// Opens a VS Code window; run deliberately with `npm run test:vscode`.
import { integrationEnvironment, unregisterDownloadedEditors } from './test/integration/environment.mjs';
import { defineConfig } from '@vscode/test-cli';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'berth-test-vscode-'));

// The instance starts as one whose hooks still run an earlier Berth (spec §7.3).
const hookRuntime = join(root, 'user', 'User', 'globalStorage', 'berthdev.berth', 'hooks', 'cli.mjs');
mkdirSync(join(hookRuntime, '..'), { recursive: true });
writeFileSync(hookRuntime, 'earlier');

process.on('exit', () => unregisterDownloadedEditors());

export default defineConfig({
  files: 'test/integration/**/*.test.cjs',
  workspaceFolder: root,
  launchArgs: ['--user-data-dir', join(root, 'user'), '--extensions-dir', join(root, 'ext'),
    '--disable-workspace-trust', '--use-inmemory-secretstorage',
    ...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu'] : [])],
  env: { ...integrationEnvironment(root), BERTH_TEST_HOOK_RUNTIME: hookRuntime },
  mocha: { ui: 'tdd', timeout: 30000 },
});
