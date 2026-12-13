import test from 'node:test';
import assert from 'node:assert/strict';
import { validateManifest, safePath, normalizeCode, CODE_PATTERN, MAX_FILE_BYTES } from '../lib/protocol.mjs';

const file = { name: 'index.ts', path: 'project/src/index.ts', size: 10, type: 'text/plain' };
test('project paths, binary and empty files are accepted within limits', () => {
  assert.equal(validateManifest([file, { name: 'empty', path: 'empty', size: 0, type: '' }]), true);
  assert.equal(validateManifest([{ ...file, size: MAX_FILE_BYTES }]), true);
});
test('unsafe paths, duplicate names, invalid sizes and oversized manifests are rejected', () => {
  for (const path of ['../secret', '/etc/passwd', 'a/../b', 'a\\b', 'C:/file', 'a//b', 'a/\u0000b', './file']) assert.equal(safePath(path), false, path);
  for (const size of [-1, 1.5, Infinity, MAX_FILE_BYTES + 1]) assert.equal(validateManifest([{ ...file, size }]), false);
  assert.equal(validateManifest([file, file]), false);
  assert.equal(validateManifest([{ ...file, name: 'wrong-name' }]), false);
  assert.equal(validateManifest(Array.from({ length: 201 }, (_, i) => ({ ...file, name: `${i}`, path: `${i}` }))), false);
  assert.equal(validateManifest(Array.from({ length: 200 }, (_, i) => ({ ...file, name: `${i}`, path: `${'a'.repeat(400)}/${i}` }))), false);
});
test('pairing codes normalize without admitting unexpected characters', () => {
  assert.equal(normalizeCode('abcde-fg234'), 'ABCDEFG234');
  assert.equal(CODE_PATTERN.test(normalizeCode('abcde fg234')), true);
  assert.equal(CODE_PATTERN.test('0000000000'), false);
  assert.equal(CODE_PATTERN.test('ABCDE<script>'), false);
});
