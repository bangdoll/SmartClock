const { createHash, createCipheriv, createDecipheriv, hkdfSync, randomBytes, timingSafeEqual } = require('node:crypto');

const scope = 'https://www.googleapis.com/auth/calendar.events.owned.readonly';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const sessionCookie = '__Host-smart-clock-calendar';
const accessCookie = '__Host-smart-clock-calendar-access';
const stateCookie = '__Host-smart-clock-calendar-state';
const sessionSeconds = 365 * 24 * 60 * 60;

function clockConfig() {
    const origin = new URL(process.env.CALENDAR_ORIGIN || 'https://ai-smart-clock.vercel.app').origin;
    const clientSecret = process.env.GOOGLE_CALENDAR_CLIENT_SECRET || '';
    const sessionKey = process.env.CALENDAR_SESSION_KEY
        ? Buffer.from(process.env.CALENDAR_SESSION_KEY, 'base64url')
        : Buffer.from(hkdfSync('sha256', clientSecret, origin, 'Smart Clock calendar session', 32));
    return {
        origin,
        redirectUri: new URL('/api/calendar?action=callback', origin).href,
        clientId: process.env.GOOGLE_CALENDAR_CLIENT_ID ||
            '275272258544-2pt4immtafkm66ahncd8b7bcdrj97l9u.apps.googleusercontent.com',
        clientSecret,
        sessionKey
    };
}

function seal(name, value, key) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(name));
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]).toString('base64url');
}

function readCookie(req, name, key) {
    const entry = (req.headers.cookie || '').split(';').map(part => part.trim())
        .find(part => part.startsWith(name + '='));
    if (!entry) return null;
    try {
        const data = Buffer.from(entry.slice(name.length + 1), 'base64url');
        const cipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
        cipher.setAAD(Buffer.from(name));
        cipher.setAuthTag(data.subarray(12, 28));
        const value = JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8'));
        return value.expiresAt > Date.now() ? value : null;
    } catch {
        return null;
    }
}

function setCookie(res, name, value, seconds, key) {
    const sealed = seconds ? seal(name, { ...value, expiresAt: Date.now() + seconds * 1000 }, key) : '';
    const cookies = [].concat(res.getHeader('Set-Cookie') || []);
    res.setHeader('Set-Cookie', cookies.concat(
        name + '=' + sealed + '; Max-Age=' + seconds + '; Path=/; HttpOnly; Secure; SameSite=Lax'
    ));
}

function redirect(res, destination) {
    res.setHeader('Location', destination);
    return res.status(303).end();
}

function startAuthorization(res, config) {
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    setCookie(res, stateCookie, { state, verifier }, 600, config.sessionKey);
    const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    auth.search = new URLSearchParams({
        client_id: config.clientId,
        redirect_uri: config.redirectUri,
        response_type: 'code',
        scope,
        state,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        access_type: 'offline',
        prompt: 'consent'
    });
    return redirect(res, auth.href);
}

async function exchangeToken(config, params) {
    const response = await fetch(tokenEndpoint, {
        method: 'POST',
        body: new URLSearchParams({
            client_id: config.clientId, client_secret: config.clientSecret, ...params
        }),
        signal: AbortSignal.timeout(4500)
    });
    const data = await response.json();
    if (!response.ok) {
        if (data.error === 'invalid_grant') return null;
        throw new Error('Google token service unavailable');
    }
    if (!data.access_token || !(data.expires_in > 0)) throw new Error('Invalid Google token response');
    return data;
}

function rememberAccess(res, config, session, tokens) {
    // Bind this cookie to the login session so an in-flight sync cannot undo a logout.
    const seconds = Math.max(1, Math.floor(tokens.expires_in) - 60);
    setCookie(res, accessCookie, { id: session.id, token: tokens.access_token }, seconds, config.sessionKey);
}

async function finishAuthorization(req, res, url, config) {
    const pending = readCookie(req, stateCookie, config.sessionKey);
    const state = Buffer.from(url.searchParams.get('state') || '');
    const expected = Buffer.from(pending?.state || '');
    if (!pending || state.length !== expected.length || !timingSafeEqual(state, expected)) {
        return redirect(res, '/?calendar=failed');
    }
    setCookie(res, stateCookie, null, 0, config.sessionKey);
    const code = url.searchParams.get('code');
    if (!code || url.searchParams.has('error')) return redirect(res, '/?calendar=failed');
    try {
        const tokens = await exchangeToken(config, {
            grant_type: 'authorization_code', code, redirect_uri: config.redirectUri,
            code_verifier: pending.verifier
        });
        if (!tokens?.refresh_token || !tokens.scope?.split(' ').includes(scope)) {
            return redirect(res, '/?calendar=failed');
        }
        const session = { id: randomBytes(16).toString('hex'), refreshToken: tokens.refresh_token };
        setCookie(res, sessionCookie, session, sessionSeconds, config.sessionKey);
        rememberAccess(res, config, session, tokens);
        return redirect(res, '/?calendar=connected');
    } catch {
        return redirect(res, '/?calendar=failed');
    }
}

function googleEvents(token, params) {
    const url = new URL('https://www.googleapis.com/calendar/v3/calendars/primary/events');
    url.search = params;
    return fetch(url, {
        headers: { Authorization: 'Bearer ' + token },
        signal: AbortSignal.timeout(4500)
    });
}

async function syncEvents(req, res, url, config) {
    const session = readCookie(req, sessionCookie, config.sessionKey);
    if (!session) return res.status(401).json({ error: 'disconnected' });

    const start = Date.parse(url.searchParams.get('timeMin'));
    const end = Date.parse(url.searchParams.get('timeMax'));
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 25 * 3600000) {
        return res.status(400).json({ error: 'invalid_range' });
    }
    const params = new URLSearchParams({
        timeMin: new Date(start).toISOString(), timeMax: new Date(end).toISOString(),
        singleEvents: 'true', orderBy: 'startTime', maxResults: '5',
        fields: 'items(status,summary,location,start,end)'
    });

    const access = readCookie(req, accessCookie, config.sessionKey);
    let response = access?.id === session.id ? await googleEvents(access.token, params) : null;
    if (!response || response.status === 401) {
        const tokens = await exchangeToken(config, { grant_type: 'refresh_token', refresh_token: session.refreshToken });
        if (!tokens) return res.status(401).json({ error: 'reauthorize' });
        response = await googleEvents(tokens.access_token, params);
        if (response.status === 401) return res.status(401).json({ error: 'reauthorize' });
        if (response.ok) rememberAccess(res, config, session, tokens);
    }
    if (!response.ok) return res.status(502).json({ error: 'sync_unavailable' });
    const data = await response.json();
    if (data.items !== undefined && !Array.isArray(data.items)) throw new Error('Invalid Calendar response');
    const events = (data.items || []).filter(event => event.status !== 'cancelled').map(event => ({
        title: event.summary || '(無標題)', location: event.location || '',
        startTime: event.start?.dateTime || event.start?.date,
        endTime: event.end?.dateTime || event.end?.date, isAllDay: !event.start?.dateTime
    }));
    return res.status(200).json({ connection: session.id, events });
}

module.exports = async function calendar(req, res) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
        const config = clockConfig();
        const url = new URL(req.url, config.origin);
        const action = url.searchParams.get('action');
        if (action === 'logout') {
            if (req.method !== 'POST') return res.status(405).end();
            const origin = req.headers.origin;
            if (origin !== config.origin && origin !== 'https://' + req.headers.host) return res.status(403).end();
            for (const name of [sessionCookie, accessCookie, stateCookie]) {
                setCookie(res, name, null, 0, config.sessionKey);
            }
            return res.status(204).end();
        }
        if (req.method !== 'GET') return res.status(405).end();
        if (!config.clientSecret || config.sessionKey.length !== 32) {
            return res.status(503).json({ error: 'not_configured' });
        }
        if (action === 'start') {
            if (req.headers.host !== new URL(config.origin).host) {
                return redirect(res, new URL('/api/calendar?action=start', config.origin).href);
            }
            return startAuthorization(res, config);
        }
        if (action === 'callback') return await finishAuthorization(req, res, url, config);
        return await syncEvents(req, res, url, config);
    } catch {
        return res.status(503).json({ error: 'sync_unavailable' });
    }
};
