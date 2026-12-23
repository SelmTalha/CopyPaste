import test from 'node:test';
import assert from 'node:assert/strict';
import { detectType, isHttpUrl, pickEvictions, statusToState } from '../lib.js';

test('tür algılama', () => {
  assert.equal(detectType(' https://a.com/x?y=1 '), 'link');
  assert.equal(detectType('bak https://a.com'), 'text');
  assert.equal(detectType('javascript:alert(1)'), 'text');
  assert.equal(isHttpUrl('file:///c:/x'), false);
});

test('saklama: bekleyenler en son silinir', () => {
  const items = [
    { id: 'p', status: 'pending', createdAt: 1, size: 10 },
    { id: 's1', status: 'synced', createdAt: 2, size: 10 },
    { id: 's2', status: 'local', createdAt: 3, size: 10 },
  ];
  assert.deepEqual(pickEvictions(items, 2, 100), ['s1']);
  assert.deepEqual(pickEvictions(items, 10, 10), ['s1', 's2']);
  assert.deepEqual(pickEvictions(items, 0, 100), ['s1', 's2', 'p']);
  assert.deepEqual(pickEvictions(items, 10, 100), []);
});

test('durum kodları', () => {
  assert.equal(statusToState(200).item, 'synced');
  assert.deepEqual(statusToState(401), { item: 'pending', conn: 'unpaired' });
  assert.equal(statusToState(413).item, 'failed');
  assert.equal(statusToState(400).item, 'failed');
  assert.equal(statusToState(423).item, 'local');
  assert.equal(statusToState(500).item, 'pending');
});
