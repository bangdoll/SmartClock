import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import calendar from '../api/calendar.js';

const origin = 'https://ai-smart-clock.vercel.app';
const host = new URL(origin).host;
const scope = 'https://www.googleapis.com/auth/calendar.readonly';
const today = '/api/calendar?timeMin=2026-12-16T00%3A00%3A00Z&timeMax=2026-12-16T16%3A00%3A00Z';
const tokenUrl = 'https://oauth2.googleapis.com/token';

function cookiePairs(response) {
    return response.headers.get('Set-Cookie').map(value => value.split(';')[0]);
}

async function request(url, { method = 'GET', headers = {}, cookies = [] } = {}) {
    const response = {
        headers: new Map(),
        setHeader(name, value) { this.headers.set(name, value); },
        getHeader(name) { return this.headers.get(name); },
        status(status) { this.statusCode = status; return this; },
        json(body) { this.body = body; },
        end() {}
    };
    await calendar({ method, url, headers: { host, cookie: cookies.join('; '), ...headers } }, response);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    return response;
}

function fakeGoogle(t, handler) {
    t.mock.method(globalThis, 'fetch', async (input, options) => {
        const requestUrl = new URL(input);
        return handler(requestUrl, options);
    });
}

async function startLogin() {
    const response = await request('/api/calendar?action=start');
    assert.equal(response.statusCode, 303);
    const auth = new URL(response.headers.get('Location'));
    assert.equal(auth.origin, 'https://accounts.google.com');
    assert.equal(auth.searchParams.get('access_type'), 'offline');
    assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
    const state = auth.searchParams.get('state');
    const callback = '/api/calendar?action=callback&code=test-auth-code&state=' + state;
    return { callback, cookies: cookiePairs(response), challenge: auth.searchParams.get('code_challenge') };
}

const previousEnv = Object.fromEntries(['GOOGLE_CALENDAR_CLIENT_SECRET', 'CALENDAR_SESSION_KEY', 'CALENDAR_ORIGIN']
    .map(name => [name, process.env[name]]));
process.env.GOOGLE_CALENDAR_CLIENT_SECRET = 'test-only';
process.env.CALENDAR_SESSION_KEY = Buffer.alloc(32, 17).toString('base64url');
process.env.CALENDAR_ORIGIN = origin;
test.after(() => {
    for (const [name, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
});

test('one consent survives reloads, access-token expiry, and a Google 401 without another login', async t => {
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-16T01:00:00Z') });
    const event = {
        summary: '今日課程', start: { dateTime: '2026-12-16T02:00:00Z' }, end: { dateTime: '2026-12-16T04:00:00Z' }
    };
    let authorization;
    let refreshes = 0;
    let rejectCachedAccess = false;
    fakeGoogle(t, (url, options) => {
        if (url.href === tokenUrl) {
            const grant = options.body.get('grant_type');
            if (grant === 'authorization_code') {
                const challenge = createHash('sha256').update(options.body.get('code_verifier')).digest('base64url');
                assert.equal(challenge, authorization.challenge);
                assert.equal(options.body.get('redirect_uri'), origin + '/api/calendar?action=callback');
                return Response.json({ access_token: 'first-access', expires_in: 3600, refresh_token: 'private-refresh', scope });
            }
            assert.equal(grant, 'refresh_token');
            assert.equal(options.body.get('refresh_token'), 'private-refresh');
            refreshes++;
            return Response.json({ access_token: 'refreshed-' + refreshes, expires_in: 3600 });
        }
        assert.equal(url.pathname, '/calendar/v3/calendars/primary/events');
        if (rejectCachedAccess && options.headers.Authorization === 'Bearer refreshed-1') {
            return Response.json({}, { status: 401 });
        }
        assert.equal(options.headers.Authorization, 'Bearer ' + (refreshes ? 'refreshed-' + refreshes : 'first-access'));
        return Response.json({ items: [event] });
    });

    authorization = await startLogin();
    const callback = await request(authorization.callback, authorization);
    assert.equal(callback.headers.get('Location'), '/?calendar=connected');
    for (const value of callback.headers.get('Set-Cookie')) {
        assert.match(value, /HttpOnly; Secure; SameSite=Lax/);
        assert.doesNotMatch(value, /private-refresh|first-access/);
    }
    const [, session, access] = cookiePairs(callback);
    const beforeExpiry = await request(today, { cookies: [session, access] });
    assert.equal(beforeExpiry.statusCode, 200);
    assert.equal(beforeExpiry.body.events[0].title, '今日課程');
    assert.equal(refreshes, 0);

    t.mock.timers.tick(3600000);
    const afterExpiry = await request(today, { cookies: [session, access] });
    assert.equal(afterExpiry.statusCode, 200);
    assert.equal(afterExpiry.body.connection, beforeExpiry.body.connection);
    assert.equal(refreshes, 1);
    const [refreshedAccess] = cookiePairs(afterExpiry);

    rejectCachedAccess = true;
    const afterRejection = await request(today, { cookies: [session, refreshedAccess] });
    assert.equal(afterRejection.statusCode, 200);
    assert.equal(refreshes, 2);

    const blockedLogout = await request('/api/calendar?action=logout', {
        method: 'POST', headers: {origin: 'https://example.com'}, cookies: [session]
    });
    assert.equal(blockedLogout.statusCode, 403);
    const logout = await request('/api/calendar?action=logout', { method: 'POST', headers: { origin } });
    assert.equal(logout.statusCode, 204);
    assert.ok(logout.headers.get('Set-Cookie').every(value => value.includes('Max-Age=0')));
    const afterLogout = await request(today, { cookies: cookiePairs(afterRejection) });
    assert.equal(afterLogout.statusCode, 401);
    assert.deepEqual(afterLogout.body, { error: 'disconnected' });
});

test('a revoked refresh grant asks for consent again while a transient upstream error does not', async t => {
    let tokenFailure = '';
    fakeGoogle(t, (_url, options) => {
        if (options.body.get('grant_type') === 'authorization_code') {
            return Response.json({ access_token: 'first-access', expires_in: 3600, refresh_token: 'private-refresh', scope });
        }
        return Response.json({ error: tokenFailure }, { status: tokenFailure === 'invalid_grant' ? 400 : 503 });
    });
    const auth = await startLogin();
    const callback = await request(auth.callback, auth);
    const [, session] = cookiePairs(callback);
    const result = await request(today, { cookies: [session] });
    assert.equal(result.statusCode, 503);
    assert.deepEqual(result.body, { error: 'sync_unavailable' });
    tokenFailure = 'invalid_grant';
    const expired = await request(today, { cookies: [session] });
    assert.equal(expired.statusCode, 401);
    assert.deepEqual(expired.body, { error: 'reauthorize' });
});

test('OAuth rejects a callback with missing or mismatched state before exchanging its code', async t => {
    let calls = 0;
    fakeGoogle(t, () => { calls++; return Response.json({}); });
    const auth = await startLogin();
    const noCookie = await request(auth.callback);
    const otherState = await request('/api/calendar?action=callback&code=test-auth-code&state=wrong', auth);
    for (const result of [noCookie, otherState]) {
        assert.equal(result.headers.get('Location'), '/?calendar=failed');
        assert.equal(result.headers.has('Set-Cookie'), false);
    }
    assert.equal(calls, 0);
});
