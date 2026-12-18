import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { readableTint, textOnFill } from '../src/themes/contrast.ts';

function contrast(a: string, b: string) {
  function luminance(hex: string) {
    const [r, g, b] = hex.match(/[0-9a-f]{2}/gi)!.map((part) => {
      const n = parseInt(part, 16) / 255;
      return n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
  }
  const ratio = luminance(a) / luminance(b);
  return Math.max(ratio, 1 / ratio);
}

test('every built-in fill and hover has readable labels and control marks', () => {
  const directory = new URL('../src/themes/presets/accents/', import.meta.url);
  for (const filename of readdirSync(directory).filter((name) => name.endsWith('.json'))) {
    const accent = JSON.parse(readFileSync(new URL(filename, directory), 'utf8'));
    for (const fill of [accent.default, accent.hover]) {
      assert(contrast(fill, textOnFill(fill)) >= 4.5, filename);
      assert(contrast(fill, textOnFill(fill, 3)) >= 3, filename);
    }
  }
});

test('custom colors near the white/black threshold, shorthand and mismatched mode tints', () => {
  for (const color of ['#747474', '#757575', '#767676', '#777777', '#787878']) {
    assert(contrast(textOnFill(color), color) >= 4.5);
  }
  assert.equal(textOnFill('#fff'), textOnFill('#ffffff'));
  assert.equal(textOnFill('#000'), '#ffffff');
  assert.equal(readableTint('#1a4a8e', '#ffffff', '#1b2532'), '#1a4a8e');
  for (const [surface, ink] of [
    ['#e1e6ed', '#1b2532'],
    ['#323943', '#f1f3f6'],
  ]) {
    for (const custom of ['#000000', '#ffffff', '#77ff33', '#0c3052']) {
      assert(contrast(readableTint(custom, surface, ink), surface) >= 4.5);
      assert(contrast(readableTint(custom, ink, surface), ink) >= 4.5);
    }
  }
});
