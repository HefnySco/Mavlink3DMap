// WorldClient contract test - node --test. Replays a recorded
// de.worldstream/1 session (hello + ticks, fixtures/worldstream_session.json,
// recorded from the sim's forest_dusk world via world_stream.hello_frame /
// tick_frame) through the real WorldClient and proves the viewer parses it
// and that entities leave their start position (SL-0056 / SL-PG-23).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { WorldClient } from '../src/js/world/world_client.js';

const FRAMES = JSON.parse(readFileSync(
    fileURLToPath(new URL('./fixtures/worldstream_session.json', import.meta.url)), 'utf8'));

const M_PER_DEG_LAT = 111320;

// fake WebSocket: delivers every recorded frame as a raw string after open
class FakeWS {
    static OPEN = 1;
    constructor() {
        this.readyState = 1;
        queueMicrotask(() => {
            this.onopen?.();
            for (const f of FRAMES) this.onmessage?.({ data: JSON.stringify(f) });
            // an unknown frame type must be ignored, not break the stream
            this.onmessage?.({ data: JSON.stringify({ t: 'future_frame', x: 1 }) });
            this.onmessage?.({ data: 'not json' });
        });
    }
    send() {}
    close() { this.readyState = 3; }
}

function replay() {
    globalThis.WebSocket = FakeWS;
    const c = new WorldClient('ws://fake');
    const ticks = [];
    let hello = null;
    c.fn_onHello = (m) => { hello = m; };
    c.fn_onTick = (m) => ticks.push(m);
    c.fn_connect();
    return new Promise((res) => setTimeout(() => {
        c.fn_disconnect();
        res({ c, hello, ticks });
    }, 20));
}

const metresFrom = (origin, e) => Math.hypot(
    (e.lat - origin[0]) * M_PER_DEG_LAT,
    (e.lng - origin[1]) * M_PER_DEG_LAT * Math.cos(origin[0] * Math.PI / 180));

test('recorded hello is parsed and schema-checked', async () => {
    const { hello } = await replay();
    assert.equal(hello.schema, 'de.worldstream/1');
    assert.equal(hello.origin.length, 2);
    assert.ok(hello.entities.length > 0);
    assert.ok(hello.units.length > 0);
});

test('every recorded tick is delivered, unknown frames ignored', async () => {
    const { ticks } = await replay();
    assert.equal(ticks.length, FRAMES.filter((f) => f.t === 'tick').length);
    assert.ok(ticks.some((t) => t.overlay));
});

test('moving entities leave their start position over the recording', async () => {
    const { c, hello, ticks } = await replay();
    const first = new Map(ticks[0].entities.map((e) => [e.id, e]));
    const moved = [];
    for (const e of c.m_entities.values()) {
        const d = metresFrom([first.get(e.id).lat, first.get(e.id).lng], e);
        if (d > 1) moved.push(e.id);
        assert.ok(Number.isFinite(e.lat) && Number.isFinite(e.lng));
        // entities stay within a sane distance of the world origin
        assert.ok(metresFrom(hello.origin, e) < 5000);
    }
    assert.ok(moved.length >= 1, 'no entity moved from its first tick');
    assert.ok(c.m_t_s > ticks[0].t_s, 'stream time advances');
});
