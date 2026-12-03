const assert = require('node:assert/strict');
const { test } = require('node:test');
const axios = require('axios');
const { fetchWebsiteRatings, fetchOjRatings } = require('../src/services/public-rating-sources.service');

test('website reads only the requested public badge IDs, preserving 0, absent users and exact BIGINTs', async t => {
  const large = '9007199254740993';
  const request = t.mock.method(axios, 'get', async (url, options) => {
    assert.equal(url, 'https://www.cwnupaa.com/api/rating/badges');
    assert.equal(options.params.ids, '2,3,4,' + large);
    assert.deepEqual(options.headers, { Accept: 'application/json' });
    assert.ok(options.timeout > 0);
    assert.equal(options.maxRedirects, 0);
    const rows = [
      '{"userId":2,"rating":0,"ratedCount":0}',
      '{"userId":3,"rating":0,"ratedCount":3}',
      '{"userId":' + large + ',"rating":870,"ratedCount":5}',
    ];
    return { status: 200, data: '{"code":200,"data":[' + rows.join(',') + ']}' };
  });
  assert.deepEqual(await fetchWebsiteRatings(['2', '3', '4', '2', large, '9223372036854775808', '00', 'name']),
    new Map([['2', 0], ['3', 0], ['4', null], [large, 870]]));
  assert.equal(request.mock.callCount(), 1);
});

test('website keeps malformed or duplicate badge rows indeterminate', async t => {
  t.mock.method(axios, 'get', async () => ({ status: 200, data: JSON.stringify({ code: 200, data: [
    { userId: 2, rating: -1, ratedCount: 1 }, { userId: 3, rating: 400, ratedCount: 1 },
    { userId: 3, rating: 500, ratedCount: 1 }, { userId: 4, rating: 700, ratedCount: 2 },
  ] }) }));
  assert.deepEqual(await fetchWebsiteRatings(['2','3','4','5']), new Map([['4',700],['5',null]]));
});

test('rounded malformed numeric IDs cannot overwrite another website account', async t => {
  t.mock.method(axios, 'get', async () => ({
    status: 200, data: '{"code":200,"data":[{"userId":2.0000000000000000001,"rating":600,"ratedCount":1}]}',
  }));
  assert.deepEqual(await fetchWebsiteRatings(['2']), new Map());
});

test('website batches up to 100, keeping successful batches when other batches fail', async t => {
  const ids = Array.from({ length: 201 }, (_, i) => String(i + 1));
  const counts = [];
  t.mock.method(axios, 'get', async (_url, options) => {
    const batch = options.params.ids.split(',');
    counts.push(batch.length);
    if (batch[0] === '1') return { status: 200, data: '{"code":200,"data":[]}' };
    if (batch[0] === '101') return { status: 200, data: '{"code":500,"data":[]}' };
    return { status: 200, data: '{"code":200,"data":[{"userId":999,"rating":1,"ratedCount":1}]}' };
  });
  const result = await fetchWebsiteRatings(ids);
  assert.deepEqual(counts, [100,100,1]);
  assert.equal(result.size, 100);
  assert.equal(result.get('100'), null);
  assert.equal(result.has('101'), false);
  assert.equal(result.has('201'), false);
});

test('OJ looks up numeric UIDs with bounded concurrency and reads the public display score', async t => {
  let inflight = 0;
  let maxInflight = 0;
  const calls = [];
  t.mock.method(axios, 'get', async (url, options) => {
    const id = Number(url.replace('https://oj.cwnupaa.com/user/', ''));
    calls.push(id);
    assert.deepEqual(options.headers, { Accept: 'application/json' });
    assert.equal(options.validateStatus(404), true);
    assert.equal(options.validateStatus(503), false);
    inflight++;
    maxInflight = Math.max(inflight, maxInflight);
    await new Promise(done => setImmediate(done));
    inflight--;
    if (id === 5) return { status: 404, data: '{"error":{"name":"UserNotFoundError"}}' };
    if (id === 6) return { status: 404, data: '{"error":{"name":"NotFoundError"}}' };
    if (id === 7) throw new Error('network error');
    if (id === 8) return { status: 200, data: '<html>Login</html>' };
    const udoc = { _id: id === 9 ? 1 : id, rating: id === 1 ? 0 : 500, maxRating: 1300, internalRating: 1400 };
    return { status: 200, data: JSON.stringify({ udoc }) };
  });
  const result = await fetchOjRatings(['1','2','3','4','5','6','7','8','9','2','01','name','9007199254740993']);
  assert.deepEqual(result,new Map([['1',0],['2',500],['3',500],['4',500],['5',null]]));
  assert.equal(calls.length, 9);
  assert.ok(maxInflight > 1 && maxInflight <= 4);
});
