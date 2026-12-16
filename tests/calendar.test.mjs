import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';

const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const calendar = page.split('// ===== GOOGLE CALENDAR MODULE =====')[1].split('// ===== CARD CAROUSEL =====')[0];
const day = new Date(2026, 11, 2, 9).getTime();
const hour = 3600000;
const meeting = { title: '課程測試', startTime: new Date(day).toISOString(), endTime: new Date(day + hour).toISOString() };

function browser({ updated = day, online = false, legacy = false, events = [meeting], fetch } = {}) {
    let now = day;
    const storage = new Map(Object.entries({
        ...(legacy ? { google_access_token: 'test-only', google_token_expires_at: '0' } : { google_calendar_connection: 'test-session' }),
        last_update_calendar: String(updated),
        google_calendar_events: JSON.stringify(legacy ? events : { connection: 'test-session', updated, events })
    }));
    const nodes = new Map();
    const element = () => ({ text: '', get textContent() { return this.text; },
        set textContent(value) { this.text = value; this.html = ''; }, get innerHTML() { return this.html || this.textContent; },
        set innerHTML(value) { this.html = value; }, classList: { add() {}, remove() {}, toggle() {} } });
    const get = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
    const sandbox = createContext({
        Date: class extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } },
        localStorage: { getItem: k => storage.get(k) ?? null, setItem: (k,v) => storage.set(k,String(v)), removeItem: k => storage.delete(k) },
        window: { location: { href: 'https://ai-smart-clock.vercel.app/' }, history: { replaceState() {} } },
        navigator: { onLine: online },
        document: { createElement: element, getElementById: get, head: { append() {}, appendChild() {} } },
        setTimeout() {}, URL, URLSearchParams, AbortSignal, fetch, console: {log() {}, error() {}},
        getLastUpdateTime: () => Number(storage.get('last_update_calendar') || 0),
        setLastUpdateTime: () => storage.set('last_update_calendar', String(now))
    });
    const run = code => runInContext(code, sandbox);
    run(calendar);
    return { run, storage, sandbox, get, setTime: t => { now=t; },
        display: () => [get('calendarStatus').textContent, get('calendarEvents').innerHTML].join(' ') };
}

test('offline startup restores same-day legacy events without the Google SDK', () => {
    const app = browser({legacy:true}); app.run('initGoogleAuth()');
    assert.equal(app.storage.has('google_access_token'), false);
    assert.match(app.display(), /課程測試/);
    assert.match(app.display(), /離線/);
});
test('a previous-day cache cannot be presented under today’s date', () => {
    const app = browser({updated: day-24*hour}); app.run('initGoogleAuth()');
    assert.doesNotMatch(app.display(), /課程測試|今日無行程/);
    assert.match(app.display(), /尚未|未取得/);
});

test('a running clock hides ended meetings and rolls over while offline', () => {
    const app = browser(); app.run('initGoogleAuth()');
    app.setTime(day + hour); app.run('refreshCalendarMinute(new Date())');
    assert.doesNotMatch(app.display(), /課程測試/);
    app.setTime(day + 24*hour); app.run('refreshCalendarMinute(new Date())');
    assert.equal(app.get('calendarDate').textContent, '12月3日 行程');
    assert.match(app.display(), /尚未取得今天的行程/);
});

test('all-day events survive until local midnight', () => {
    const app = browser({events:[{ title:'全天課程', isAllDay:true, startTime:'2026-12-02', endTime:'2026-12-03' }]});
    app.run('initGoogleAuth()'); app.setTime(new Date(2026,11,2,23,59).getTime());
    app.run('refreshCalendarMinute(new Date())');
    assert.match(app.display(), /全天課程/);
    app.setTime(new Date(2026,11,3,0,0).getTime()); app.run('refreshCalendarMinute(new Date())');
    assert.doesNotMatch(app.display(), /全天課程/);
});

test('a temporary network failure keeps the last successful list and time', async () => {
    const app=browser({fetch:async()=>{throw new Error('offline');}});
    app.run('initGoogleAuth()');app.sandbox.navigator.onLine=true;
    await app.run('fetchCalendarEvents()');
    assert.match(app.display(), /暫時無法同步/);
    assert.match(app.display(), /課程測試/);
    assert.equal(app.storage.get('last_update_calendar'), String(day));
});

test('reconnecting fetches the primary calendar once and renders its new events', async () => {
    let calls=0, finish;
    const app=browser({fetch:url=>{
        calls++;assert.match(url,/^\/api\/calendar\?/);
        const query=new URL(url, 'https://ai-smart-clock.vercel.app').searchParams;
        assert.equal(new Date(query.get('timeMax')).getTime(), new Date(2026,11,3).getTime());
        return new Promise(resolve=>{finish=resolve;});
    }});
    app.run('initGoogleAuth()');app.sandbox.navigator.onLine=true;
    const first=app.run('fetchCalendarEvents()'); await app.run('fetchCalendarEvents()');
    finish({ok:true,json:async()=>({connection:'test-session',events:[{...meeting, title:'同步後的課程'}]})});
    await first;
    assert.equal(calls,1);assert.match(app.display(),/同步後的課程/);assert.doesNotMatch(app.display(),/課程測試/);
});
test('a revoked Google grant prompts reconnect and preserves today’s snapshot', async () => {
    const app=browser({fetch:async()=>({status:401,ok:false,json:async()=>({error:'reauthorize'})})});app.run('initGoogleAuth()');
    app.sandbox.navigator.onLine=true;await app.run('fetchCalendarEvents()');
    assert.match(app.display(),/請重新連結 Google 行事曆/);assert.match(app.display(),/課程測試/);
    assert.equal(app.get('calendarAuthBtn').textContent,'重新連結 Google');
});
test('signing out clears events and an old request cannot restore them', async () => {
    let finish;
    const app=browser({fetch:(url, options)=>options.method === 'POST'
        ? Promise.resolve({ok:true}) : new Promise(resolve=>{finish=resolve;})});
    app.run('initGoogleAuth()');app.sandbox.navigator.onLine=true;
    const pending=app.run('fetchCalendarEvents()');await app.run('signOutCalendar()');
    finish({ok:true,json:async()=>({connection:'test-session',events:[]})});await pending;
    assert.equal(app.storage.has('google_calendar_events'), false);
    assert.equal(app.storage.has('google_access_token'), false);
    assert.match(app.display(),/請先登入/);
});
