/* ********************************************************************************
*   Physics rig (TASK P5-16) - wraps physics_core.js for the world scene.
*
*   - releases: `cmd payload_release` from the stream (stub provider) and
*     the real gripper servo (hello.units[*].payload.servo / release_pwm)
*   - the world advances on stream time (tick t_s, interpolated by the
*     local clock between ticks); rendering only reads the bodies
*   - events go back through the stream client:
*       payload_landed, collision, physics_lag  (src: physics)
*********************************************************************************** */

import * as THREE from 'three';
import { PhysicsWorld, fn_windVector } from '../physics/physics_core.js';

const TICK_S = 0.1;
const RELEASE_DEDUPE_S = 2.0;
const RELEASE_PWM_TOL = 50;
const DEFAULT_PAYLOAD = { mass_kg: 1.0, shape: 'sphere', size_m: 0.2 };

export class PhysicsRig {

    constructor(p_scene) {
        this.m_scene = p_scene;
        this.m_phys = null;
        this.m_hello = null;
        this.m_units = new Map();        // name -> {name, sysid, payload}
        this.m_bySysid = new Map();
        this.m_lastPwm = new Map();      // unit -> last gripper pwm
        this.m_lastRelease = new Map();  // unit -> physics t_s
        this.m_meshes = new Map();       // payload id -> THREE.Mesh
        this.m_serial = 0;
        this.m_warned = new Set();
        this.m_seen = new Set();
        this.m_tickT = 0;
        this.m_tickWall = 0;
    }

    fn_onHello(p_hello) {
        const c = this.m_scene.m_converter;
        const env = p_hello.environment || {};
        this.m_hello = p_hello;
        this.m_phys = new PhysicsWorld({ seed: p_hello.seed ?? 0, wind: env.wind || null });
        this.m_units.clear();
        this.m_bySysid.clear();
        for (const u of (p_hello.units || [])) {
            this.m_units.set(u.name, u);
            this.m_bySysid.set(u.sysid, u);
        }
        console.log(`[physics] hello: ${this.m_units.size} unit(s), ${(p_hello.obstacles || []).length} obstacle(s), wind ${JSON.stringify(env.wind)}`);
        for (const obs of (p_hello.obstacles || [])) {
            if (!obs.poly || obs.poly.length < 3) continue;
            const ring = obs.poly.map(([lat, lng]) => {
                const { x, z } = c.fn_latLngToXZ(lat, lng);
                return [x, z];
            });
            const o = { id: obs.id, ring, base_m: obs.base_m || 0, height_m: obs.height_m };
            if (obs.kind === 'building') this.m_phys.fn_addBuilding(o);
            else this.m_phys.fn_addCanopy({ ...o, gap_fraction: obs.gap_fraction });
        }
    }

    fn_onTick(p_msg) {
        if (!this.m_phys) return;
        this.m_tickT = p_msg.t_s;
        this.m_tickWall = performance.now();
        this.#fn_advance(p_msg.t_s);
    }

    fn_onFrame() {
        if (!this.m_phys) return;
        const dt = Math.min(TICK_S, (performance.now() - this.m_tickWall) / 1000.0);
        this.#fn_advance(this.m_tickT + dt);
        this.#fn_syncMeshes();
    }

    #fn_advance(p_t) {
        this.#fn_updateVehicles();
        const events = this.m_phys.fn_advanceTo(p_t);
        for (const e of events) this.#fn_emit(e);
    }

    #fn_updateVehicles() {
        const drones = this.m_scene.world.v_drone || {};
        for (const [sysid, v] of Object.entries(drones)) {
            const u = this.m_bySysid.get(Number(sysid));
            if (!u) {
                if (!this.m_warned.has(sysid)) {
                    this.m_warned.add(sysid);
                    console.log(`[physics] vehicle sysid ${sysid} has no hello unit`);
                }
                continue;
            }
            const { x, z } = v.fn_translateXYZ();
            const y = v.m_relAltM ?? 0;
            if (!this.m_seen.has(u.name)) {
                this.m_seen.add(u.name);
                console.log(`[physics] tracking ${u.name} sysid ${sysid}`);
            }
            this.m_phys.fn_setVehicle(u.name, { x, y, z },
                u.collision_radius_m);
        }
    }

    /* stream cmd (stub provider releases) */
    fn_onCmd(p_msg) {
        if (!this.m_phys || p_msg.cmd !== 'payload_release') return;
        const u = this.m_units.get(p_msg.unit);
        if (!u) return;
        this.#fn_release(u, p_msg.t_unix_ms);
    }

    /* c_ArduVehicles.fn_applyServos -> here, every sim step */
    fn_onServo(p_vehicle, p_servoValues) {
        if (!this.m_phys) return;
        const u = this.m_bySysid.get(Number(p_vehicle.sid));
        if (!u || !u.payload) return;
        const ch = u.payload.servo ?? 9;
        // release_pwm is the servo position the gripper takes on release
        // (ArduPilot GRIP_RELEASE); arriving there from elsewhere fires
        const rel = u.payload.release_pwm ?? 1100;
        const pwm = p_servoValues[ch - 9];
        if (pwm === undefined || pwm === 0) return;
        const last = this.m_lastPwm.get(u.name);
        this.m_lastPwm.set(u.name, pwm);
        if (last === undefined) return;
        const atRel = (p) => Math.abs(p - rel) <= RELEASE_PWM_TOL;
        if (atRel(pwm) && !atRel(last)) {
            this.#fn_release(u, null);
        }
    }

    #fn_release(p_unit, p_tUnixMs) {
        const drones = this.m_scene.world.v_drone || {};
        const v = drones[p_unit.sysid];
        if (!v) return;
        const now = this.m_phys.t_s;
        const last = this.m_lastRelease.get(p_unit.name);
        if (last !== undefined && now - last < RELEASE_DEDUPE_S) return;

        if (p_tUnixMs && this.m_hello) {
            const t = (p_tUnixMs - this.m_hello.epoch_unix_ms) / 1000.0;
            if (t > now) this.m_phys.fn_advanceTo(t);
        }
        this.m_lastRelease.set(p_unit.name, this.m_phys.t_s);

        const { x, z } = v.fn_translateXYZ();
        // ground is y = 0 at the home altitude; relative_alt is the height above it
        const y = v.m_relAltM ?? 0;
        // GLOBAL_POSITION_INT vx/vy/vz (cm/s, NED) -> (north, up, east)
        const vel = v.m_velNED || { n: 0, e: 0, d: 0 };
        const spec = { ...DEFAULT_PAYLOAD, ...(p_unit.payload || {}) };
        const id = `${p_unit.name}#${++this.m_serial}`;
        this.m_phys.fn_spawnPayload({
            id, unit: p_unit.name, spec,
            pos: { x, y, z },
            vel: { x: vel.n, y: -vel.d, z: vel.e }
        });
        this.#fn_addMesh(id, spec);
    }

    #fn_addMesh(p_id, p_spec) {
        const size = p_spec.size_m ?? 0.2;
        const s = Array.isArray(size) ? size : [size, size, size];
        const geo = p_spec.shape === 'box'
            ? new THREE.BoxGeometry(s[0], s[1], s[2])
            : new THREE.SphereGeometry(s[0] / 2, 16, 12);
        const mesh = new THREE.Mesh(geo, new THREE.MeshPhongMaterial({ color: 0xff5533 }));
        this.m_scene.world.v_scene.add(mesh);
        this.m_meshes.set(p_id, mesh);
    }

    #fn_syncMeshes() {
        for (const p of this.m_phys.m_payloads) {
            const m = this.m_meshes.get(p.id);
            if (!m) continue;
            m.position.set(p.body.position.x, p.body.position.y, p.body.position.z);
            m.quaternion.set(p.body.quaternion.x, p.body.quaternion.y,
                p.body.quaternion.z, p.body.quaternion.w);
        }
    }

    #fn_emit(p_e) {
        console.log(`[physics] event ${JSON.stringify(p_e)}`);
        const hello = this.m_hello;
        const tUnix = hello.epoch_unix_ms + Math.round(p_e.t_s * 1000);
        const client = this.m_scene.m_client;
        if (p_e.kind === 'payload_landed') {
            const ll = this.m_scene.m_converter.fn_xzToLatLng(p_e.x, p_e.z);
            client.fn_sendEvent({
                kind: 'payload_landed', src: 'physics', unit: p_e.unit,
                lat: ll.lat, lng: ll.lng, alt_m: p_e.y, hit: p_e.hit,
                impact_mps: p_e.impact_mps, fall_s: p_e.fall_s, t_unix_ms: tUnix,
                release_t_unix_ms: hello.epoch_unix_ms + Math.round(p_e.t_release_s * 1000),
                release: this.m_scene.m_converter.fn_xzToLatLng(p_e.release.x, p_e.release.z)
            });
        } else if (p_e.kind === 'collision') {
            client.fn_sendEvent({
                kind: 'collision', src: 'physics', unit: p_e.unit,
                with: p_e.with, t_unix_ms: tUnix
            });
        } else if (p_e.kind === 'physics_lag') {
            client.fn_sendEvent({
                kind: 'physics_lag', src: 'physics',
                deficit_s: p_e.deficit_s, t_unix_ms: tUnix
            });
        }
    }
}

export { fn_windVector };
