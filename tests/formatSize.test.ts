import { test } from 'node:test';
import assert from 'node:assert/strict';

import { formatSize } from '../src/utils/formatSize.ts';

test('preserves byte and normal size formatting', () => {
  assert.equal(formatSize(-1), '-1 B');
  assert.equal(formatSize(0), '0 B');
  assert.equal(formatSize(1023), '1023 B');
  assert.equal(formatSize(1024), '1.0 KB');
  assert.equal(formatSize(1536), '1.5 KB');
  assert.equal(formatSize(1572864), '1.5 MB');
  assert.equal(formatSize(2 * 1024 ** 3), '2.00 GB');
  assert.equal(formatSize(5 * 1024 ** 4), '5120.00 GB');
});

test('carries rounded sizes to the next unit', () => {
  assert.equal(formatSize(1048524), '1023.9 KB');
  assert.equal(formatSize(1048525), '1.0 MB');
  assert.equal(formatSize(1048570), '1.0 MB');
  assert.equal(formatSize(1048575), '1.0 MB');
  assert.equal(formatSize(1048576), '1.0 MB');
  assert.equal(formatSize(1073689395), '1023.9 MB');
  assert.equal(formatSize(1073689396), '1.00 GB');
  assert.equal(formatSize(1073741000), '1.00 GB');
  assert.equal(formatSize(1073741823), '1.00 GB');
  assert.equal(formatSize(1073741824), '1.00 GB');
});
