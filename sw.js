const CACHE_NAME = 'smart-clock-v2.3.0';
const SHELL_FILES = [
    '/weather-scene.css', '/assets/taipei-skyline.webp',
    '/index.html', '/manifest.json', '/icon-192.png', '/icon-512.png',
    '/apple-touch-icon.png', '/favicon-32x32.png', '/favicon-16x16.png'
];

self.addEventListener('install', event => {
    event.waitUntil((async () => {
        const cache = await caches.open(CACHE_NAME);
        await cache.addAll(SHELL_FILES.map(path => new Request(path, { cache: 'reload' })));
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', event => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.filter(key => key.startsWith('smart-clock-') && key !== CACHE_NAME)
            .map(key => caches.delete(key)));
        await self.clients.claim();
    })());
});

async function openClock(event) {
    let response;
    try {
        response = await fetch(event.request, { cache: 'no-cache', signal: AbortSignal.timeout(4000) });
        if (response.ok && !response.redirected && response.headers.get('Content-Type')?.includes('text/html')) {
            const copy = response.clone();
            event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.put('/index.html', copy)));
        }
        if (response.status < 500) return response;
    } catch {
        // Offline or the network timed out. Use the last successful app page.
    }
    const cache = await caches.open(CACHE_NAME);
    return (await cache.match('/index.html')) || response || Response.error();
}

self.addEventListener('fetch', event => {
    const request = event.request;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin) return;

    if (request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html')) {
        event.respondWith(openClock(event));
    } else if (SHELL_FILES.includes(url.pathname) && !url.search) {
        event.respondWith(caches.open(CACHE_NAME).then(async cache =>
            (await cache.match(request)) || fetch(request)));
    }
});
