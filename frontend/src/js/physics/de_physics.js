/* ********************************************************************************
*   de_physics - DOM-free rigid-body core for payload drops and vehicle
*   collision proxies (TASK P5-16).
*
*   cannon-es only (no three.js, no window): the same module runs in the
*   viewer and under `node tools/physics_selftest.mjs`.
*
*   Frame: x = north, y = up, z = east (the viewer frame, see de_geo.js).
*   Ground is the plane y = 0 (terrain contact is P5-17).
*
*   Time: the world advances on SCENARIO time. advanceTo(t_s) steps a fixed
*   dt with no sub-step cap; rendering reads the state and never drives it.
*   Payload spawn time and step count define the trajectory, so the result
*   does not depend on how the caller chunks advanceTo() calls.
*********************************************************************************** */

import * as CANNON from 'cannon-es';

export const G_MPS2 = 9.80665;
export const AIR_RHO = 1.225;
export const DEFAULT_DT = 1 / 240;

export const REST_SPEED_MPS = 0.2;
export const REST_TIME_S = 0.5;
export const LAG_EVENT_S = 0.5;
export const GUST_TAU_S = 2.0;
/* rolling/sliding resistance once in contact: F = CRR * m * g opposing
   horizontal motion, never reversing it */
export const CONTACT_RESIST = 0.1;
/* canopy hang model: p_hang = 1 - gap_fraction ^ (L / CANOPY_LAYER_M),
   L = crown thickness the payload would cross */
export const CANOPY_LAYER_M = 3.0;

const DEG_2_RAD = Math.PI / 180.0;

// ------------------------------------------------------------------ rng

function fn_hashString(p_str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < p_str.length; i++) {
        h ^= p_str.charCodeAt(i);
        h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
}

export function fn_makeRng(p_seed) {
    let a = (typeof p_seed === 'string' ? fn_hashString(p_seed) : (p_seed >>> 0)) >>> 0;
    return function () {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// ------------------------------------------------------------- geometry

function fn_signedArea(p_ring) {
    let s = 0;
    for (let i = 0; i < p_ring.length; i++) {
        const [x0, z0] = p_ring[i];
        const [x1, z1] = p_ring[(i + 1) % p_ring.length];
        s += x0 * z1 - x1 * z0;
    }
    return s / 2;
}

export function fn_pointInRing(p_x, p_z, p_ring) {
    let inside = false;
    for (let i = 0, j = p_ring.length - 1; i < p_ring.length; j = i++) {
        const [xi, zi] = p_ring[i];
        const [xj, zj] = p_ring[j];
        if ((zi > p_z) !== (zj > p_z)
                && p_x < (xj - xi) * (p_z - zi) / (zj - zi) + xi) {
            inside = !inside;
        }
    }
    return inside;
}

function fn_distToRing(p_x, p_z, p_ring) {
    let best = Infinity;
    for (let i = 0; i < p_ring.length; i++) {
        const [x0, z0] = p_ring[i];
        const [x1, z1] = p_ring[(i + 1) % p_ring.length];
        const dx = x1 - x0, dz = z1 - z0;
        const len2 = dx * dx + dz * dz;
        let t = len2 > 0 ? ((p_x - x0) * dx + (p_z - z0) * dz) / len2 : 0;
        t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(p_x - (x0 + t * dx), p_z - (z0 + t * dz));
        if (d < best) best = d;
    }
    return best;
}

/* ear-clipping triangulation of a simple (possibly concave) ring ->
   convex parts (triangles) */
export function fn_triangulate(p_ring) {
    let pts = p_ring.slice();
    if (pts.length > 1) {
        const f = pts[0], l = pts[pts.length - 1];
        if (f[0] === l[0] && f[1] === l[1]) pts.pop();
    }
    if (pts.length < 3) return [];
    if (fn_signedArea(pts) < 0) pts.reverse();      // CCW in (x,z)

    const tris = [];
    const cross = (a, b, c) =>
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const inTri = (p, a, b, c) =>
        cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;

    let guard = pts.length * pts.length + 8;
    while (pts.length > 3 && guard-- > 0) {
        let clipped = false;
        for (let i = 0; i < pts.length; i++) {
            const a = pts[(i + pts.length - 1) % pts.length];
            const b = pts[i];
            const c = pts[(i + 1) % pts.length];
            if (cross(a, b, c) <= 1e-9) continue;     // reflex / degenerate
            let ear = true;
            for (const p of pts) {
                if (p === a || p === b || p === c) continue;
                if (inTri(p, a, b, c)) { ear = false; break; }
            }
            if (!ear) continue;
            tris.push([a, b, c]);
            pts.splice(i, 1);
            clipped = true;
            break;
        }
        if (!clipped) break;                          // degenerate input
    }
    if (pts.length === 3 && cross(pts[0], pts[1], pts[2]) > 1e-9) {
        tris.push([pts[0], pts[1], pts[2]]);
    }
    return tris;
}

/* a triangular prism as a cannon ConvexPolyhedron; faces are checked
   against the centroid so winding is always outward */
function fn_prismShape(p_tri, p_base, p_top) {
    const v = [];
    for (const [x, z] of p_tri) v.push(new CANNON.Vec3(x, p_base, z));
    for (const [x, z] of p_tri) v.push(new CANNON.Vec3(x, p_top, z));
    const faces = [
        [0, 1, 2], [3, 4, 5],
        [0, 1, 4, 3], [1, 2, 5, 4], [2, 0, 3, 5]
    ];
    const c = new CANNON.Vec3(0, 0, 0);
    for (const p of v) c.vadd(p, c);
    c.scale(1 / v.length, c);
    for (const f of faces) {
        const a = v[f[0]], b = v[f[1]], d = v[f[2]];
        const n = b.vsub(a).cross(d.vsub(a));
        const fc = new CANNON.Vec3(0, 0, 0);
        for (const i of f) fc.vadd(v[i], fc);
        fc.scale(1 / f.length, fc);
        if (n.dot(fc.vsub(c)) < 0) f.reverse();
    }
    return new CANNON.ConvexPolyhedron({ vertices: v, faces });
}

// ---------------------------------------------------------------- world

export function fn_windVector(p_wind) {
    /* dir_deg is the direction the wind blows FROM (true); the vector
       is where the air moves TO, in (north, up, east) */
    if (!p_wind) return { x: 0, y: 0, z: 0 };
    const sp = p_wind.speed_mps || 0;
    const to = (p_wind.dir_deg || 0) * DEG_2_RAD + Math.PI;
    return { x: sp * Math.cos(to), y: 0, z: sp * Math.sin(to) };
}

function fn_defaultShape(p_spec) {
    const size = p_spec.size_m ?? 0.2;
    if (p_spec.shape === 'box') {
        const s = Array.isArray(size) ? size : [size, size, size];
        return {
            shape: new CANNON.Box(new CANNON.Vec3(s[0] / 2, s[1] / 2, s[2] / 2)),
            area: p_spec.area_m2 ?? Math.max(s[0] * s[2], 1e-6),
            cd: p_spec.cd ?? 1.05
        };
    }
    const d = Array.isArray(size) ? size[0] : size;
    return {
        shape: new CANNON.Sphere(d / 2),
        area: p_spec.area_m2 ?? Math.PI * (d / 2) * (d / 2),
        cd: p_spec.cd ?? 0.47
    };
}

export class PhysicsWorld {

    /* p_opts: {seed, wind:{speed_mps,dir_deg,gust_mps}, dt} */
    constructor(p_opts = {}) {
        this.m_dt = p_opts.dt || DEFAULT_DT;
        this.m_seed = p_opts.seed ?? 0;
        this.m_t = 0;                 // simulated scenario seconds
        this.m_steps = 0;
        this.m_meanWind = fn_windVector(p_opts.wind);
        this.m_gustSigma = (p_opts.wind && p_opts.wind.gust_mps) || 0;
        this.m_gust = { x: 0, z: 0 };
        this.m_gustRng = fn_makeRng(`gust:${this.m_seed}`);
        this.m_events = [];

        this.m_world = new CANNON.World({ gravity: new CANNON.Vec3(0, -G_MPS2, 0) });
        this.m_world.allowSleep = false;
        this.m_world.defaultContactMaterial.friction = 0.6;
        this.m_world.defaultContactMaterial.restitution = 0.2;

        const ground = new CANNON.Body({ mass: 0, shape: new CANNON.Plane() });
        ground.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
        ground.m_name = 'ground';
        this.m_world.addBody(ground);

        this.m_buildings = [];        // {id, ring, base, top}
        this.m_canopies = [];         // {id, ring, base, top, gap}
        this.m_payloads = [];
        this.m_vehicles = new Map();  // unit -> {radius, hits:Set}
    }

    get t_s() { return this.m_t; }

    fn_wind() {
        return {
            x: this.m_meanWind.x + this.m_gust.x,
            y: 0,
            z: this.m_meanWind.z + this.m_gust.z
        };
    }

    fn_addBuilding(p_obs) {
        const base = p_obs.base_m || 0;
        const top = p_obs.height_m;
        const ring = p_obs.ring;
        this.m_buildings.push({ id: p_obs.id, ring, base, top });
        for (const tri of fn_triangulate(ring)) {
            const body = new CANNON.Body({ mass: 0 });
            body.addShape(fn_prismShape(tri, base, top));
            body.m_name = p_obs.id;
            this.m_world.addBody(body);
        }
    }

    fn_addCanopy(p_obs) {
        this.m_canopies.push({
            id: p_obs.id, ring: p_obs.ring,
            base: p_obs.base_m || 0, top: p_obs.height_m,
            gap: Math.max(0, Math.min(1, p_obs.gap_fraction ?? 0.5))
        });
    }

    /* p_p: {id, unit, spec, pos:{x,y,z}, vel:{x,y,z}} - spawned at the
       current simulated time */
    fn_spawnPayload(p_p) {
        const spec = p_p.spec || {};
        const mass = spec.mass_kg ?? 1.0;
        const sh = fn_defaultShape(spec);
        const body = new CANNON.Body({ mass, shape: sh.shape });
        body.linearDamping = 0;
        body.angularDamping = 0.4;
        body.position.set(p_p.pos.x, p_p.pos.y, p_p.pos.z);
        body.velocity.set(p_p.vel.x, p_p.vel.y, p_p.vel.z);
        body.m_payload = true;
        const rec = {
            id: p_p.id, unit: p_p.unit, spec, body,
            cd: sh.cd, area: sh.area,
            t_release: this.m_t,
            release: { x: p_p.pos.x, y: p_p.pos.y, z: p_p.pos.z },
            t_contact: null, peak_impact: 0, hit: null,
            rest_since: null, done: false,
            canopySeen: new Set()
        };
        body.addEventListener('collide', (e) => {
            const imp = Math.abs(e.contact.getImpactVelocityAlongNormal());
            if (imp > rec.peak_impact) rec.peak_impact = imp;
            if (rec.t_contact === null) {
                rec.t_contact = this.m_t;
                rec.contact_pos = { x: rec.body.position.x, y: rec.body.position.y, z: rec.body.position.z };
            }
            const other = e.body.m_name || 'ground';
            if (rec.hit === null || other !== 'ground') rec.hit = other;
        });
        this.m_world.addBody(body);
        this.m_payloads.push(rec);
        return rec;
    }

    /* update a vehicle proxy; a first contact with a building prism or the
       canopy band raises a collision event (flag only - SITL keeps flying) */
    fn_setVehicle(p_unit, p_pos, p_radius) {
        let v = this.m_vehicles.get(p_unit);
        if (!v) {
            v = { radius: p_radius ?? 0.5, hits: new Set() };
            this.m_vehicles.set(p_unit, v);
        }
        if (p_radius !== undefined) v.radius = p_radius;
        const r = v.radius;
        for (const b of this.m_buildings) {
            if (p_pos.y > b.top + r || p_pos.y < b.base - r) continue;
            const inside = fn_pointInRing(p_pos.x, p_pos.z, b.ring);
            if (inside || fn_distToRing(p_pos.x, p_pos.z, b.ring) <= r) {
                this.#fn_collision(p_unit, v, b.id);
            }
        }
        for (const c of this.m_canopies) {
            if (p_pos.y > c.top || p_pos.y < c.base) continue;
            if (fn_pointInRing(p_pos.x, p_pos.z, c.ring)) {
                this.#fn_collision(p_unit, v, `canopy:${c.id}`);
            }
        }
    }

    #fn_collision(p_unit, p_v, p_with) {
        if (p_v.hits.has(p_with)) return;
        p_v.hits.add(p_with);
        this.m_events.push({ kind: 'collision', unit: p_unit, with: p_with, t_s: this.m_t });
    }

    /* advance to scenario time p_t. p_maxSteps (optional) bounds work per
       call; a deficit above LAG_EVENT_S raises physics_lag. Returns and
       clears the events raised. */
    fn_advanceTo(p_t, p_maxSteps) {
        let n = 0;
        while (this.m_t + this.m_dt <= p_t + 1e-9) {
            if (p_maxSteps !== undefined && n >= p_maxSteps) break;
            this.#fn_step();
            n++;
        }
        const deficit = p_t - this.m_t;
        if (deficit > LAG_EVENT_S) {
            this.m_events.push({ kind: 'physics_lag', deficit_s: deficit, t_s: this.m_t });
        }
        const ev = this.m_events;
        this.m_events = [];
        return ev;
    }

    #fn_step() {
        const dt = this.m_dt;
        if (this.m_gustSigma > 0) {
            const k = Math.exp(-dt / GUST_TAU_S);
            const s = this.m_gustSigma * Math.sqrt(1 - k * k);
            this.m_gust.x = this.m_gust.x * k + s * this.#fn_normal();
            this.m_gust.z = this.m_gust.z * k + s * this.#fn_normal();
        }
        const w = this.fn_wind();

        for (const p of this.m_payloads) {
            if (p.done) continue;
            const b = p.body;
            let cd = p.cd, area = p.area;
            const ch = p.spec.parachute;
            if (ch && (this.m_t - p.t_release) >= (ch.deploy_after_s ?? 0)) {
                cd = ch.cd; area = ch.area_m2;
            }
            const rx = b.velocity.x - w.x, ry = b.velocity.y, rz = b.velocity.z - w.z;
            const sp = Math.sqrt(rx * rx + ry * ry + rz * rz);
            const k = -0.5 * AIR_RHO * cd * area * sp;
            b.force.set(k * rx, k * ry, k * rz);
            if (p.t_contact !== null) {
                const hv = Math.hypot(b.velocity.x, b.velocity.z);
                if (hv > 1e-6) {
                    const f = Math.min(CONTACT_RESIST * b.mass * G_MPS2, b.mass * hv / dt);
                    b.force.x -= f * b.velocity.x / hv;
                    b.force.z -= f * b.velocity.z / hv;
                }
            }
        }

        this.m_world.step(dt);
        this.m_t += dt;
        this.m_steps++;

        for (const p of this.m_payloads) {
            if (!p.done) this.#fn_postStep(p);
        }
    }

    #fn_normal() {
        const u1 = Math.max(this.m_gustRng(), 1e-12);
        const u2 = this.m_gustRng();
        return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    }

    #fn_postStep(p) {
        const b = p.body;
        for (const c of this.m_canopies) {
            if (p.canopySeen.has(c.id)) continue;
            if (b.position.y > c.top || b.position.y < c.base) continue;
            if (!fn_pointInRing(b.position.x, b.position.z, c.ring)) continue;
            p.canopySeen.add(c.id);
            const L = c.top - c.base;
            const pHang = 1 - Math.pow(c.gap, L / CANOPY_LAYER_M);
            const draw = fn_makeRng(`${this.m_seed}:${c.id}:${p.id}`)();
            if (draw < pHang) {
                p.hit = `canopy:${c.id}`;
                if (p.t_contact === null) p.t_contact = this.m_t;
                b.velocity.set(0, 0, 0);
                this.#fn_land(p);
                return;
            }
        }
        const speed = b.velocity.length();
        if (p.t_contact !== null && speed < REST_SPEED_MPS) {
            if (p.rest_since === null) p.rest_since = this.m_t;
            if (this.m_t - p.rest_since >= REST_TIME_S) this.#fn_land(p);
        } else {
            p.rest_since = null;
        }
    }

    #fn_land(p) {
        p.done = true;
        const b = p.body;
        b.velocity.set(0, 0, 0);
        b.angularVelocity.set(0, 0, 0);
        b.type = CANNON.Body.STATIC;
        b.mass = 0;
        b.updateMassProperties();
        this.m_events.push({
            kind: 'payload_landed', id: p.id, unit: p.unit,
            x: b.position.x, y: b.position.y, z: b.position.z,
            hit: p.hit || 'ground',
            impact_mps: p.peak_impact,
            fall_s: (p.t_contact ?? this.m_t) - p.t_release,
            t_s: this.m_t, t_release_s: p.t_release,
            release: p.release,
            impact: p.contact_pos || { x: b.position.x, y: b.position.y, z: b.position.z }
        });
    }
}
