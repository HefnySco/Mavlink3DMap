/* node frontend/tools/physics_selftest.mjs
 *
 * P5-16 gate: pure Node, no browser, no GPU. Exit code 0 = all pass.
 */
import {
    PhysicsWorld, G_MPS2, AIR_RHO, DEFAULT_DT, fn_windVector
} from '../src/js/physics/de_physics.js';

let failed = 0;
function check(name, ok, detail) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  ${detail}`);
    if (!ok) failed++;
}

function drop(opts, spec, pos, vel, tmax = 400) {
    const w = new PhysicsWorld(opts.world || {});
    for (const b of (opts.buildings || [])) w.fn_addBuilding(b);
    for (const c of (opts.canopies || [])) w.fn_addCanopy(c);
    w.fn_spawnPayload({ id: 'p1', unit: 'u1', spec, pos, vel });
    let landed = null;
    while (!landed && w.t_s < tmax) {
        const ev = w.fn_advanceTo(w.t_s + 0.25);
        landed = ev.find(e => e.kind === 'payload_landed') || null;
    }
    return { w, landed };
}

const ZERO = { x: 0, y: 0, z: 0 };
const NO_DRAG = { mass_kg: 1, shape: 'sphere', size_m: 0.2, cd: 0, area_m2: 0 };

// 1. no drag, 40 m drop: t = sqrt(2h/g) within 0.5 %
{
    const r = 0.1, h = 40;
    const { landed } = drop({}, NO_DRAG, { x: 0, y: h + r, z: 0 }, ZERO);
    const ref = Math.sqrt(2 * h / G_MPS2);
    const err = Math.abs(landed.fall_s - ref) / ref;
    check('free fall 40 m', err < 0.005,
        `fall_s=${landed.fall_s.toFixed(4)} ref=${ref.toFixed(4)} err=${(err * 100).toFixed(3)}%`);
}

// 2. drag only: terminal velocity sqrt(2mg/(rho Cd A)) within 1 %
{
    const spec = { mass_kg: 1, shape: 'sphere', size_m: 0.2, cd: 0.47 };
    const A = Math.PI * 0.1 * 0.1;
    const vt = Math.sqrt(2 * 1 * G_MPS2 / (AIR_RHO * 0.47 * A));
    const w = new PhysicsWorld({});
    const rec = w.fn_spawnPayload({
        id: 'p1', unit: 'u1', spec, pos: { x: 0, y: 5000, z: 0 }, vel: ZERO
    });
    w.fn_advanceTo(40);
    const v = -rec.body.velocity.y;
    const err = Math.abs(v - vt) / vt;
    check('terminal velocity', err < 0.01,
        `v=${v.toFixed(3)} vt=${vt.toFixed(3)} err=${(err * 100).toFixed(3)}%`);
}

// 3. constant crosswind drift vs a step-integrated reference
{
    const wind = { speed_mps: 6, dir_deg: 270, gust_mps: 0 };      // from west
    const spec = { mass_kg: 0.5, shape: 'sphere', size_m: 0.15, cd: 0.47 };
    const h = 30, r = 0.075;
    const { landed } = drop({ world: { wind } }, spec,
        { x: 0, y: h + r, z: 0 }, { x: 5, y: 0, z: 0 });
    const wv = fn_windVector(wind);
    const A = Math.PI * r * r;
    let x = 0, z = 0, y = h, vx = 5, vy = 0, vz = 0, t = 0;
    const dt = DEFAULT_DT;
    while (y > 0) {
        const rx = vx - wv.x, ry = vy, rz = vz - wv.z;
        const sp = Math.hypot(rx, ry, rz);
        const k = -0.5 * AIR_RHO * 0.47 * A * sp / 0.5;
        vx += k * rx * dt; vy += (-G_MPS2 + k * ry) * dt; vz += k * rz * dt;
        x += vx * dt; y += vy * dt; z += vz * dt; t += dt;
    }
    const dRef = Math.hypot(x - 0, z - 0);
    const d = Math.hypot(landed.impact.x - landed.release.x, landed.impact.z - landed.release.z);
    const err = Math.abs(dRef - d) / dRef;
    check('crosswind drift', err < 0.02,
        `ref=${dRef.toFixed(2)} m got=${d.toFixed(2)} m err=${(err * 100).toFixed(2)}% fall_s=${landed.fall_s.toFixed(3)} refT=${t.toFixed(3)}`);
}

// 4. determinism: same inputs twice -> bit-identical landing point
{
    const wind = { speed_mps: 4, dir_deg: 45, gust_mps: 1.5 };
    const spec = { mass_kg: 1, shape: 'box', size_m: 0.3 };
    const run = () => drop({ world: { wind, seed: 7 } }, spec,
        { x: 1, y: 25, z: -2 }, { x: 3, y: 0, z: 1 }).landed;
    const a = run(), b = run();
    const same = a.x === b.x && a.y === b.y && a.z === b.z && a.fall_s === b.fall_s;
    check('determinism', same, `a=(${a.x},${a.z}) b=(${b.x},${b.z})`);
}

// 5. a box onto a building roof -> hit: <id> at roof height
{
    const ring = [[-5, -5], [-5, 5], [5, 5], [5, -5]];
    const roof = 4;
    const { landed } = drop(
        { buildings: [{ id: 'hut_1', ring, base_m: 0, height_m: roof }] },
        { mass_kg: 1, shape: 'box', size_m: 0.3, cd: 1.05 },
        { x: 0, y: 20, z: 0 }, ZERO);
    check('roof hit', landed.hit === 'hut_1' && Math.abs(landed.y - (roof + 0.15)) < 0.1,
        `hit=${landed.hit} y=${landed.y.toFixed(3)} impact=${landed.impact_mps.toFixed(2)}`);
}

// 5b. concave footprint (L shape) still gets a roof
{
    const ring = [[0, 0], [0, 10], [4, 10], [4, 4], [10, 4], [10, 0]];
    const { landed } = drop(
        { buildings: [{ id: 'L', ring, base_m: 0, height_m: 6 }] },
        { mass_kg: 1, shape: 'sphere', size_m: 0.2 },
        { x: 8, y: 20, z: 2 }, ZERO);
    check('concave roof', landed.hit === 'L', `hit=${landed.hit} y=${landed.y.toFixed(3)}`);
}

// 6. canopy hang rate over 1000 seeds within 3 sigma of p_hang
{
    const ring = [[-20, -20], [-20, 20], [20, 20], [20, -20]];
    const canopy = { id: 'c1', ring, base_m: 4, height_m: 10, gap_fraction: 0.6 };
    const pHang = 1 - Math.pow(0.6, 6 / 3);
    const N = 1000;
    let hung = 0;
    for (let s = 0; s < N; s++) {
        const w = new PhysicsWorld({ seed: s });
        w.fn_addCanopy(canopy);
        w.fn_spawnPayload({
            id: 'p1', unit: 'u1',
            spec: { mass_kg: 1, shape: 'sphere', size_m: 0.2 },
            pos: { x: 0, y: 15, z: 0 }, vel: ZERO
        });
        const ev = w.fn_advanceTo(1.5);
        if (ev.some(e => e.kind === 'payload_landed' && e.hit === 'canopy:c1')) hung++;
    }
    const sigma = Math.sqrt(N * pHang * (1 - pHang));
    check('canopy hang rate', Math.abs(hung - N * pHang) <= 3 * sigma,
        `hung=${hung}/${N} expect=${(N * pHang).toFixed(0)} 3sigma=${(3 * sigma).toFixed(1)}`);
}

// 7. vehicle proxy vs hut: collision raised once; clear of it -> none
{
    const ring = [[-5, -5], [-5, 5], [5, 5], [5, -5]];
    const w = new PhysicsWorld({});
    w.fn_addBuilding({ id: 'hut_1', ring, base_m: 0, height_m: 4 });
    w.fn_setVehicle('a', { x: 0, y: 3, z: 0 }, 0.5);
    w.fn_setVehicle('a', { x: 1, y: 3, z: 0 }, 0.5);
    w.fn_setVehicle('b', { x: 0, y: 8, z: 0 }, 0.5);
    const ev = w.fn_advanceTo(0.1).filter(e => e.kind === 'collision');
    check('vehicle collision proxy', ev.length === 1 && ev[0].unit === 'a' && ev[0].with === 'hut_1',
        `events=${JSON.stringify(ev)}`);
}

// 8. clock chunking independence: 1 call vs many small calls
{
    const spec = { mass_kg: 1, shape: 'sphere', size_m: 0.2, cd: 0.47 };
    const mk = () => {
        const w = new PhysicsWorld({ wind: { speed_mps: 3, dir_deg: 10, gust_mps: 1 }, seed: 2 });
        w.fn_spawnPayload({ id: 'p', unit: 'u', spec, pos: { x: 0, y: 40, z: 0 }, vel: ZERO });
        return w;
    };
    const a = mk(), b = mk();
    a.fn_advanceTo(2.0);
    for (let t = 0.013; t < 2.0; t += 0.013) b.fn_advanceTo(t);
    b.fn_advanceTo(2.0);
    const pa = a.m_payloads[0].body.position, pb = b.m_payloads[0].body.position;
    check('chunking independent', pa.x === pb.x && pa.y === pb.y && pa.z === pb.z,
        `a=${pa.y} b=${pb.y}`);
}

// 9. D2: frame rate does not move the fall time. Drive the world the
//    way DePhysicsRig does - 10 Hz stream ticks advance to tick t_s, each
//    rendered frame advances to tick t_s + min(0.1, time since tick) -
//    at 60 fps and at a throttled 5 fps; fall_s must agree within 1 %.
{
    const spec = { mass_kg: 1, shape: 'sphere', size_m: 0.2, cd: 0.47 };
    const fly = (fps) => {
        const w = new PhysicsWorld({ wind: { speed_mps: 6, dir_deg: 270, gust_mps: 1 }, seed: 1 });
        w.fn_spawnPayload({ id: 'p', unit: 'u', spec, pos: { x: 0, y: 30.1, z: 0 }, vel: ZERO });
        const frameDt = 1 / fps;
        let tick = 0, nextFrame = 0, landed = null;
        for (let wall = 0; wall < 30 && !landed; wall = +(wall + 0.001).toFixed(3)) {
            let ev = [];
            if (wall + 1e-9 >= tick + 0.1) { tick = +(tick + 0.1).toFixed(3); ev = w.fn_advanceTo(tick); }
            if (wall + 1e-9 >= nextFrame) {
                nextFrame += frameDt;
                ev = ev.concat(w.fn_advanceTo(tick + Math.min(0.1, wall - tick)));
            }
            landed = ev.find(e => e.kind === 'payload_landed') || null;
        }
        return landed;
    };
    const a = fly(60), b = fly(5);
    const err = Math.abs(a.fall_s - b.fall_s) / a.fall_s;
    check('frame-rate independent (60 vs 5 fps)', err < 0.01,
        `60fps fall_s=${a.fall_s.toFixed(4)} 5fps fall_s=${b.fall_s.toFixed(4)} err=${(err * 100).toFixed(3)}%`);
}

process.exit(failed ? 1 : 0);
