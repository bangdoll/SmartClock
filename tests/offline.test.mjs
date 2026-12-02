import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const worker = readFileSync(new URL('../sw.js', import.meta.url), 'utf8');
const origin = 'https://clock.example';
function browser(online) {
    const content = new Map([['/index.html', new Response('offline clock')], ['/', new Response('old clock')]]);
    const path = request => new URL(request.url || request, origin).pathname;
    const cache = {
        match: async req => content.get(path(req))?.clone(),
        put: async (req, res) => content.set(path(req), res.clone())
    };
    const listeners = {};
    runInNewContext(worker, {
        self: { location: new URL(origin), addEventListener: (type, cb) => { listeners[type] = cb; } },
        caches: { open: async () => cache, match: cache.match },
        URL, Request, Response, AbortSignal, console,
        fetch: async () => {
            if (!online) throw new TypeError('offline');
            return new Response('new clock');
        }
    });
    return (url, mode = 'navigate', method = 'GET') => {
        let result;
        listeners.fetch({ request: { url: new URL(url, origin).href, method, mode },
            respondWith: value => { result = value; }, waitUntil() {} });
        return result;
    };
}

test('opening the installed clock online returns the new HTML immediately', async () => {
    const response = await browser(true)('/');
    assert.equal(await response.text(), 'new clock');
});
test('an offline launch with a query opens the saved clock', async () => {
    const response = await browser(false)('/?from=home');
    assert.match(await response.text(), /clock/);
});
test('offline API calls and non-GET requests stay with the browser', () => {
    const request = browser(false);
    assert.equal(request('https://api.example/weather', 'cors'), undefined);
    assert.equal(request('/api', 'same-origin', 'POST'), undefined);
});
