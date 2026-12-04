import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('Browser entry point parses without unresolved merge conflicts', () => {
  const entry = fileURLToPath(new URL('../public/js/app.js', import.meta.url));
  const result = spawnSync(process.execPath, ['--check', entry], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
});
