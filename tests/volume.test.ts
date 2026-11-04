import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampVolume, playbackLevels, volumeKey } from '../client/src/lib/volume';

test('volume stays between 0 and 200 percent', () => {
  assert.equal(clampVolume(-20), 0);
  assert.equal(clampVolume(350), 200);
  assert.equal(clampVolume(Number.NaN), 100);
});

test('only volumes above 100 use the gain boost', () => {
  assert.deepEqual(playbackLevels(50, false), { element: 0.5, boost: null });
  assert.deepEqual(playbackLevels(100, false), { element: 1, boost: null });
  assert.deepEqual(playbackLevels(200, false), { element: 1, boost: 2 });
});

test('deafening silences a boosted person', () => {
  assert.deepEqual(playbackLevels(200, true), { element: 0, boost: null });
});

test('saved volume follows the person across rejoins', () => {
  assert.equal(volumeKey('Ali_1700000000000'), volumeKey('ali_1800000000000'));
  assert.equal(volumeKey('ali_veli_1700000000000'), 'ali_veli');
});
