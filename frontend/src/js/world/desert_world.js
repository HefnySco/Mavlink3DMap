/* ********************************************************************************
*   Desert world: dunes, gravel pan, oasis and mesas for the green scene
*   (?ground=desert, index_4w_desert.html) - SL-0262
*
*   Near home: a flat gravel pan with a landing pad, a graded airstrip with
*   marker stones and a windsock, tyre tracks, a dry wash, a small camp,
*   shrubs, rocks and an oasis with date palms and water. Outside the pan:
*   sand dunes with sinuous crests, steep slip faces and baked sun shadows;
*   flat-top mesas on the horizon. Every texture is drawn on a canvas.
*
*   Frame: x north, z east, y up, metres; origin = vehicle home.
*   SITL flies over a flat earth, so the ground is exactly y = 0 inside
*   FLAT_RADIUS_M; the dunes start only outside it.
*********************************************************************************** */

import * as THREE from 'three';
import { mergeBufferGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GroundKit, fn_makeSky, fn_makeHelipad, fn_crownGeometry } from './green_world.js';
import { PropIndex } from './prop_index.js';

const { hash2, smoothstep, noise, fbm, rng, canvas, canvasTexture, rgb, addGroundDetail } = GroundKit;

export const DESERT_FLAT_RADIUS_M = 600;   // ground is exactly y = 0 inside this radius
const DUNE_RAMP_M = 500;                   // dunes grow to full height over this distance
const PAN_HALF_M = 900;                    // half size of the textured pan square
const MACRO_TEX_PX = 2048;                 // ~0.88 m per pixel
const NEAR_HALF_M = 2400, NEAR_SEGS = 400; // 12 m dune grid
const FAR_HALF_M = 6000, FAR_SEGS = 200;   // 60 m grid: far dunes and mesas
const MESA_R0_M = 3200, MESA_R1_M = 3900;
const SEED = 4242;

const HORIZON_COLOR = new THREE.Color(0xe6d8bd);
const ZENITH_COLOR = new THREE.Color(0x4e86cc);
const GROUND_HAZE_COLOR = new THREE.Color(0xcdb38a);
// late-afternoon sun from the west, ~27 deg up: the east-facing slip faces fall in shadow
const SUN_DIR = new THREE.Vector3(0.30, 0.45, -0.84).normalize();
// wind blows to the east (+z, a little north): ripples and slip faces face east
const WIND = new THREE.Vector2(0.2, 1).normalize();          // (x, z)

const WATER_NORMALS_URL = new URL('../../textures/waternormals.jpg', import.meta.url).href;

/* dune field + mesas height (m) at x north, z east; exactly 0 inside DESERT_FLAT_RADIUS_M */
export function fn_desertHeightAt(x, z) {
    const r = Math.hypot(x, z);
    if (r <= DESERT_FLAT_RADIUS_M) return 0;
    const ramp = smoothstep(DESERT_FLAT_RADIUS_M, DESERT_FLAT_RADIUS_M + DUNE_RAMP_M, r);

    // transverse dunes: along-wind sawtooth with a gentle windward side and
    // a steep lee slip face; crests wander with a domain warp
    const u = x * WIND.x + z * WIND.y, v = -x * WIND.y + z * WIND.x;
    const uw = u + 140 * (fbm(v / 500, u / 500, SEED + 1, 3) - 0.5) + 28 * Math.sin(v / 160);
    const L = 260, p = ((uw / L) % 1 + 1) % 1;
    const prof = p < 0.78 ? Math.pow(p / 0.78, 1.6) : Math.pow((1 - p) / 0.22, 0.85);
    const amp = 12 + 42 * fbm(v / 650 + 3, uw / 900, SEED + 2, 3);
    const lp = ((uw / 70 + 0.3 * fbm(v / 120, 0, SEED + 3, 2)) % 1 + 1) % 1;       // small dunes on the flanks
    const small = 2.5 * (lp < 0.8 ? lp / 0.8 : (1 - lp) / 0.2);
    const base = 10 * fbm(x / 1500, z / 1500, SEED + 4, 3);
    let h = ramp * (4 + amp * prof + small + base);

    // flat-top mesas on the horizon
    if (r > MESA_R0_M - 400) {
        const ring = smoothstep(MESA_R0_M - 400, MESA_R1_M, r);
        const n = fbm(x / 1100, z / 1100, SEED + 5, 4);
        const cliff = smoothstep(0.55, 0.585, n), talus = smoothstep(0.47, 0.57, n);
        const top = 170 + 110 * fbm(x / 2500, z / 2500, SEED + 6, 2);
        h = Math.max(h, ring * (cliff * top + talus * 35));
    }
    return h;
}

export class DesertWorld {

    /**
     * @param p_world C_World (v_scene, renderer)
     * @param p_opts  { lite }: lite = render-farm level of detail (SL-0263)
     */
    constructor(p_world, p_opts = {}) {
        this.m_world = p_world;
        this.m_lite = !!p_opts.lite;
        this.m_props = null;       // PropIndex, built on the first clear call
        this.m_group = new THREE.Group();
        this.m_group.name = 'desert_world';
        this.m_flatRadius = DESERT_FLAT_RADIUS_M;
        this.m_rand = rng(SEED);
        this.m_lastMs = performance.now();
        this.m_water = null;
        this.m_strip = null;       // { cx, cz, dir:[x,z], nrm:[x,z], half_len, half_w }
        this.m_oasis = null;       // { cx, cz, pts, rmax }
        this.m_tracks = [];        // [[x, z] ...] polylines
        this.m_wash = [];          // dry wash centre line
        this.m_palms = [];
        this.m_shrubs = [];
        this.m_rocks = [];
        this.m_tents = [];
        this.m_loaded = false;
    }

    fn_load() {
        if (this.m_loaded) return;
        this.m_loaded = true;
        const t0 = performance.now();
        const scene = this.m_world.v_scene;
        this.m_fog = fn_makeSky(this.m_world, {
            zenith: ZENITH_COLOR, horizon: HORIZON_COLOR, ground: GROUND_HAZE_COLOR,
            sunDir: SUN_DIR, fogNearMax: 900, name: 'desert_sky',
        });
        this.#fn_lights(scene);
        this.#fn_layout();
        this.#fn_place();
        this.m_detail = this.#fn_rippleTexture();
        this.#fn_pan();
        this.#fn_dunes(NEAR_HALF_M, this.m_lite ? Math.round(NEAR_SEGS * 2 / 3) : NEAR_SEGS, 'desert_dunes_near', true);
        this.#fn_dunes(FAR_HALF_M, FAR_SEGS, 'desert_dunes_far', false);
        this.#fn_oasisWater();
        const pad = fn_makeHelipad(this.m_world.renderer, SEED, [178, 166, 148]);
        pad.name = 'desert_home_pad';
        this.m_group.add(pad);
        this.#fn_palms();
        this.#fn_shrubsAndRocks();
        this.#fn_camp();
        scene.add(this.m_group);
        console.log(`[desert] built in ${(performance.now() - t0).toFixed(0)} ms: ` +
            `${this.m_palms.length} palms, ${this.m_shrubs.length} shrubs, ${this.m_rocks.length} rocks`);
    }

    /* per frame: oasis ripples */
    fn_update() {
        const now = performance.now();
        const dt = Math.min(0.1, (now - this.m_lastMs) / 1000);
        this.m_lastMs = now;
        if (this.m_water) {
            const m = this.m_water.material.normalMap;
            m.offset.x += dt * 0.008;
            m.offset.y += dt * 0.005;
        }
    }

    fn_heightAt(x, z) { return fn_desertHeightAt(x, z); }

    /* clear zones (SL-0263): hide the decoration that reaches into them */
    fn_clearCircle(x, z, r_m) { return this.#fn_propIndex().fn_clearCircle(x, z, r_m); }
    fn_clearPolygon(pts, margin_m = 0) { return this.#fn_propIndex().fn_clearPolygon(pts, margin_m); }
    #fn_propIndex() {
        if (!this.m_props) this.m_props = new PropIndex(this.m_group);
        return this.m_props;
    }

    /* true when (x, z) is clear of the pad, the airstrip, the oasis and the camp */
    fn_isFreeSpot(x, z, p_margin_m = 0) {
        if (Math.hypot(x, z) < 30 + p_margin_m) return false;
        if (this.m_strip) {
            const s = this.m_strip, dx = x - s.cx, dz = z - s.cz;
            const a = Math.abs(dx * s.dir[0] + dz * s.dir[1]), b = Math.abs(dx * s.nrm[0] + dz * s.nrm[1]);
            if (a < s.half_len + 20 + p_margin_m && b < s.half_w + 12 + p_margin_m) return false;
        }
        if (this.m_oasis && Math.hypot(x - this.m_oasis.cx, z - this.m_oasis.cz) < this.m_oasis.rmax + 25 + p_margin_m) return false;
        for (const t of this.m_tents) if (Math.hypot(x - t.x, z - t.z) < 12 + p_margin_m) return false;
        return true;
    }

    // ------------------------------------------------------------------

    #fn_lights(scene) {
        const amb = new THREE.AmbientLight(0xfff4e6, 0.30);
        const hemi = new THREE.HemisphereLight(0xdce6f2, 0xb58c5c, 0.40);
        const sun = new THREE.DirectionalLight(0xffe6c4, 0.92);
        sun.position.copy(SUN_DIR).multiplyScalar(1000);
        scene.add(amb, hemi, sun);
    }

    #fn_layout() {
        // graded airstrip, heading 035, 110 m east-ish of home
        const th = 35 * Math.PI / 180;
        const dir = [Math.cos(th), Math.sin(th)], nrm = [-Math.sin(th), Math.cos(th)];
        this.m_strip = { cx: nrm[0] * 110, cz: nrm[1] * 110, dir, nrm, half_len: 260, half_w: 11 };

        // oasis south-west of home
        const ocx = -300, ocz = -260, pts = [];
        let rmax = 0;
        for (let i = 0; i < 40; ++i) {
            const a = i / 40 * Math.PI * 2;
            const rr = 26 + 14 * fbm(Math.cos(a) * 1.4 + 2, Math.sin(a) * 1.4 + 2, SEED + 11, 3);
            rmax = Math.max(rmax, rr);
            pts.push([ocx + Math.cos(a) * rr * 1.25, ocz + Math.sin(a) * rr]);
        }
        this.m_oasis = { cx: ocx, cz: ocz, pts, rmax: rmax * 1.25 };

        // dry wash: a meandering channel crossing the pan north of home
        for (let z = -PAN_HALF_M - 50; z <= PAN_HALF_M + 50; z += 15) {
            this.m_wash.push([320 + 60 * Math.sin(z / 180) + 25 * Math.sin(z / 61 + 1), z]);
        }

        // tyre tracks: pad -> strip, strip -> oasis, and a few wandering ones
        const s = this.m_strip;
        const sx = s.cx - dir[0] * 60, sz = s.cz - dir[1] * 60;
        const curve = (ax, az, bx, bz, bend) => {
            const out = [];
            const mx = (ax + bx) / 2 - (bz - az) * bend, mz = (az + bz) / 2 + (bx - ax) * bend;
            for (let i = 0; i <= 30; ++i) {
                const t = i / 30, k = 1 - t;
                out.push([k * k * ax + 2 * k * t * mx + t * t * bx, k * k * az + 2 * k * t * mz + t * t * bz]);
            }
            return out;
        };
        this.m_tracks.push(curve(0, 0, sx - nrm[0] * 14, sz - nrm[1] * 14, 0.15));
        this.m_tracks.push(curve(0, 0, ocx + 40, ocz + 30, -0.2));
        const rnd = this.m_rand;
        for (let k = 0; k < 6; ++k) {
            const a0 = rnd() * Math.PI * 2, a1 = a0 + 1.5 + rnd() * 2;
            this.m_tracks.push(curve(Math.cos(a0) * 880, Math.sin(a0) * 880, Math.cos(a1) * 880, Math.sin(a1) * 880, (rnd() - 0.5) * 0.6));
        }

        // camp: three tents beside the strip
        const tx = s.cx - dir[0] * 120 + nrm[0] * 45, tz = s.cz - dir[1] * 120 + nrm[1] * 45;
        for (let k = 0; k < 3; ++k) {
            this.m_tents.push({ x: tx + dir[0] * k * 16, z: tz + dir[1] * k * 16, yaw: th + (rnd() - 0.5) * 0.3, s: 4 + rnd() * 1.5 });
        }
    }

    #fn_place() {
        const rnd = this.m_rand;
        // date palms around the oasis
        const o = this.m_oasis;
        for (let k = 0; k < 34; ++k) {
            const a = rnd() * Math.PI * 2, rr = o.rmax + 4 + rnd() * 30;
            this.m_palms.push({ x: o.cx + Math.cos(a) * rr, z: o.cz + Math.sin(a) * rr * 0.85,
                h: 8 + rnd() * 7, lean: rnd() * 0.25, yaw: rnd() * 6.283, tone: rnd() });
        }
        // a few lone palms on the pan
        for (let k = 0; k < 5; ++k) {
            const a = rnd() * Math.PI * 2, rr = 150 + rnd() * 350;
            const x = Math.cos(a) * rr, z = Math.sin(a) * rr;
            if (this.fn_isFreeSpot(x, z, 4)) this.m_palms.push({ x, z, h: 9 + rnd() * 5, lean: rnd() * 0.3, yaw: rnd() * 6.283, tone: rnd() });
        }
        // shrubs: dense along the wash and the oasis, sparse on the pan
        for (const [wx, wz] of this.m_wash) {
            if (rnd() < 0.35) continue;
            const x = wx + (rnd() - 0.5) * 40, z = wz + (rnd() - 0.5) * 12;
            if (Math.hypot(x, z) < DESERT_FLAT_RADIUS_M - 5 && this.fn_isFreeSpot(x, z, 0)) {
                this.m_shrubs.push({ x, z, s: 0.8 + rnd() * 1.6, dead: rnd() < 0.25, tone: rnd() });
            }
        }
        for (let k = 0; k < 900; ++k) {
            const x = (rnd() * 2 - 1) * (DESERT_FLAT_RADIUS_M + 250), z = (rnd() * 2 - 1) * (DESERT_FLAT_RADIUS_M + 250);
            const y = fn_desertHeightAt(x, z);
            if (y > 3 || !this.fn_isFreeSpot(x, z, 1)) continue;
            if (fbm(x / 120, z / 120, SEED + 21, 2) < 0.5) continue;              // clumped
            this.m_shrubs.push({ x, z, y, s: 0.4 + rnd() * 1.1, dead: rnd() < 0.35, tone: rnd() });
        }
        for (let k = 0; k < 60; ++k) {
            const a = rnd() * Math.PI * 2, rr = o.rmax + 2 + rnd() * 45;
            this.m_shrubs.push({ x: o.cx + Math.cos(a) * rr, z: o.cz + Math.sin(a) * rr, s: 1 + rnd() * 1.8, dead: false, tone: rnd(), lush: true });
        }
        // rocks: scattered stones, boulder clusters, strip marker stones
        for (let k = 0; k < 420; ++k) {
            const x = (rnd() * 2 - 1) * DESERT_FLAT_RADIUS_M, z = (rnd() * 2 - 1) * DESERT_FLAT_RADIUS_M;
            if (!this.fn_isFreeSpot(x, z, 1)) continue;
            const big = rnd() < 0.08;
            this.m_rocks.push({ x, z, y: 0, s: big ? 1.2 + rnd() * 2 : 0.15 + rnd() * 0.45, tone: rnd(), yaw: rnd() * 6.283 });
        }
        const s = this.m_strip;
        for (let a = -s.half_len; a <= s.half_len; a += 40) {
            for (const sg of [-1, 1]) {
                this.m_rocks.push({ x: s.cx + s.dir[0] * a + s.nrm[0] * sg * (s.half_w + 2),
                    z: s.cz + s.dir[1] * a + s.nrm[1] * sg * (s.half_w + 2), y: 0, s: 0.35, tone: 0, yaw: a, white: true });
            }
        }
    }

    // ------------------------------------------------------------------
    // textures
    // ------------------------------------------------------------------

    /* r = wind ripples (crests across the wind), g = coarse mottling */
    #fn_rippleTexture() {
        const N = 256, c = canvas(N, N), ctx = c.getContext('2d');
        const img = ctx.createImageData(N, N), d = img.data;
        for (let y = 0; y < N; ++y) {
            for (let x = 0; x < N; ++x) {
                const k = (y * N + x) * 4;
                const w = fbm(x / 32, y / 32, SEED + 31, 3, 8);
                const ph = (y / 16 + 1.6 * w) % 1;
                const rip = ph < 0.7 ? ph / 0.7 : (1 - ph) / 0.3;        // asymmetric ripple
                const g = 0.25 + 0.5 * rip + 0.25 * hash2(x, y, SEED + 32);
                d[k] = 255 * g;
                d[k + 1] = 255 * fbm(x / 32, y / 32, SEED + 33, 4, 8);
                d[k + 2] = 128;
                d[k + 3] = 255;
            }
        }
        ctx.putImageData(img, 0, 0);
        return canvasTexture(c, this.m_world.renderer, true);
    }

    #fn_panTexture() {
        const N = MACRO_TEX_PX, S = N / (2 * PAN_HALF_M);
        const c = canvas(N, N), ctx = c.getContext('2d');
        const P = (x, z) => [(z + PAN_HALF_M) * S, (PAN_HALF_M - x) * S];
        const line = (pts) => {
            ctx.beginPath();
            pts.forEach(([x, z], i) => { const [px, py] = P(x, z); if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
        };

        // 1. gravel pan with sand drifts; sand toward the dunes
        {
            const M = 512, lc = canvas(M, M), lctx = lc.getContext('2d');
            const img = lctx.createImageData(M, M), d = img.data;
            const m2px = (2 * PAN_HALF_M) / M;
            for (let y = 0; y < M; ++y) {
                for (let x = 0; x < M; ++x) {
                    const k = (y * M + x) * 4;
                    const wz = x * m2px - PAN_HALF_M, wx = PAN_HALF_M - y * m2px;
                    const n1 = fbm(x / 40, y / 40, SEED + 41, 4), n2 = fbm(x / 9, y / 9, SEED + 42, 3);
                    const pave = smoothstep(0.45, 0.65, n1);                       // darker desert pavement
                    const sand = Math.max(smoothstep(0.55, 0.8, fbm(x / 25 + 7, y / 70, SEED + 43, 3)),
                        smoothstep(DESERT_FLAT_RADIUS_M - 120, DESERT_FLAT_RADIUS_M + 40, Math.hypot(wx, wz)));
                    let r = 196 - 46 * pave, g = 162 - 40 * pave, b = 116 - 22 * pave;
                    r += (222 - r) * sand; g += (178 - g) * sand; b += (122 - b) * sand;
                    r += 16 * (n2 - 0.5); g += 14 * (n2 - 0.5); b += 10 * (n2 - 0.5);
                    d[k] = r; d[k + 1] = g; d[k + 2] = b; d[k + 3] = 255;
                }
            }
            lctx.putImageData(img, 0, 0);
            ctx.imageSmoothingEnabled = true;
            ctx.drawImage(lc, 0, 0, N, N);
        }

        // 2. dry wash: pale sand bed, darker banks
        ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        line(this.m_wash); ctx.strokeStyle = 'rgba(130,108,80,0.45)'; ctx.lineWidth = 30 * S; ctx.stroke();
        line(this.m_wash); ctx.strokeStyle = 'rgba(232,206,160,0.9)'; ctx.lineWidth = 20 * S; ctx.stroke();

        // 3. airstrip: graded strip, threshold bars, centre marks
        {
            const s = this.m_strip;
            const corner = (a, b) => P(s.cx + s.dir[0] * a + s.nrm[0] * b, s.cz + s.dir[1] * a + s.nrm[1] * b);
            const quad = (a0, a1, b0, b1, style) => {
                const q = [corner(a0, b0), corner(a1, b0), corner(a1, b1), corner(a0, b1)];
                ctx.beginPath(); ctx.moveTo(q[0][0], q[0][1]);
                for (let i = 1; i < 4; ++i) ctx.lineTo(q[i][0], q[i][1]);
                ctx.closePath(); ctx.fillStyle = style; ctx.fill();
            };
            quad(-s.half_len - 15, s.half_len + 15, -s.half_w - 4, s.half_w + 4, 'rgba(170,140,100,0.5)');
            quad(-s.half_len, s.half_len, -s.half_w, s.half_w, 'rgb(212,186,146)');
            for (let a = -s.half_len; a < s.half_len; a += 7) {                 // grader streaks
                quad(a, a + 7, -s.half_w + 2, -s.half_w + 3.2, 'rgba(150,124,92,0.35)');
                quad(a, a + 7, s.half_w - 3.2, s.half_w - 2, 'rgba(150,124,92,0.35)');
            }
            for (const end of [-1, 1]) {
                for (let b = -s.half_w + 2; b < s.half_w - 2; b += 3.2) {
                    const a0 = end * (s.half_len - 4), a1 = end * (s.half_len - 22);
                    quad(Math.min(a0, a1), Math.max(a0, a1), b, b + 1.6, 'rgba(245,242,230,0.85)');
                }
            }
            for (let a = -s.half_len + 40; a < s.half_len - 40; a += 30) quad(a, a + 15, -0.6, 0.6, 'rgba(245,242,230,0.6)');
        }

        // 4. tyre tracks: two wheel ruts
        for (const t of this.m_tracks) {
            for (const off of [-0.9, 0.9]) {
                const shifted = t.map(([x, z], i) => {
                    const a = t[Math.max(0, i - 1)], b = t[Math.min(t.length - 1, i + 1)];
                    const dx = b[0] - a[0], dz = b[1] - a[1], l = Math.hypot(dx, dz) || 1;
                    return [x - dz / l * off, z + dx / l * off];
                });
                line(shifted); ctx.strokeStyle = 'rgba(120,94,66,0.55)'; ctx.lineWidth = Math.max(1, 0.7 * S); ctx.stroke();
            }
        }

        // 5. oasis: damp sand ring, grass ring, mud edge
        {
            const o = this.m_oasis;
            const [ox, oy] = P(o.cx, o.cz), rad = (o.rmax + 55) * S;
            const gr = ctx.createRadialGradient(ox, oy, o.rmax * S * 0.6, ox, oy, rad);
            gr.addColorStop(0, 'rgba(96,112,58,0.95)');
            gr.addColorStop(0.45, 'rgba(120,124,70,0.7)');
            gr.addColorStop(0.75, 'rgba(150,126,90,0.45)');
            gr.addColorStop(1, 'rgba(150,126,90,0)');
            ctx.fillStyle = gr; ctx.fillRect(ox - rad, oy - rad, 2 * rad, 2 * rad);
            line(o.pts); ctx.closePath();
            ctx.strokeStyle = 'rgba(90,76,56,0.95)'; ctx.lineWidth = 4 * S; ctx.stroke();
            ctx.fillStyle = 'rgb(70,70,56)'; ctx.fill();
        }

        // 6. worn apron round the pad
        {
            const [x, y] = P(0, 0), rad = 24 * S;
            const gr = ctx.createRadialGradient(x, y, 0, x, y, rad);
            gr.addColorStop(0, 'rgba(170,146,110,0.8)');
            gr.addColorStop(1, 'rgba(170,146,110,0)');
            ctx.fillStyle = gr; ctx.fillRect(x - rad, y - rad, 2 * rad, 2 * rad);
        }

        // 7. soft shadows of palms, shrubs, boulders and tents (away from the sun)
        const shx = -SUN_DIR.x / SUN_DIR.y, shz = -SUN_DIR.z / SUN_DIR.y;
        const shadow = (x, z, h, r, a) => {
            const [px, py] = P(x + shx * h * 0.5, z + shz * h * 0.5);
            const rad = Math.max(1.2, r * S);
            const gr = ctx.createRadialGradient(px, py, 0, px, py, rad);
            gr.addColorStop(0, `rgba(60,36,16,${a})`);
            gr.addColorStop(1, 'rgba(60,36,16,0)');
            ctx.fillStyle = gr; ctx.fillRect(px - rad, py - rad, 2 * rad, 2 * rad);
        };
        for (const p of this.m_palms) shadow(p.x, p.z, p.h, 3.5, 0.4);
        for (const s of this.m_shrubs) if (!s.y) shadow(s.x, s.z, s.s, s.s * 1.3, 0.35);
        for (const r of this.m_rocks) if (r.s > 1) shadow(r.x, r.z, r.s, r.s * 1.4, 0.4);
        for (const t of this.m_tents) shadow(t.x, t.z, t.s * 1.4, t.s * 1.6, 0.45);

        return canvasTexture(c, this.m_world.renderer, false);
    }

    // ------------------------------------------------------------------
    // ground
    // ------------------------------------------------------------------

    #fn_pan() {
        const H = PAN_HALF_M;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-H, 0, -H, -H, 0, H, H, 0, H, H, 0, -H]), 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]), 2));
        geo.setIndex([0, 1, 2, 0, 2, 3]);           // counter-clockwise from above: normal up
        geo.computeBoundingSphere();
        const mat = new THREE.MeshLambertMaterial({
            map: this.#fn_panTexture(), polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4,
        });
        addGroundDetail(mat, this.m_detail, 6, 60);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = 'desert_pan';
        this.m_group.add(mesh);
    }

    /* one dune grid; p_near: the detailed inner grid (the far grid dips under it) */
    #fn_dunes(p_half, p_segs, p_name, p_near) {
        const N = p_segs, step = 2 * p_half / N, nv = N + 1;
        const Hs = new Float32Array(nv * nv);
        for (let i = 0; i < nv; ++i) {
            for (let j = 0; j < nv; ++j) {
                const x = -p_half + i * step, z = -p_half + j * step;
                let h = Math.hypot(x, z) <= DESERT_FLAT_RADIUS_M ? -0.4 : fn_desertHeightAt(x, z);
                if (!p_near) {
                    // hide under the near grid; meet it exactly at its edge
                    const m = Math.max(Math.abs(x), Math.abs(z));
                    h -= 4 * smoothstep(NEAR_HALF_M - 10, NEAR_HALF_M - 150, m);
                }
                Hs[i * nv + j] = h;
            }
        }
        const sample = (x, z) => {
            const fi = (x + p_half) / step, fj = (z + p_half) / step;
            if (fi < 0 || fj < 0 || fi >= N || fj >= N) return -1e9;
            const i = Math.floor(fi), j = Math.floor(fj), a = fi - i, b = fj - j;
            return (Hs[i * nv + j] * (1 - b) + Hs[i * nv + j + 1] * b) * (1 - a) +
                (Hs[(i + 1) * nv + j] * (1 - b) + Hs[(i + 1) * nv + j + 1] * b) * a;
        };
        // baked cast shadows: march from each vertex toward the sun
        const sh = Math.hypot(SUN_DIR.x, SUN_DIR.z), sx = SUN_DIR.x / sh, sz = SUN_DIR.z / sh;
        const rise = SUN_DIR.y / sh, mstep = Math.max(8, step * 0.8), steps = p_near ? 45 : 40;

        const pos = new Float32Array(nv * nv * 3), col = new Float32Array(nv * nv * 3);
        const c = new THREE.Color();
        const sand = new THREE.Color(0.88, 0.67, 0.44), crest = new THREE.Color(0.95, 0.77, 0.54);
        const trough = new THREE.Color(0.80, 0.61, 0.41), rock = new THREE.Color(0.62, 0.38, 0.24);
        const panSand = new THREE.Color(222 / 255, 178 / 255, 122 / 255);     // pan edge colour (#fn_panTexture)
        const rockLight = new THREE.Color(0.76, 0.55, 0.38);
        for (let i = 0; i < nv; ++i) {
            for (let j = 0; j < nv; ++j) {
                const k = i * nv + j, x = -p_half + i * step, z = -p_half + j * step, h = Hs[k];
                pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
                const hx = Hs[Math.min(nv - 1, i + 1) * nv + j] - Hs[Math.max(0, i - 1) * nv + j];
                const hz = Hs[i * nv + Math.min(nv - 1, j + 1)] - Hs[i * nv + Math.max(0, j - 1)];
                const slope = Math.hypot(hx, hz) / (2 * step);
                const r = Math.hypot(x, z);
                // dune sand: lighter high, darker and greyer in the troughs
                const rel = smoothstep(0, 45, h);
                c.copy(trough).lerp(sand, rel).lerp(crest, smoothstep(30, 60, h) * 0.6);
                c.offsetHSL(0, 0, 0.04 * (fbm(x / 300, z / 300, SEED + 51, 2) - 0.5));
                // where the dunes rise out of the pan, match the pan's sand
                c.lerp(panSand, 1 - smoothstep(DESERT_FLAT_RADIUS_M, DESERT_FLAT_RADIUS_M + 350, r));
                // mesas: red rock cliffs with light strata
                if (r > MESA_R0_M - 400 && h > 20 && slope > 0.5) {
                    const band = 0.5 + 0.5 * Math.sin(h / 9 + fbm(x / 400, z / 400, SEED + 52, 2) * 3);
                    c.copy(rock).lerp(rockLight, band * 0.7);
                } else if (r > MESA_R0_M - 400 && h > 120) {
                    c.copy(rockLight).lerp(sand, 0.3);       // mesa tops
                }
                // cast shadow
                let lit = 1;
                if (h > -0.1) {
                    for (let s = 1; s <= steps; ++s) {
                        const d = s * mstep;
                        if (sample(x + sx * d, z + sz * d) > h + rise * d + 0.3) { lit = 0; break; }
                    }
                }
                const shade = lit ? 1 : 0.62;
                col[k * 3] = c.r * shade; col[k * 3 + 1] = c.g * shade * 0.98; col[k * 3 + 2] = c.b * shade * 1.04;
            }
        }
        const idx = new Uint32Array(N * N * 6);
        let q = 0;
        for (let i = 0; i < N; ++i) {
            for (let j = 0; j < N; ++j) {
                const a = i * nv + j, b = a + 1, d = a + nv, e = d + 1;
                idx[q++] = a; idx[q++] = b; idx[q++] = d;
                idx[q++] = b; idx[q++] = e; idx[q++] = d;
            }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
        geo.setIndex(new THREE.BufferAttribute(idx, 1));
        geo.computeVertexNormals();
        geo.computeBoundingSphere();
        const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
        addGroundDetail(mat, this.m_detail, p_near ? 5 : 12, p_near ? 70 : 140);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = p_name;
        this.m_group.add(mesh);
    }

    #fn_oasisWater() {
        const o = this.m_oasis;
        const shape = new THREE.Shape();
        o.pts.forEach(([x, z], i) => (i ? shape.lineTo(z, x) : shape.moveTo(z, x)));   // (sx = z, sy = x)
        const geo = new THREE.ShapeGeometry(shape, 4);
        const p = geo.attributes.position;
        for (let k = 0; k < p.count; ++k) p.setXYZ(k, p.getY(k), 0.05, p.getX(k));
        for (let k = 0; k < geo.attributes.normal.count; ++k) geo.attributes.normal.setXYZ(k, 0, 1, 0);
        geo.computeBoundingSphere();
        const normals = new THREE.TextureLoader().load(WATER_NORMALS_URL);
        normals.wrapS = normals.wrapT = THREE.RepeatWrapping;
        normals.repeat.set(1 / 8, 1 / 8);
        const mat = new THREE.MeshPhongMaterial({
            color: 0x2f6a6a, specular: 0x3a4a48, shininess: 70,
            normalMap: normals, normalScale: new THREE.Vector2(0.3, 0.3),
            transparent: true, opacity: 0.9, side: THREE.DoubleSide,
            polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -12,
        });
        const water = new THREE.Mesh(geo, mat);
        water.name = 'desert_oasis';
        water.renderOrder = 2;
        this.m_group.add(water);
        this.m_water = water;
    }

    // ------------------------------------------------------------------
    // palms, shrubs, rocks, camp
    // ------------------------------------------------------------------

    /* unit date palm: leaning ringed trunk + 11 drooping fronds; height 1 */
    #fn_palmGeometry() {
        const parts = [];
        const colorize = (g, r, gg, b, jitter) => {
            const n = g.attributes.position.count, col = new Float32Array(n * 3);
            for (let k = 0; k < n; ++k) {
                const v = 1 + jitter * (hash2(k, 7, SEED + 61) - 0.5);
                col[k * 3] = r * v; col[k * 3 + 1] = gg * v; col[k * 3 + 2] = b * v;
            }
            g.setAttribute('color', new THREE.BufferAttribute(col, 3));
            return g;
        };
        // trunk: 5 stacked rings that lean and narrow
        const segs = 5;
        for (let s = 0; s < segs; ++s) {
            const t0 = s / segs, t1 = (s + 1) / segs;
            const cyl = new THREE.CylinderGeometry(0.026 - 0.006 * t1, 0.03 - 0.006 * t0, 1 / segs, 6, 1, true);
            const lean = (t) => 0.12 * t * t;
            const y = (t0 + t1) / 2;
            cyl.rotateX(Math.atan2(lean(t1) - lean(t0), 1 / segs));     // top leans to +z
            cyl.translate(0, y * 0.92, lean(y));
            parts.push(colorize(cyl, s % 2 ? 0.42 : 0.36, s % 2 ? 0.33 : 0.28, 0.22, 0.15));
        }
        // fronds
        const topY = 0.92, topZ = 0.12;
        const F = 11, L = 0.42, SEG = 5;
        for (let f = 0; f < F; ++f) {
            const yaw = f / F * Math.PI * 2 + (f % 2) * 0.2;
            const up = f % 3 === 0 ? 0.55 : 0.25;
            const pos = [], uv = [], nrm = [], idx = [];
            const dx = Math.cos(yaw), dz = Math.sin(yaw);
            for (let s = 0; s <= SEG; ++s) {
                const t = s / SEG;
                const along = L * t;
                const yy = topY + Math.sin(up) * along - 0.55 * along * along / L;
                const w = 0.06 * Math.sin(Math.PI * Math.min(1, t * 1.15)) + 0.004;
                const cx = dx * along * Math.cos(up), cz = topZ + dz * along * Math.cos(up);
                pos.push(cx - dz * w, yy - 0.012, cz + dx * w, cx + dz * w, yy - 0.012, cz - dx * w);
                uv.push(0, t, 1, t);
                nrm.push(0, 1, 0, 0, 1, 0);
                if (s < SEG) { const k = s * 2; idx.push(k, k + 2, k + 1, k + 1, k + 2, k + 3); }
            }
            const g = new THREE.BufferGeometry();
            g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
            g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
            g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
            g.setIndex(idx);
            parts.push(colorize(g, 0.30, 0.46, 0.18, 0.35));
        }
        return mergeBufferGeometries(parts);
    }

    #fn_palms() {
        if (!this.m_palms.length) return;
        const im = new THREE.InstancedMesh(this.#fn_palmGeometry(),
            new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }), this.m_palms.length);
        const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3();
        const col = new THREE.Color(), up = new THREE.Vector3(0, 1, 0);
        this.m_palms.forEach((p, i) => {
            q.setFromAxisAngle(up, p.yaw);
            m.compose(v.set(p.x, 0, p.z), q, s.setScalar(p.h).setY(p.h * (1 + p.lean * 0.2)));
            im.setMatrixAt(i, m);
            im.setColorAt(i, col.setRGB(0.9 + 0.2 * p.tone, 0.95 + 0.15 * p.tone, 0.9));
        });
        im.instanceMatrix.needsUpdate = true;
        im.instanceColor.needsUpdate = true;
        im.frustumCulled = false;
        im.name = 'desert_palms';
        im.userData.propPad = 6;             // frond reach (m)
        this.m_group.add(im);
    }

    #fn_shrubsAndRocks() {
        const m = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), s = new THREE.Vector3();
        const col = new THREE.Color(), up = new THREE.Vector3(0, 1, 0);
        if (this.m_shrubs.length) {
            const shrubs = new THREE.InstancedMesh(fn_crownGeometry(this.m_lite ? 0 : 1, SEED + 71, 0.8),
                new THREE.MeshLambertMaterial({ vertexColors: true }), this.m_shrubs.length);
            this.m_shrubs.forEach((b, i) => {
                q.setFromAxisAngle(up, b.tone * 6.283);
                m.compose(v.set(b.x, (b.y || 0) + b.s * 0.25, b.z), q, s.set(b.s * 1.2, b.s * 0.55, b.s));
                shrubs.setMatrixAt(i, m);
                if (b.lush) col.setRGB(0.24 + 0.08 * b.tone, 0.40 + 0.1 * b.tone, 0.16);
                else if (b.dead) col.setRGB(0.55 + 0.1 * b.tone, 0.46, 0.33);
                else col.setRGB(0.42 + 0.1 * b.tone, 0.45 + 0.08 * b.tone, 0.28);
                shrubs.setColorAt(i, col);
            });
            shrubs.instanceMatrix.needsUpdate = true;
            shrubs.instanceColor.needsUpdate = true;
            shrubs.frustumCulled = false;
            shrubs.name = 'desert_shrubs';
            shrubs.userData.propPad = 2.5;
            this.m_group.add(shrubs);
        }
        if (this.m_rocks.length) {
            let g = new THREE.DodecahedronGeometry(1, 0);
            g.deleteAttribute('normal'); g.deleteAttribute('uv');
            g = mergeVertices(g);
            const p = g.attributes.position;
            for (let k = 0; k < p.count; ++k) {
                const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
                const sN = 1 + 0.4 * (noise(x * 2 + 9, z * 2 + y * 2 + 9, SEED + 81) - 0.5);
                p.setXYZ(k, x * sN, Math.max(-0.3, y) * sN * 0.65, z * sN);
            }
            g.computeVertexNormals();
            const rocks = new THREE.InstancedMesh(g, new THREE.MeshLambertMaterial({ color: 0xffffff }), this.m_rocks.length);
            this.m_rocks.forEach((r, i) => {
                q.setFromAxisAngle(up, r.yaw);
                m.compose(v.set(r.x, r.y, r.z), q, s.set(r.s * (1 + 0.4 * r.tone), r.s, r.s));
                rocks.setMatrixAt(i, m);
                if (r.white) col.setRGB(0.95, 0.94, 0.9);
                else col.setRGB(0.50 + 0.15 * r.tone, 0.38 + 0.1 * r.tone, 0.28 + 0.06 * r.tone);
                rocks.setColorAt(i, col);
            });
            rocks.instanceMatrix.needsUpdate = true;
            rocks.instanceColor.needsUpdate = true;
            rocks.frustumCulled = false;
            rocks.name = 'desert_rocks';
            rocks.userData.propPad = 2.5;
            this.m_group.add(rocks);
        }
    }

    #fn_camp() {
        // canvas-striped fabric for the tents
        const c = canvas(64, 64), ctx = c.getContext('2d');
        for (let x = 0; x < 64; x += 8) {
            ctx.fillStyle = (x / 8) % 2 ? rgb(214, 196, 160) : rgb(196, 176, 140);
            ctx.fillRect(x, 0, 8, 64);
        }
        const fabric = canvasTexture(c, null, true);
        const tentGeo = new THREE.ConeGeometry(1, 1, 4, 1, false);
        tentGeo.rotateY(Math.PI / 4);
        tentGeo.translate(0, 0.5, 0);
        const tentMat = new THREE.MeshLambertMaterial({ map: fabric });
        for (const t of this.m_tents) {
            const tent = new THREE.Mesh(tentGeo, tentMat);
            tent.position.set(t.x, 0, t.z);
            tent.rotation.y = t.yaw;
            tent.scale.set(t.s * 1.3, t.s * 0.75, t.s);
            tent.name = 'desert_tent';
            tent.userData.propPad = 2 + t.s * 1.3;
            this.m_group.add(tent);
        }
        // windsock at the strip middle, blowing downwind (east)
        const s = this.m_strip;
        const wx = s.cx + s.nrm[0] * (s.half_w + 18), wz = s.cz + s.nrm[1] * (s.half_w + 18);
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, 6, 6),
            new THREE.MeshLambertMaterial({ color: 0xdddddd }));
        pole.position.set(wx, 3, wz);
        const sockGeo = new THREE.CylinderGeometry(0.45, 0.2, 3.2, 10, 4, true);
        const sc = new Float32Array(sockGeo.attributes.position.count * 3);
        for (let k = 0; k < sockGeo.attributes.position.count; ++k) {
            const band = Math.floor((sockGeo.attributes.position.getY(k) + 1.6) / 0.8);
            const orange = band % 2 === 0;
            sc[k * 3] = orange ? 0.98 : 0.95; sc[k * 3 + 1] = orange ? 0.45 : 0.95; sc[k * 3 + 2] = orange ? 0.10 : 0.95;
        }
        sockGeo.setAttribute('color', new THREE.BufferAttribute(sc, 3));
        const sock = new THREE.Mesh(sockGeo, new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }));
        sock.rotation.x = Math.PI / 2 - 0.15;              // lies along +z, droops a little
        sock.position.set(wx, 5.8, wz + 1.6);
        sock.name = 'desert_windsock';
        pole.userData.propPad = 1;
        sock.userData.propPad = 3.5;
        this.m_group.add(pole, sock);
    }
}
