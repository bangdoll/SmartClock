import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../api/taipei-sky.js', import.meta.url), 'utf8');
async function responseFor(records) {
    const module = {exports: {}};
    const res = {setHeader() {}, status(code) { this.code = code; return this; }, json(value) { this.value = value; }};
    runInNewContext(source, {module, AbortSignal, fetch: async () => ({ok: true, json: async () => records})});
    await module.exports({}, res);
    return res;
}

test('station endpoint returns the Zhongshan photo with Taipei publication time', async () => {
    const result = await responseFor([{Site_Pic: "AirSitePic/20261202/011-202612020940.jpg AirSitePic/20261202/012-202612020950.jpg"}]);
    assert.equal(result.code, 200);
    assert.equal(result.value.url, 'https://airtw.moenv.gov.tw/AirSitePic/20261202/012-202612020950.jpg');
    assert.equal(result.value.publishedAt, Date.parse('2026-12-02T01:50:00Z'));
});
test('station endpoint reports an unavailable camera for incomplete or changed galleries', async () => {
    for (const gallery of [null, [], [{Site_Pic: 'AirSitePic/20261202/015-202612020950.jpg'}]]) {
        assert.equal((await responseFor(gallery)).code, 503);
    }
});
