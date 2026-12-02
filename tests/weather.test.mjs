import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const module = html.slice(html.indexOf('// ===== WEATHER MODULE'), html.indexOf('// ===== NEWS MODULE'));
const now = Date.UTC(2026, 11, 2, 4);
function view(weather) {
    return runInNewContext(module + '\nweatherView(weather, now)', {
        DATA_MAX_AGE: {weather: 1800000}, now, weather
    });
}
test('Taipei scenes and conditions agree during both day and night', () => {
    for (const [code, scene] of [[0,'clear'], [2,'partly'], [3,'cloudy'], [45,'fog'],
            [57,'rain'], [66,'rain'], [77,'snow'], [82,'rain'], [85,'snow'], [99,'storm']]) {
        for (const day of [0, 1]) {
            const result = view({weather_code:code, isDay:day, observedAt:now});
            assert.equal(result.scene, scene);
            assert.equal(result.period, day ? 'day' : 'night');
            if (code === 0) assert.equal(result.icon, day ? '☀️' : '🌙');
        }
    }
});
test('an old, future, missing or legacy observation cannot imply current precipitation', () => {
    for (const observedAt of [undefined, now - 1800001, now + 60000]) {
        const result = view({weather_code:95, isDay:0, observedAt});
        assert.equal(result.scene, 'unknown');
        assert.equal(result.period, 'day');
        assert.equal(result.fresh, false);
    }
    assert.equal(view(null).scene, 'unknown');
    assert.equal(view({weather_code:112, observedAt:now}).scene, 'unknown');
});
