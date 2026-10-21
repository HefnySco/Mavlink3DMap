"use strict";
// Bridge contract test - node --test. Automates the manual d89bcc0 check:
//   - REQUEST_DATA_STREAM sent to each vehicle on first contact (once)
//   - per-sysid routing of browser->vehicle frames
//   - multi-client websocket fan-out
// (SL-0056 / SL-PG-23). Real loopback sockets, no SITL.

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const dgram = require('dgram');
const net = require('net');
const WebSocket = require('ws');
const udp = require('../src/udpclient.js');
const wsBridge = require('../src/websocket.js');
const { mavlink20, MAVLink20Processor } = require('../src/mavlink.js');

const REQUEST_DATA_STREAM = 66;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort(type) {
    return new Promise((resolve) => {
        if (type === 'udp4') {
            const s = dgram.createSocket('udp4');
            s.bind(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
        } else {
            const s = net.createServer();
            s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
        }
    });
}

// a fake vehicle: its own UDP socket, MAVLink sysid, inbox of decoded msgs
function vehicle(sysid) {
    const proc = new MAVLink20Processor(null, sysid, 1);
    const parser = new MAVLink20Processor();
    const inbox = [];
    const sock = dgram.createSocket('udp4');
    sock.on('message', (m) => { for (const d of (parser.parseBuffer(m) || [])) inbox.push(d); });
    return {
        sysid, inbox, sock,
        bind: () => new Promise((r) => sock.bind(0, '127.0.0.1', r)),
        heartbeat: (port) => {
            const hb = new mavlink20.messages.heartbeat(2, 3, 0, 0, 4, 3);
            const buf = Buffer.from(hb.pack(proc));
            proc.seq = (proc.seq + 1) % 256;
            sock.send(buf, port, '127.0.0.1');
        },
        streamRequests: () => inbox.filter((d) => d._header && d._header.msgId === REQUEST_DATA_STREAM),
    };
}

// a browser->vehicle COMMAND_LONG-style frame: set_mode targets a sysid
function toVehicle(target) {
    const gcs = new MAVLink20Processor(null, 255, 190);
    const m = new mavlink20.messages.request_data_stream(target, 0, 0, 5, 1);
    return Buffer.from(m.pack(gcs));
}

const state = {};

test('bridge: stream request on first contact, per-sysid routing', async () => {
    state.udpPort = await freePort('udp4');
    udp.startServer('127.0.0.1', state.udpPort);
    await sleep(50);
    const v1 = vehicle(1), v2 = vehicle(2);
    state.vehicles = [v1, v2];
    await v1.bind(); await v2.bind();

    v1.heartbeat(state.udpPort);
    v2.heartbeat(state.udpPort);
    await sleep(200);

    // first contact -> exactly one REQUEST_DATA_STREAM per vehicle, aimed at it
    for (const v of [v1, v2]) {
        const reqs = v.streamRequests();
        assert.equal(reqs.length, 1, 'sysid ' + v.sysid + ' got ' + reqs.length);
        assert.equal(reqs[0].target_system, v.sysid);
        assert.equal(reqs[0].req_message_rate, 10);
        assert.equal(reqs[0].start_stop, 1);
        assert.equal(reqs[0]._header.srcSystem, 255);
        assert.equal(reqs[0]._header.srcComponent, 190);
    }

    // a repeat heartbeat is NOT first contact: no second request
    v1.heartbeat(state.udpPort);
    await sleep(150);
    assert.equal(v1.streamRequests().length, 1);

    // routing: a frame targeted at sysid 2 reaches only vehicle 2
    const before1 = v1.inbox.length, before2 = v2.inbox.length;
    udp.sendMessage(toVehicle(2));
    await sleep(150);
    assert.equal(v2.inbox.length, before2 + 1);
    assert.equal(v1.inbox.length, before1);

    // ... and at sysid 1 reaches only vehicle 1
    udp.sendMessage(toVehicle(1));
    await sleep(150);
    assert.equal(v1.inbox.length, before1 + 1);
    assert.equal(v2.inbox.length, before2 + 1);

    // an untargeted frame (target 0) is broadcast to every known peer
    udp.sendMessage(toVehicle(0));
    await sleep(150);
    assert.equal(v1.inbox.length, before1 + 2);
    assert.equal(v2.inbox.length, before2 + 2);
});

test('bridge: websocket fan-out to every client, survives a drop', async () => {
    const port = await freePort('tcp');
    wsBridge.connect('127.0.0.1', port);
    await sleep(100);
    const open = () => new Promise((res) => {
        const ws = new WebSocket('ws://127.0.0.1:' + port);
        const got = [];
        ws.on('message', (d, isBinary) => got.push({ data: Buffer.from(d), isBinary }));
        ws.on('open', () => res({ ws, got }));
    });
    const a = await open(), b = await open();
    await sleep(50);

    wsBridge.sendMessageBinary(Buffer.from([1, 2, 3]));
    await sleep(100);
    for (const c of [a, b]) {
        assert.equal(c.got.length, 1);
        assert.deepEqual([...c.got[0].data], [1, 2, 3]);
        assert.equal(c.got[0].isBinary, true);
    }

    // a second tab must not steal the feed: a closes, b keeps receiving
    a.ws.close();
    await sleep(100);
    wsBridge.sendMessageBinary(Buffer.from([9]));
    await sleep(100);
    assert.equal(b.got.length, 2);
    assert.equal(a.got.length, 1);

    // browser->bridge messages are forwarded to the hook
    const seen = [];
    wsBridge.onMessageReceived = (m) => seen.push(Buffer.from(m));
    b.ws.send(Buffer.from([7, 7]));
    await sleep(100);
    assert.equal(seen.length, 1);
    b.ws.close();
});

after(async () => {
    udp.stopServer();
    for (const v of state.vehicles || []) v.sock.close();
    await new Promise((r) => wsBridge.close(r));
});
