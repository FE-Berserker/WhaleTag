import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { requestThumbnail } from './thumbnail-requests';

const visible = { image: true, prefetch: false };
const ahead = { image: true, prefetch: true };
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function pending() {
  let resolve!: (value: string | null) => void;
  const result = new Promise<string | null>((done) => { resolve = done; });
  return { result, resolve };
}

describe('requestThumbnail', () => {
  it('shares a running load across a grid and tray and ignores detached cells', async () => {
    const task = pending();
    let calls = 0;
    const load = () => { calls++; return task.result; };
    const received: string[] = [];
    const detach = requestThumbnail('one', load, () => received.push('old cell'), visible);
    requestThumbnail('one', load, (url) => received.push('tray ' + url), visible);
    detach();
    detach();
    requestThumbnail('one', load, (url) => received.push('new ' + url), visible);
    task.resolve('jpeg');
    await flush();
    assert.equal(calls, 1);
    assert.deepEqual(received, ['tray jpeg', 'new jpeg']);
  });

  it('preserves visible priority when a prefetch subscriber leaves the queue', async () => {
    const busy = pending();
    const started: string[] = [];
    const load = (key: string) => async () => {
      started.push(key);
      return 'jpeg';
    };
    const ignore = () => {};
    // Saturate both the four general slots and the two image slots.
    for (let i = 0; i < 6; i++) {
      requestThumbnail('busy-' + i, () => busy.result, ignore, visible);
    }
    requestThumbnail('ahead', load('ahead'), ignore, ahead);
    const drop = requestThumbnail('both', load('both'), ignore, ahead);
    requestThumbnail('both', load('both'), ignore, visible);
    drop();
    const cancel = requestThumbnail('cancelled', load('cancelled'), ignore, visible);
    cancel();
    assert.deepEqual(started, []);
    busy.resolve(null);
    await flush();
    assert.deepEqual(started, ['both', 'ahead']);
  });

  it('reuses a request on quick re-entry, then retries after a failure', async () => {
    const urls: Array<string | null> = [];
    const receive = (url: string | null) => urls.push(url);
    const failed = async () => { throw new Error('temporarily unavailable'); };
    const retry = async () => 'recovered';
    requestThumbnail('item', failed, receive, visible)();
    requestThumbnail('item', retry, receive, visible);
    await flush();
    assert.deepEqual(urls, [null]);
    requestThumbnail('item', retry, receive, visible);
    await flush();
    assert.deepEqual(urls, [null, 'recovered']);
  });
});
