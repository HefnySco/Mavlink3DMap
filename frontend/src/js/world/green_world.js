/* ********************************************************************************
*   Green world: procedural countryside for the greengrass scene (SL-0260)
*
*   Sky dome with sun, per-camera fog, a flat play area with fields, roads,
*   a pond and a landing pad, rolling hills and far mountains, and
*   instanced trees, bushes, rocks and grass. Every texture is drawn on a
*   canvas: the world needs no network assets.
*
*   Frame: x north, z east, y up, metres; origin = vehicle home.
*
*   SITL flies over a flat earth at home altitude, and the cannon ground
*   plane sits at y = 0. So the ground stays exactly flat at y = 0 inside
*   FLAT_RADIUS_M; hills start only outside it. A vehicle in the play area
*   never sinks into or floats over the terrain.
*
*   ?ground=classic on the page gives the old forest tile scene instead
*   (CGrassScene decides; see fn_greenClassicRequested).
*********************************************************************************** */

import * as THREE from 'three';
import { mergeBufferGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { PropIndex } from './prop_index.js';

export const FLAT_RADIUS_M = 1200;        // ground is exactly y = 0 inside this radius
const HILL_RAMP_M = 1000;                 // hills grow to full height over this distance
const PLAY_HALF_M = 1600;                 // half size of the detailed (textured) ground square
const MACRO_TEX_PX = 2048;                // macro texture: ~1.56 m per pixel
const OUTER_HALF_M = 5000;                // half size of the hills + mountains grid
const OUTER_SEGS = 320;
const MOUNTAIN_R0_M = 2500;               // mountain ring
const MOUNTAIN_R1_M = 3800;
const SEED = 1337;

const HORIZON_COLOR = new THREE.Color(0xc9dceb);
const ZENITH_COLOR = new THREE.Color(0x2f6fc0);
const GROUND_HAZE_COLOR = new THREE.Color(0x9fb3a6);
const SUN_DIR = new THREE.Vector3(-0.45, 0.62, 0.64).normalize();   // from the south-east, ~40 deg up

const WATER_NORMALS_URL = new URL('../../textures/waternormals.jpg', import.meta.url).href;

function _queryParam(name) {
    try {
        const v = new URLSearchParams(window.location.search || '').get(name);
        return v === null ? null : String(v).trim();
    } catch (_) { return null; }
}

/* ground style of the green scene: 'green' (default), 'desert' or 'classic'.
   ?ground=<style> wins; a page may preset window.groundStyle */
export function fn_groundStyle() {
    let v = (_queryParam('ground') || '').toLowerCase();
    if (!v && typeof window !== 'undefined' && window.groundStyle) v = String(window.groundStyle).toLowerCase();
    return (v === 'desert' || v === 'classic') ? v : 'green';
}

/* true when the URL asks for the old forest tile ground */
export function fn_greenClassicRequested() {
    return fn_groundStyle() === 'classic';
}

// ---------------------------------------------------------------------------
// deterministic noise
// ---------------------------------------------------------------------------

function _hash2(ix, iy, seed) {
    let h = Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(seed | 0, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    h ^= h >>> 16;
    return (h >>> 0) / 4294967296;
}

function _smooth(t) { return t * t * (3 - 2 * t); }

function _smoothstep(e0, e1, x) {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
}

/* value noise in [0,1); p_period > 0 makes it tile */
function _noise(x, y, seed, p_period = 0) {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = _smooth(x - ix), fy = _smooth(y - iy);
    let x0 = ix, x1 = ix + 1, y0 = iy, y1 = iy + 1;
    if (p_period > 0) {
        x0 = ((x0 % p_period) + p_period) % p_period; x1 = ((x1 % p_period) + p_period) % p_period;
        y0 = ((y0 % p_period) + p_period) % p_period; y1 = ((y1 % p_period) + p_period) % p_period;
    }
    const a = _hash2(x0, y0, seed), b = _hash2(x1, y0, seed);
    const c = _hash2(x0, y1, seed), d = _hash2(x1, y1, seed);
    return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
}

function _fbm(x, y, seed, octaves = 4, p_period = 0) {
    let sum = 0, amp = 0.5, norm = 0, f = 1;
    for (let o = 0; o < octaves; ++o) {
        sum += amp * _noise(x * f, y * f, seed + o * 101, p_period ? p_period * f : 0);
        norm += amp; amp *= 0.5; f *= 2;
    }
    return sum / norm;
}

function _rng(seed) {
    let a = seed >>> 0;
    return function () {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/* terrain height (m) at x north, z east; exactly 0 inside FLAT_RADIUS_M */
export function fn_greenHeightAt(x, z) {
    const r = Math.hypot(x, z);
    if (r <= FLAT_RADIUS_M) return 0;
    const ramp = _smoothstep(FLAT_RADIUS_M, FLAT_RADIUS_M + HILL_RAMP_M, r);
    const hills = 10 + 55 * _fbm(x / 900, z / 900, SEED + 7, 4);
    const ridge = 1 - Math.abs(2 * _fbm(x / 1400, z / 1400, SEED + 19, 5) - 1);
    const mtn = _smoothstep(MOUNTAIN_R0_M, MOUNTAIN_R1_M, r) * (260 + 560 * ridge * ridge);
    return ramp * hills + mtn;
}

// ---------------------------------------------------------------------------
// canvas helpers
// ---------------------------------------------------------------------------

function _canvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    return c;
}

function _canvasTexture(p_canvas, p_renderer, p_repeat = false) {
    const t = new THREE.CanvasTexture(p_canvas);
    if (p_repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    if (p_renderer) t.anisotropy = p_renderer.capabilities.getMaxAnisotropy();
    t.needsUpdate = true;
    return t;
}

function _rgb(r, g, b) { return `rgb(${r | 0},${g | 0},${b | 0})`; }

/* adds two-scale grain (world xz based) to a built-in material; the grain
   fades with camera distance, so its tiling never shows from altitude */
function _addGroundDetail(p_material, p_detail, p_scaleA_m, p_scaleB_m) {
    p_material.onBeforeCompile = (sh) => {
        sh.uniforms.tGroundDetail = { value: p_detail };
        sh.uniforms.uGroundDetailScale = { value: new THREE.Vector2(1 / p_scaleA_m, 1 / p_scaleB_m) };
        sh.vertexShader = 'varying vec2 vGroundXZ;\nvarying float vGroundDist;\n' + sh.vertexShader.replace(
            '#include <begin_vertex>',
            '#include <begin_vertex>\n vGroundXZ = (modelMatrix * vec4(transformed, 1.0)).xz;\n' +
            ' vGroundDist = length((modelViewMatrix * vec4(transformed, 1.0)).xyz);');
        sh.fragmentShader = 'uniform sampler2D tGroundDetail;\nuniform vec2 uGroundDetailScale;\n' +
            'varying vec2 vGroundXZ;\nvarying float vGroundDist;\n' +
            sh.fragmentShader.replace('#include <color_fragment>',
                '#include <color_fragment>\n{\n' +
                ' float fa = 1.0 - smoothstep(40.0, 260.0, vGroundDist);\n' +
                ' float fb = 1.0 - smoothstep(150.0, 900.0, vGroundDist);\n' +
                ' float d1 = texture2D(tGroundDetail, vGroundXZ * uGroundDetailScale.x).r - 0.5;\n' +
                ' vec2 rb = mat2(0.8, -0.6, 0.6, 0.8) * vGroundXZ * uGroundDetailScale.y;\n' +
                ' float d2 = texture2D(tGroundDetail, rb + 0.37).g - 0.5;\n' +
                ' diffuseColor.rgb *= (1.0 + d1 * 0.9 * fa) * (1.0 + d2 * 0.4 * fb);\n}');
    };
    p_material.customProgramCacheKey = () => 'green_ground_detail_v2';
}

/* sky dome with sun + fog that fit each camera's far plane; returns the fog */
export function fn_makeSky(p_world, { zenith, horizon, ground, sunDir, fogNearMax = 1300, name = 'sky' }) {
    const scene = p_world.v_scene;
    const r = p_world.renderer;
    if (r) r.setClearColor(horizon);

    const fog = new THREE.Fog(horizon.clone(), fogNearMax, 6250);
    scene.fog = fog;

    const mat = new THREE.ShaderMaterial({
        uniforms: {
            uZenith: { value: zenith },
            uHorizon: { value: horizon },
            uGround: { value: ground },
            uSunDir: { value: sunDir },
        },
        vertexShader: `
            varying vec3 vDir;
            void main() {
                vDir = normalize(position);
                gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
            }`,
        fragmentShader: `
            uniform vec3 uZenith, uHorizon, uGround, uSunDir;
            varying vec3 vDir;
            void main() {
                vec3 d = normalize(vDir);
                float h = d.y;
                vec3 col = h >= 0.0
                    ? mix(uHorizon, uZenith, pow(clamp(h, 0.0, 1.0), 0.55))
                    : mix(uHorizon, uGround, clamp(-h * 6.0, 0.0, 1.0));
                float s = max(dot(d, uSunDir), 0.0);
                col += vec3(1.0, 0.92, 0.75) * (pow(s, 8.0) * 0.18 + pow(s, 64.0) * 0.35);
                col = mix(col, vec3(1.0, 0.98, 0.9), smoothstep(0.9993, 0.9997, s));
                gl_FragColor = vec4(col, 1.0);
            }`,
        side: THREE.BackSide,
        depthTest: false,
        depthWrite: false,
        fog: false,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), mat);
    sky.name = name;
    sky.renderOrder = -1000;
    sky.frustumCulled = false;
    scene.add(sky);

    // views use different far planes (5000 m main view, 1000 m vehicle
    // cameras): fit the sky dome and the fog to each camera
    const prev = scene.onBeforeRender;
    scene.onBeforeRender = (renderer, p_scene, camera, target) => {
        if (typeof prev === 'function') prev(renderer, p_scene, camera, target);
        const far = camera.far || 5000;
        sky.position.copy(camera.position);
        sky.scale.setScalar(far * 0.9);
        sky.updateMatrixWorld();
        fog.near = Math.min(fogNearMax, far * 0.25);
        fog.far = far * 1.25;      // ~80% haze at the far plane, the sky dome hides the rest
    };
    return fog;
}

/* 14 m concrete landing pad (ring + H) at home; returns the mesh */
export function fn_makeHelipad(p_renderer, p_seed = SEED, p_tint = [168, 166, 160]) {
    const N = 512, c = _canvas(N, N), ctx = c.getContext('2d');
    const img = ctx.createImageData(N, N), d = img.data;
    for (let y = 0; y < N; ++y) {
        for (let x = 0; x < N; ++x) {
            const k = (y * N + x) * 4;
            const n = 0.82 + 0.12 * _fbm(x / 20, y / 20, p_seed + 81, 3) + 0.08 * _hash2(x, y, p_seed + 82);
            d[k] = p_tint[0] * n; d[k + 1] = p_tint[1] * n; d[k + 2] = p_tint[2] * n; d[k + 3] = 255;
        }
    }
    ctx.putImageData(img, 0, 0);
    // slab joints
    ctx.strokeStyle = 'rgba(60,60,60,0.5)'; ctx.lineWidth = 2;
    for (let s = N / 4; s < N; s += N / 4) {
        ctx.beginPath(); ctx.moveTo(s, 0); ctx.lineTo(s, N); ctx.moveTo(0, s); ctx.lineTo(N, s); ctx.stroke();
    }
    // yellow ring + white H
    ctx.strokeStyle = 'rgb(236,190,40)'; ctx.lineWidth = 22;
    ctx.beginPath(); ctx.arc(N / 2, N / 2, N * 0.38, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = 'rgb(245,245,240)';
    ctx.fillRect(N * 0.33, N * 0.27, N * 0.08, N * 0.46);
    ctx.fillRect(N * 0.59, N * 0.27, N * 0.08, N * 0.46);
    ctx.fillRect(N * 0.33, N * 0.46, N * 0.34, N * 0.08);
    // tyre marks
    ctx.strokeStyle = 'rgba(30,30,30,0.18)'; ctx.lineWidth = 10;
    ctx.beginPath(); ctx.arc(N * 0.55, N * 0.6, N * 0.3, 0.3, 1.6); ctx.stroke();
    // edge stripes
    ctx.strokeStyle = 'rgba(245,245,240,0.9)'; ctx.lineWidth = 10;
    ctx.strokeRect(8, 8, N - 16, N - 16);

    const tex = _canvasTexture(c, p_renderer, false);
    const size = 14;
    const geo = new THREE.PlaneGeometry(size, size);
    geo.rotateX(-Math.PI / 2);
    geo.rotateY(-Math.PI / 2);      // H reads upright for a pilot facing north
    const mat = new THREE.MeshLambertMaterial({
        map: tex, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -16,
    });
    const pad = new THREE.Mesh(geo, mat);
    pad.position.set(0, 0.015, 0);
    pad.name = 'home_pad';
    pad.renderOrder = 1;
    return pad;
}

/* lumpy round crown (icosahedron) with darker underside vertex colours */
export function fn_crownGeometry(p_detail, p_seed, p_lump) {
    let g = new THREE.IcosahedronGeometry(1, p_detail);
    g.deleteAttribute('normal');
    g.deleteAttribute('uv');
    g = mergeVertices(g);
    const p = g.attributes.position, col = new Float32Array(p.count * 3);
    for (let k = 0; k < p.count; ++k) {
        const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
        const n = _noise(x * 2.2 + 3, z * 2.2 + y * 1.7 + 3, p_seed);
        const s = 1 + p_lump * (n - 0.5);
        p.setXYZ(k, x * s, y * s * (y < 0 ? 0.7 : 1), z * s);
        const shade = 0.55 + 0.45 * _smoothstep(-1, 0.9, y) + 0.1 * (_hash2(k, 1, p_seed) - 0.5);
        col[k * 3] = col[k * 3 + 1] = col[k * 3 + 2] = shade;
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.computeVertexNormals();
    return g;
}

/* distance (m) from (x, z) to a polyline of [x, z] points */
export function fn_distToPolyline(x, z, pts) {
    let best = Infinity;
    for (let i = 0; i + 1 < pts.length; ++i) {
        const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
        const minx = Math.min(ax, bx) - best, maxx = Math.max(ax, bx) + best;
        if (x < minx || x > maxx) continue;
        const minz = Math.min(az, bz) - best, maxz = Math.max(az, bz) + best;
        if (z < minz || z > maxz) continue;
        const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / l2));
        const d = Math.hypot(x - (ax + dx * t), z - (az + dz * t));
        if (d < best) best = d;
    }
    return best;
}

// ---------------------------------------------------------------------------

/* shared helpers for other procedural worlds (desert_world.js) */
export const GroundKit = {
    hash2: _hash2, smoothstep: _smoothstep, noise: _noise, fbm: _fbm, rng: _rng,
    canvas: _canvas, canvasTexture: _canvasTexture, rgb: _rgb, addGroundDetail: _addGroundDetail,
};

export class GreenWorld {

    /**
     * @param p_world C_World (v_scene, renderer)
     * @param p_opts  { lite }: lite = render-farm level of detail (SL-0263)
     */
    constructor(p_world, p_opts = {}) {
        this.m_world = p_world;
        this.m_lite = !!p_opts.lite;
        this.m_props = null;       // PropIndex, built on the first clear call
        this.m_group = new THREE.Group();
        this.m_group.name = 'green_world';
        this.m_flatRadius = FLAT_RADIUS_M;
        this.m_rand = _rng(SEED);
        this.m_lastMs = performance.now();
        this.m_roads = [];         // { pts: [[x,z]...], half_m }
        this.m_pond = null;        // { cx, cz, pts: [[x,z]...], rmax }
        this.m_fields = [];        // { corners: [[x,z] x4], type }
        this.m_trees = [];         // { x, z, y, h, r, kind, tone }
        this.m_bushes = [];
        this.m_rocks = [];
        this.m_clouds = [];
        this.m_water = null;
        this.m_sky = null;
        this.m_fog = null;
        this.m_loaded = false;
    }

    fn_load() {
        if (this.m_loaded) return;
        this.m_loaded = true;
        const t0 = performance.now();
        const scene = this.m_world.v_scene;

        this.#fn_sky(scene);
        this.#fn_lights();
        this.#fn_layout();
        this.#fn_placeVegetation();
        this.#fn_ground();
        this.#fn_hills();
        this.#fn_roads();
        this.#fn_pond();
        this.#fn_pad();
        this.#fn_trees();
        this.#fn_rocks();
        this.#fn_grass();
        this.#fn_clouds();

        scene.add(this.m_group);
        console.log(`[green] countryside built in ${(performance.now() - t0).toFixed(0)} ms: ` +
            `${this.m_trees.length} trees, ${this.m_bushes.length} bushes, ${this.m_rocks.length} rocks, ` +
            `${this.m_fields.length} fields`);
    }

    /* per frame: water ripples and clouds drift */
    fn_update() {
        const now = performance.now();
        const dt = Math.min(0.1, (now - this.m_lastMs) / 1000);
        this.m_lastMs = now;
        if (this.m_water) {
            const m = this.m_water.material.normalMap;
            m.offset.x += dt * 0.010;
            m.offset.y += dt * 0.006;
        }
        for (const c of this.m_clouds) {
            c.position.z += dt * 3.0;              // light wind to the east
            if (c.position.z > 4200) c.position.z -= 8400;
        }
    }

    /* terrain height (m) at x north, z east */
    fn_heightAt(x, z) { return fn_greenHeightAt(x, z); }

    /* clear zones (SL-0263): hide the decoration that reaches into them */
    fn_clearCircle(x, z, r_m) { return this.#fn_propIndex().fn_clearCircle(x, z, r_m); }
    fn_clearPolygon(pts, margin_m = 0) { return this.#fn_propIndex().fn_clearPolygon(pts, margin_m); }
    #fn_propIndex() {
        if (!this.m_props) this.m_props = new PropIndex(this.m_group);
        return this.m_props;
    }

    /* true when (x, z) is clear of the pad, the roads and the pond by p_margin_m */
    fn_isFreeSpot(x, z, p_margin_m = 0) {
        if (Math.hypot(x, z) < 30 + p_margin_m) return false;
        for (const road of this.m_roads) {
            if (fn_distToPolyline(x, z, road.pts) < road.half_m + 2 + p_margin_m) return false;
        }
        if (this.m_pond) {
            const d = Math.hypot(x - this.m_pond.cx, z - this.m_pond.cz);
            if (d < this.m_pond.rmax + 6 + p_margin_m) return false;
        }
        return true;
    }

    // ------------------------------------------------------------------
    // sky, fog, light
    // ------------------------------------------------------------------

    #fn_sky(scene) {
        this.m_fog = fn_makeSky(this.m_world, {
            zenith: ZENITH_COLOR, horizon: HORIZON_COLOR, ground: GROUND_HAZE_COLOR,
            sunDir: SUN_DIR, name: 'green_sky',
        });
    }

    #fn_lights() {
        const scene = this.m_world.v_scene;
        const amb = new THREE.AmbientLight(0xffffff, 0.28);
        const hemi = new THREE.HemisphereLight(0xcfe2ff, 0x4f5f33, 0.42);
        const sun = new THREE.DirectionalLight(0xfff1dc, 0.7);
        sun.position.copy(SUN_DIR).multiplyScalar(1000);
        scene.add(amb, hemi, sun);
    }

    // ------------------------------------------------------------------
    // layout: roads, pond, fields (pure data, used by textures and meshes)
    // ------------------------------------------------------------------

    #fn_layout() {
        const rnd = this.m_rand;

        // main asphalt road, east-west, ~170 m north of home
        const main = [];
        for (let z = -2800; z <= 2800; z += 20) {
            main.push([170 + 70 * Math.sin(z / 430) + 22 * Math.sin(z / 160 + 1.3), z]);
        }
        this.m_roads.push({ pts: main, half_m: 3.4, kind: 'asphalt' });

        // country road, north-south, ~420 m west of home
        const side = [];
        for (let x = -2800; x <= 2800; x += 20) {
            side.push([x, -420 + 90 * Math.sin(x / 520 + 0.4) + 18 * Math.sin(x / 140)]);
        }
        this.m_roads.push({ pts: side, half_m: 2.8, kind: 'asphalt' });

        // dirt track from the pad to the main road
        const roadX = main.reduce((best, p) => (Math.abs(p[1] - 60) < Math.abs(best[1] - 60) ? p : best), main[0])[0];
        const track = [];
        for (let i = 0; i <= 24; ++i) {
            const t = i / 24;
            const x = 9 + (roadX - 9) * t;
            const z = 60 * t * t + 10 * Math.sin(t * Math.PI);
            track.push([x, z]);
        }
        this.m_roads.push({ pts: track, half_m: 1.8, kind: 'dirt' });

        // a farm track east-west south of home
        const farm = [];
        for (let z = -380; z <= 1100; z += 20) farm.push([-260 + 30 * Math.sin(z / 230), z]);
        this.m_roads.push({ pts: farm, half_m: 1.8, kind: 'dirt' });

        // pond south-east of home
        const pcx = -430, pcz = 360;
        const pts = [];
        let rmax = 0;
        for (let i = 0; i < 56; ++i) {
            const a = i / 56 * Math.PI * 2;
            const rr = 48 + 26 * _fbm(Math.cos(a) * 1.6 + 5, Math.sin(a) * 1.6 + 5, SEED + 3, 3) + 14 * Math.sin(a * 2 + 0.5);
            rmax = Math.max(rmax, rr);
            pts.push([pcx + Math.cos(a) * rr, pcz + Math.sin(a) * rr * 1.35]);
        }
        this.m_pond = { cx: pcx, cz: pcz, pts, rmax: rmax * 1.35 };

        // fields: a rotated, uneven grid of parcels
        const ang = 0.21, ca = Math.cos(ang), sa = Math.sin(ang);
        const cuts = (lo, hi, min, span) => {
            const out = [lo];
            let p = lo;
            while (p < hi) { p += min + rnd() * span; out.push(p); }
            return out;
        };
        const us = cuts(-2000, 2000, 110, 140);
        const vs = cuts(-2000, 2000, 90, 120);
        const types = [
            ['meadow', 0.22], ['wheat', 0.18], ['plough', 0.14], ['crop', 0.18],
            ['fallow', 0.10], ['forest', 0.10], ['orchard', 0.08],
        ];
        const pick = () => {
            let r = rnd();
            for (const [t, p] of types) { if ((r -= p) < 0) return t; }
            return 'meadow';
        };
        for (let i = 0; i + 1 < us.length; ++i) {
            for (let j = 0; j + 1 < vs.length; ++j) {
                const inset = 2.5;
                const u0 = us[i] + inset, u1 = us[i + 1] - inset;
                const v0 = vs[j] + inset, v1 = vs[j + 1] - inset;
                const corners = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(
                    ([u, v]) => [u * ca - v * sa, u * sa + v * ca]);
                const cx = corners.reduce((s, p) => s + p[0], 0) / 4;
                const cz = corners.reduce((s, p) => s + p[1], 0) / 4;
                if (corners.some(([x, z]) => Math.abs(x) > PLAY_HALF_M + 60 || Math.abs(z) > PLAY_HALF_M + 60)) continue;
                const rHome = Math.hypot(cx, cz);
                let type = rHome < 240 ? 'meadow' : pick();
                if (type === 'forest' && rHome < 420) type = 'meadow';
                this.m_fields.push({
                    corners, type, cx, cz, ang,
                    hedge: [rnd() < 0.3, rnd() < 0.3, rnd() < 0.2, rnd() < 0.2],
                    tone: rnd(),
                });
            }
        }
    }

    // ------------------------------------------------------------------
    // vegetation placement (data); textures paint their shadows
    // ------------------------------------------------------------------

    #fn_placeVegetation() {
        const rnd = this.m_rand;
        const addTree = (x, z, kind, h, r) => {
            if (!this.fn_isFreeSpot(x, z, r * 0.6)) return;
            const y = fn_greenHeightAt(x, z);
            this.m_trees.push({ x, z, y, h, r, kind, tone: rnd() });
        };
        const lerp2 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];

        for (const f of this.m_fields) {
            const [c0, c1, c2, c3] = f.corners;
            if (f.type === 'forest') {
                for (let a = 0.02; a < 1; a += 0.055) {
                    for (let b = 0.02; b < 1; b += 0.055) {
                        if (rnd() < 0.18) continue;
                        const ta = Math.min(0.99, a + (rnd() - 0.5) * 0.05);
                        const tb = Math.min(0.99, b + (rnd() - 0.5) * 0.05);
                        const [x, z] = lerp2(lerp2(c0, c1, ta), lerp2(c3, c2, ta), tb);
                        const conif = _fbm(x / 160, z / 160, SEED + 11, 2) > 0.5;
                        const h = (conif ? 14 : 11) + rnd() * 9;
                        addTree(x, z, conif ? 1 : 0, h, (conif ? 0.22 : 0.36) * h);
                    }
                }
            } else if (f.type === 'orchard') {
                for (let a = 0.08; a < 0.95; a += 0.07) {
                    for (let b = 0.08; b < 0.95; b += 0.09) {
                        const [x, z] = lerp2(lerp2(c0, c1, a), lerp2(c3, c2, a), b);
                        const h = 4 + rnd() * 1.5;
                        addTree(x, z, 0, h, 0.55 * h);
                    }
                }
            } else if (f.type === 'meadow' && Math.hypot(f.cx, f.cz) > 120) {
                const n = Math.floor(rnd() * 4);
                for (let k = 0; k < n; ++k) {
                    const [x, z] = lerp2(lerp2(c0, c1, 0.15 + rnd() * 0.7), lerp2(c3, c2, 0.15 + rnd() * 0.7), 0.15 + rnd() * 0.7);
                    const h = 9 + rnd() * 8;
                    addTree(x, z, 0, h, 0.42 * h);
                }
            }
            // hedgerows along chosen parcel edges
            const edges = [[c0, c1], [c1, c2], [c2, c3], [c3, c0]];
            for (let e = 0; e < 4; ++e) {
                if (!f.hedge[e]) continue;
                const [p, q] = edges[e];
                const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
                for (let s = 0; s < len; s += 4.5) {
                    if (_noise(s / 25, e * 7 + f.tone * 50, SEED + 5) < 0.35) continue;   // gaps
                    const [x, z] = lerp2(p, q, s / len);
                    const ox = x + (rnd() - 0.5) * 1.2, oz = z + (rnd() - 0.5) * 1.2;
                    if (rnd() < 0.09) {
                        const h = 10 + rnd() * 8;
                        addTree(ox, oz, rnd() < 0.2 ? 1 : 0, h, 0.4 * h);
                    } else if (this.fn_isFreeSpot(ox, oz, 0.5)) {
                        this.m_bushes.push({ x: ox, z: oz, y: fn_greenHeightAt(ox, oz), s: 1.4 + rnd() * 1.4, tone: rnd() });
                    }
                }
            }
        }

        // poplar rows along the country road
        const side = this.m_roads[1];
        for (let i = 0; i < side.pts.length - 1; ++i) {
            const [x0, z0] = side.pts[i], [x1, z1] = side.pts[i + 1];
            const len = Math.hypot(x1 - x0, z1 - z0);
            const nx = -(z1 - z0) / len, nz = (x1 - x0) / len;
            for (let s = 0; s < len; s += 10) {
                const t = s / len;
                const x = x0 + (x1 - x0) * t, z = z0 + (z1 - z0) * t;
                if (Math.abs(x) > 1150) continue;
                for (const sgn of [-1, 1]) {
                    const px = x + nx * sgn * 7, pz = z + nz * sgn * 7;
                    const h = 16 + rnd() * 6;
                    if (this.fn_isFreeSpot(px, pz, 0)) {
                        this.m_trees.push({ x: px, z: pz, y: fn_greenHeightAt(px, pz), h, r: 0.17 * h, kind: 2, tone: rnd() });
                    }
                }
            }
        }

        // willows and reeds around the pond
        if (this.m_pond) {
            const p = this.m_pond;
            for (let i = 0; i < p.pts.length; i += 3) {
                if (rnd() < 0.4) continue;
                const [x, z] = p.pts[i];
                const dx = x - p.cx, dz = z - p.cz, d = Math.hypot(dx, dz);
                const px = x + dx / d * 10, pz = z + dz / d * 10;
                const h = 8 + rnd() * 5;
                this.m_trees.push({ x: px, z: pz, y: 0, h, r: 0.55 * h, kind: 0, tone: rnd() });
            }
        }

        // forest on the hills
        for (let k = 0, nHill = 0; k < 9000 && nHill < 3500; ++k) {
            const a = rnd() * Math.PI * 2;
            const r = FLAT_RADIUS_M + 150 + rnd() * 2300;
            const x = Math.cos(a) * r, z = Math.sin(a) * r;
            if (_fbm(x / 600, z / 600, SEED + 23, 3) < 0.52) continue;
            const y = fn_greenHeightAt(x, z);
            if (y > 260) continue;
            const conif = rnd() < 0.6;
            const h = 12 + rnd() * 10;
            this.m_trees.push({ x, z, y, h, r: (conif ? 0.24 : 0.38) * h, kind: conif ? 1 : 0, tone: rnd(), far: true });
            ++nHill;
        }

        // field stones and boulders
        for (let k = 0; k < 260; ++k) {
            const x = (rnd() * 2 - 1) * (FLAT_RADIUS_M - 50), z = (rnd() * 2 - 1) * (FLAT_RADIUS_M - 50);
            if (!this.fn_isFreeSpot(x, z, 2)) continue;
            this.m_rocks.push({ x, z, y: fn_greenHeightAt(x, z), s: 0.4 + Math.pow(rnd(), 3) * 2.6, tone: rnd(), yaw: rnd() * 6.28 });
        }
        // rocks near the pad, small, for close cameras
        for (let k = 0; k < 24; ++k) {
            const a = rnd() * Math.PI * 2, r = 32 + rnd() * 50;
            const x = Math.cos(a) * r, z = Math.sin(a) * r;
            if (!this.fn_isFreeSpot(x, z, 1)) continue;
            this.m_rocks.push({ x, z, y: 0, s: 0.25 + rnd() * 0.5, tone: rnd(), yaw: rnd() * 6.28 });
        }
        for (let k = 0; k < 500; ++k) {
            const a = rnd() * Math.PI * 2, r = FLAT_RADIUS_M + 200 + rnd() * 2600;
            const x = Math.cos(a) * r, z = Math.sin(a) * r;
            this.m_rocks.push({ x, z, y: fn_greenHeightAt(x, z), s: 1.5 + rnd() * 5, tone: rnd(), yaw: rnd() * 6.28 });
        }
    }

    // ------------------------------------------------------------------
    // textures
    // ------------------------------------------------------------------

    /* tiling grain: r = fine blades, g = coarse clumps (both mean ~0.5) */
    #fn_detailTexture() {
        const N = 256, c = _canvas(N, N), ctx = c.getContext('2d');
        const img = ctx.createImageData(N, N), d = img.data;
        for (let y = 0; y < N; ++y) {
            for (let x = 0; x < N; ++x) {
                const k = (y * N + x) * 4;
                const fine = 0.55 * _fbm(x / 4, y / 4, SEED + 31, 3, 64) + 0.45 * _hash2(x, y, SEED + 32);
                const coarse = _fbm(x / 32, y / 32, SEED + 33, 4, 8);
                d[k] = 255 * Math.min(1, Math.max(0, (fine - 0.5) * 1.6 + 0.5));
                d[k + 1] = 255 * Math.min(1, Math.max(0, (coarse - 0.5) * 1.8 + 0.5));
                d[k + 2] = 128;
                d[k + 3] = 255;
            }
        }
        ctx.putImageData(img, 0, 0);
        return _canvasTexture(c, this.m_world.renderer, true);
    }

    #fn_macroTexture() {
        const N = MACRO_TEX_PX, S = N / (2 * PLAY_HALF_M);      // px per metre
        const c = _canvas(N, N), ctx = c.getContext('2d');
        const P = (x, z) => [(z + PLAY_HALF_M) * S, (PLAY_HALF_M - x) * S];
        const rnd = _rng(SEED + 99);

        // 1. base meadow: low-res fbm colour field, scaled up
        {
            const M = 512, lc = _canvas(M, M), lctx = lc.getContext('2d');
            const img = lctx.createImageData(M, M), d = img.data;
            for (let y = 0; y < M; ++y) {
                for (let x = 0; x < M; ++x) {
                    const k = (y * M + x) * 4;
                    const n1 = _fbm(x / 60, y / 60, SEED + 41, 4);
                    const n2 = _fbm(x / 14, y / 14, SEED + 42, 3);
                    const dry = _smoothstep(0.45, 0.75, n1);
                    const r = 74 + 50 * dry + 18 * (n2 - 0.5);
                    const g = 96 + 22 * dry + 24 * (n2 - 0.5);
                    const b = 50 + 12 * dry + 10 * (n2 - 0.5);
                    d[k] = r; d[k + 1] = g; d[k + 2] = b; d[k + 3] = 255;
                }
            }
            lctx.putImageData(img, 0, 0);
            ctx.imageSmoothingEnabled = true;
            ctx.drawImage(lc, 0, 0, N, N);
        }

        // 2. fields
        for (const f of this.m_fields) {
            const pts = f.corners.map(([x, z]) => P(x, z));
            ctx.save();
            ctx.beginPath();
            ctx.moveTo(pts[0][0], pts[0][1]);
            for (let i = 1; i < 4; ++i) ctx.lineTo(pts[i][0], pts[i][1]);
            ctx.closePath();
            ctx.clip();
            const t = f.tone;
            const rowDir = [pts[1][0] - pts[0][0], pts[1][1] - pts[0][1]];
            const rowLen = Math.hypot(rowDir[0], rowDir[1]);
            const rx = rowDir[0] / rowLen, ry = rowDir[1] / rowLen;
            const rows = (spacingPx, color, widthPx) => {
                ctx.strokeStyle = color; ctx.lineWidth = widthPx;
                const span = 600 * S;
                const cx = (pts[0][0] + pts[2][0]) / 2, cy = (pts[0][1] + pts[2][1]) / 2;
                ctx.beginPath();
                for (let s = -span; s <= span; s += spacingPx) {
                    const ox = cx - ry * s, oy = cy + rx * s;
                    ctx.moveTo(ox - rx * span, oy - ry * span);
                    ctx.lineTo(ox + rx * span, oy + ry * span);
                }
                ctx.stroke();
            };
            switch (f.type) {
                case 'wheat':
                    ctx.fillStyle = _rgb(178 + 30 * t, 150 + 25 * t, 72); ctx.fill();
                    rows(2.2, 'rgba(120,96,40,0.35)', 0.8);
                    break;
                case 'plough':
                    ctx.fillStyle = _rgb(108 + 20 * t, 82 + 12 * t, 58); ctx.fill();
                    rows(1.6, 'rgba(60,44,30,0.55)', 0.7);
                    break;
                case 'crop':
                    ctx.fillStyle = _rgb(96, 78, 52); ctx.fill();
                    rows(2.4, _rgb(70 + 30 * t, 128 + 20 * t, 50), 1.5);
                    break;
                case 'fallow':
                    ctx.fillStyle = _rgb(128 + 20 * t, 124 + 10 * t, 76); ctx.fill();
                    break;
                case 'forest':
                    ctx.fillStyle = _rgb(38, 62, 30); ctx.fill();
                    break;
                case 'orchard':
                    ctx.fillStyle = _rgb(92, 120, 56); ctx.fill();
                    rows(6.0 * S, 'rgba(70,64,40,0.35)', 1.6 * S);
                    break;
                default: // meadow, mown stripes
                    ctx.fillStyle = `rgba(${96 + 20 * t},${132 + 10 * t},60,0.35)`; ctx.fill();
                    if (t > 0.4) rows(12 * S, 'rgba(150,180,90,0.12)', 6 * S);
                    break;
            }
            // soft blotches for variation inside the field
            for (let k = 0; k < 6; ++k) {
                const a = rnd(), b = rnd();
                const x = pts[0][0] + (pts[1][0] - pts[0][0]) * a + (pts[3][0] - pts[0][0]) * b;
                const y = pts[0][1] + (pts[1][1] - pts[0][1]) * a + (pts[3][1] - pts[0][1]) * b;
                const rad = (20 + rnd() * 50) * S;
                const gr = ctx.createRadialGradient(x, y, 0, x, y, rad);
                const dark = rnd() < 0.5;
                gr.addColorStop(0, dark ? 'rgba(0,0,0,0.12)' : 'rgba(255,240,200,0.10)');
                gr.addColorStop(1, 'rgba(0,0,0,0)');
                ctx.fillStyle = gr;
                ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
            }
            ctx.restore();
            // field edge: a darker grass margin
            ctx.strokeStyle = 'rgba(60,80,36,0.3)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(pts[0][0], pts[0][1]);
            for (let i = 1; i < 4; ++i) ctx.lineTo(pts[i][0], pts[i][1]);
            ctx.closePath();
            ctx.stroke();
        }

        // 3. worn ground around the pad
        {
            const [x, y] = P(0, 0), rad = 26 * S;
            const gr = ctx.createRadialGradient(x, y, 0, x, y, rad);
            gr.addColorStop(0, 'rgba(146,138,104,0.7)');
            gr.addColorStop(0.5, 'rgba(128,132,86,0.35)');
            gr.addColorStop(1, 'rgba(120,130,80,0)');
            ctx.fillStyle = gr;
            ctx.fillRect(x - rad, y - rad, rad * 2, rad * 2);
        }

        // 4. road shoulders (the road ribbons go on top)
        for (const road of this.m_roads) {
            ctx.strokeStyle = road.kind === 'dirt' ? 'rgba(120,104,70,0.8)' : 'rgba(110,104,84,0.85)';
            ctx.lineWidth = (road.half_m * 2 + 3) * S;
            ctx.lineJoin = 'round'; ctx.lineCap = 'round';
            ctx.beginPath();
            road.pts.forEach(([x, z], i) => { const [px, py] = P(x, z); if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
            ctx.stroke();
        }

        // 5. pond shore: mud and lush grass rings
        if (this.m_pond) {
            const path = () => {
                ctx.beginPath();
                this.m_pond.pts.forEach(([x, z], i) => { const [px, py] = P(x, z); if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py); });
                ctx.closePath();
            };
            ctx.lineJoin = 'round';
            path(); ctx.strokeStyle = 'rgba(52,92,38,0.8)'; ctx.lineWidth = 16 * S; ctx.stroke();
            path(); ctx.strokeStyle = 'rgba(92,80,58,0.95)'; ctx.lineWidth = 5 * S; ctx.stroke();
            path(); ctx.fillStyle = 'rgb(60,62,48)'; ctx.fill();
        }

        // 6. soft tree and bush shadows, cast away from the sun
        const shx = -SUN_DIR.x / SUN_DIR.y, shz = -SUN_DIR.z / SUN_DIR.y;
        const shadow = (x, z, h, r, a) => {
            if (Math.abs(x) > PLAY_HALF_M || Math.abs(z) > PLAY_HALF_M) return;
            const [px, py] = P(x + shx * h * 0.45, z + shz * h * 0.45);
            const rad = Math.max(1.2, r * 1.15 * S);
            const gr = ctx.createRadialGradient(px, py, 0, px, py, rad);
            gr.addColorStop(0, `rgba(10,22,8,${a})`);
            gr.addColorStop(1, 'rgba(10,22,8,0)');
            ctx.fillStyle = gr;
            ctx.fillRect(px - rad, py - rad, rad * 2, rad * 2);
        };
        for (const t of this.m_trees) if (t.y < 0.01) shadow(t.x, t.z, t.h, t.kind === 2 ? t.r * 1.6 : t.r, 0.42);
        for (const b of this.m_bushes) if (b.y < 0.01) shadow(b.x, b.z, b.s, b.s, 0.3);

        return _canvasTexture(c, this.m_world.renderer, false);
    }

    // ------------------------------------------------------------------
    // ground meshes
    // ------------------------------------------------------------------

    #fn_ground() {
        this.m_detail = this.#fn_detailTexture();
        const map = this.#fn_macroTexture();
        const H = PLAY_HALF_M;
        // x north, z east; u east, v north (image top = north)
        const pos = new Float32Array([-H, 0, -H, -H, 0, H, H, 0, H, H, 0, -H]);
        const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
        const nrm = new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
        geo.setIndex([0, 1, 2, 0, 2, 3]);       // counter-clockwise from above: normal up
        geo.computeBoundingSphere();
        const mat = new THREE.MeshLambertMaterial({ map, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -4 });
        _addGroundDetail(mat, this.m_detail, 9, 47);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = 'green_ground';
        this.m_group.add(mesh);
    }

    #fn_hills() {
        const N = this.m_lite ? Math.round(OUTER_SEGS / 2) : OUTER_SEGS, H = OUTER_HALF_M, step = 2 * H / N, nv = N + 1;
        const pos = new Float32Array(nv * nv * 3);
        const col = new Float32Array(nv * nv * 3);
        const heights = new Float32Array(nv * nv);
        for (let i = 0; i < nv; ++i) {
            for (let j = 0; j < nv; ++j) {
                const x = -H + i * step, z = -H + j * step;
                const r = Math.hypot(x, z);
                heights[i * nv + j] = r <= FLAT_RADIUS_M ? -0.4 : fn_greenHeightAt(x, z);
            }
        }
        const c = new THREE.Color();
        const grass = new THREE.Color(0.30, 0.42, 0.19), dryG = new THREE.Color(0.45, 0.47, 0.25);
        const forest = new THREE.Color(0.13, 0.24, 0.10), rock = new THREE.Color(0.36, 0.34, 0.31);
        const snow = new THREE.Color(0.93, 0.94, 0.97);
        for (let i = 0; i < nv; ++i) {
            for (let j = 0; j < nv; ++j) {
                const k = i * nv + j, x = -H + i * step, z = -H + j * step, h = heights[k];
                pos[k * 3] = x; pos[k * 3 + 1] = h; pos[k * 3 + 2] = z;
                const hx = heights[Math.min(nv - 1, i + 1) * nv + j] - heights[Math.max(0, i - 1) * nv + j];
                const hz = heights[i * nv + Math.min(nv - 1, j + 1)] - heights[i * nv + Math.max(0, j - 1)];
                const slope = Math.hypot(hx, hz) / (2 * step);
                c.copy(grass).lerp(dryG, _fbm(x / 700, z / 700, SEED + 51, 3));
                const r = Math.hypot(x, z);
                if (r > FLAT_RADIUS_M + 150 && r < FLAT_RADIUS_M + 2450 && _fbm(x / 600, z / 600, SEED + 23, 3) >= 0.52 && h < 260) {
                    c.lerp(forest, 0.85);
                }
                c.lerp(rock, _smoothstep(0.45, 0.9, slope) * 0.9);
                c.lerp(rock, _smoothstep(240, 420, h) * 0.8);
                c.lerp(snow, _smoothstep(700 + 80 * _noise(x / 300, z / 300, SEED + 61), 800, h));
                col[k * 3] = c.r; col[k * 3 + 1] = c.g; col[k * 3 + 2] = c.b;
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
        // winding check: normals must point up
        if (geo.attributes.normal.getY(Math.floor(nv * nv / 2)) < 0) {
            for (let t = 0; t < idx.length; t += 3) { const s = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = s; }
            geo.index.needsUpdate = true;
            geo.computeVertexNormals();
        }
        geo.computeBoundingSphere();
        const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
        _addGroundDetail(mat, this.m_detail, 6, 90);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = 'green_hills';
        this.m_group.add(mesh);
    }

    // ------------------------------------------------------------------
    // roads, pond, pad
    // ------------------------------------------------------------------

    #fn_roadTexture(p_kind) {
        const W = 128, L = 512, c = _canvas(W, L), ctx = c.getContext('2d');
        const img = ctx.createImageData(W, L), d = img.data;
        for (let y = 0; y < L; ++y) {
            for (let x = 0; x < W; ++x) {
                const k = (y * W + x) * 4;
                const n = _fbm(x / 6, y / 6, SEED + 71, 3, 0) * 0.6 + _hash2(x, y, SEED + 72) * 0.4;
                if (p_kind === 'dirt') {
                    const u = x / W;
                    const rut = Math.exp(-Math.pow((u - 0.27) / 0.06, 2)) + Math.exp(-Math.pow((u - 0.73) / 0.06, 2));
                    const mid = Math.exp(-Math.pow((u - 0.5) / 0.1, 2));
                    const g = 0.6 + 0.4 * n;
                    d[k] = (150 - 30 * rut) * g;
                    d[k + 1] = (128 - 26 * rut) * g;
                    d[k + 2] = (90 - 20 * rut) * g;
                    if (mid > 0.5 && _fbm(x / 3, y / 3, SEED + 73, 2) > 0.45) {      // grass strip in the middle
                        d[k] = 92 * g; d[k + 1] = 118 * g; d[k + 2] = 58 * g;
                    }
                } else {
                    const g = 0.75 + 0.35 * n;
                    d[k] = 78 * g; d[k + 1] = 80 * g; d[k + 2] = 84 * g;
                }
                d[k + 3] = 255;
            }
        }
        ctx.putImageData(img, 0, 0);
        if (p_kind !== 'dirt') {
            // edge lines and a dashed centre line (texture = 4 m wide x 16 m long)
            ctx.fillStyle = 'rgba(235,235,225,0.9)';
            ctx.fillRect(5, 0, 4, L); ctx.fillRect(W - 9, 0, 4, L);
            ctx.fillStyle = 'rgba(240,240,230,0.92)';
            ctx.fillRect(W / 2 - 2, 0, 4, L * 0.45);
            // tar patches
            const rnd = _rng(SEED + 74);
            for (let k = 0; k < 10; ++k) {
                ctx.fillStyle = `rgba(30,30,32,${0.15 + rnd() * 0.2})`;
                ctx.fillRect(rnd() * W, rnd() * L, 4 + rnd() * 20, 2 + rnd() * 30);
            }
        }
        const t = _canvasTexture(c, this.m_world.renderer, true);
        return t;
    }

    #fn_roads() {
        const texAsphalt = this.#fn_roadTexture('asphalt');
        const texDirt = this.#fn_roadTexture('dirt');
        let order = 0;
        for (const road of this.m_roads) {
            const P = road.pts, n = P.length;
            const pos = [], uv = [], idx = [];
            let along = 0;
            const tile_m = road.kind === 'dirt' ? 8 : 16;
            for (let i = 0; i < n; ++i) {
                const a = P[Math.max(0, i - 1)], b = P[Math.min(n - 1, i + 1)];
                const dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz) || 1;
                const nx = -dz / len, nz = dx / len;
                if (i > 0) along += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
                // drape on the terrain; a little higher on the hills, where the
                // hill mesh interpolates between its 31 m grid points
                for (const sgn of [1, -1]) {
                    const vx = P[i][0] + sgn * nx * road.half_m, vz = P[i][1] + sgn * nz * road.half_m;
                    const h = fn_greenHeightAt(vx, vz);
                    pos.push(vx, h + (h > 0 ? 0.35 : 0.03 + order * 0.01), vz);
                }
                uv.push(0, along / tile_m, 1, along / tile_m);
                if (i < n - 1) {
                    const k = i * 2;
                    idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
                }
            }
            const geo = new THREE.BufferGeometry();
            geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
            geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
            geo.setIndex(idx);
            geo.computeVertexNormals();
            for (let k = 0; k < geo.attributes.normal.count; ++k) geo.attributes.normal.setXYZ(k, 0, 1, 0);
            geo.computeBoundingSphere();
            const mat = new THREE.MeshLambertMaterial({
                map: road.kind === 'dirt' ? texDirt : texAsphalt,
                side: THREE.DoubleSide,
                polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -8 - order * 2,
            });
            const mesh = new THREE.Mesh(geo, mat);
            mesh.name = `green_road_${order}`;
            mesh.renderOrder = 1;
            this.m_group.add(mesh);
            ++order;
        }
    }

    #fn_pond() {
        if (!this.m_pond) return;
        const shape = new THREE.Shape();
        // shape in (sx = z, sy = x); the loop below moves it onto the ground plane
        this.m_pond.pts.forEach(([x, z], i) => (i ? shape.lineTo(z, x) : shape.moveTo(z, x)));
        const geo = new THREE.ShapeGeometry(shape, 4);
        // map shape (sx = z, sy = x) to world (x = sy, y, z = sx)
        const p = geo.attributes.position;
        for (let k = 0; k < p.count; ++k) {
            const sx = p.getX(k), sy = p.getY(k);
            p.setXYZ(k, sy, 0.05, sx);
        }
        geo.computeVertexNormals();
        for (let k = 0; k < geo.attributes.normal.count; ++k) geo.attributes.normal.setXYZ(k, 0, 1, 0);
        const normals = new THREE.TextureLoader().load(WATER_NORMALS_URL);
        normals.wrapS = normals.wrapT = THREE.RepeatWrapping;
        // ShapeGeometry uv = shape coords in metres; 9 m ripple tile
        normals.repeat.set(1 / 9, 1 / 9);
        const mat = new THREE.MeshPhongMaterial({
            color: 0x2c5a62,
            specular: 0x2a3a40,
            shininess: 60,
            normalMap: normals,
            normalScale: new THREE.Vector2(0.35, 0.35),
            transparent: true,
            opacity: 0.88,
            side: THREE.DoubleSide,
            polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -12,
        });
        const water = new THREE.Mesh(geo, mat);
        water.name = 'green_pond';
        water.renderOrder = 2;
        this.m_group.add(water);
        this.m_water = water;
    }

    #fn_pad() {
        const pad = fn_makeHelipad(this.m_world.renderer);
        pad.name = 'green_home_pad';
        this.m_group.add(pad);
    }

    // ------------------------------------------------------------------
    // trees, bushes, rocks, grass, clouds
    // ------------------------------------------------------------------

    #fn_coniferGeometry() {
        const parts = [];
        const tiers = [[0.0, 1.0, 0.55], [0.32, 0.78, 0.45], [0.58, 0.55, 0.42]];
        for (const [y0, r, h] of tiers) {
            const cone = new THREE.ConeGeometry(r, h, 6, 1, true);
            cone.translate(0, y0 + h / 2, 0);
            const p = cone.attributes.position, col = new Float32Array(p.count * 3);
            for (let k = 0; k < p.count; ++k) {
                const t = (p.getY(k) - y0) / h;
                col[k * 3] = col[k * 3 + 1] = col[k * 3 + 2] = 0.55 + 0.45 * t;
            }
            cone.setAttribute('color', new THREE.BufferAttribute(col, 3));
            parts.push(cone);
        }
        return mergeBufferGeometries(parts);
    }

    #fn_trees() {
        const trees = this.m_trees;
        if (!trees.length) return;
        const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
        const p = new THREE.Vector3(), s = new THREE.Vector3(), col = new THREE.Color();

        const trunkGeo = new THREE.CylinderGeometry(0.55, 1.0, 1, 5, 1, true);
        trunkGeo.translate(0, 0.5, 0);
        const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshLambertMaterial({ color: 0x5b4632 }), trees.length);
        trunks.count = 0;

        const crownMat = new THREE.MeshLambertMaterial({ vertexColors: true });
        const broadGeo = fn_crownGeometry(this.m_lite ? 0 : 1, SEED + 91, 0.55);
        const conifGeo = this.#fn_coniferGeometry();
        // detailed crowns only near home, where cameras come close
        const isFar = (t) => t.far || Math.hypot(t.x, t.z) > 550;
        const broad = trees.filter(t => t.kind !== 1 && !isFar(t)), conif = trees.filter(t => t.kind === 1);
        const farBroad = trees.filter(t => t.kind !== 1 && isFar(t));
        const balls = new THREE.InstancedMesh(broadGeo, crownMat, Math.max(1, broad.length));
        // far trees are seen from hundreds of metres: a 20-triangle crown is enough
        const farBalls = new THREE.InstancedMesh(fn_crownGeometry(0, SEED + 93, 0.4), crownMat, Math.max(1, farBroad.length));
        const cones = new THREE.InstancedMesh(conifGeo, crownMat.clone(), Math.max(1, conif.length));
        const coneMat = cones.material; coneMat.side = THREE.DoubleSide;

        let it = 0, ib = 0, ic = 0, ifb = 0;
        for (const t of trees) {
            q.setFromAxisAngle(up, t.tone * 6.283);
            const trunkH = t.kind === 1 ? 0.25 * t.h : (t.kind === 2 ? 0.2 * t.h : 0.42 * t.h);
            const trunkR = Math.max(0.12, (t.kind === 1 ? 0.07 : 0.09) * t.r);
            if (!t.far) {           // hill trees: the trunk is too small to see
                m.compose(p.set(t.x, t.y - 0.3, t.z), q, s.set(trunkR, trunkH + 0.3, trunkR));
                trunks.setMatrixAt(it++, m);
            }
            const tone = t.tone;
            if (t.kind === 1) {
                m.compose(p.set(t.x, t.y + trunkH * 0.5, t.z), q, s.set(t.r, t.h - trunkH * 0.5, t.r));
                cones.setMatrixAt(ic, m);
                cones.setColorAt(ic++, col.setRGB(0.10 + 0.05 * tone, 0.24 + 0.08 * tone, 0.13 + 0.03 * tone));
            } else {
                const ch = t.h - trunkH;
                m.compose(p.set(t.x, t.y + trunkH + ch * 0.48, t.z), q, s.set(t.r, ch * 0.55, t.r * (0.85 + 0.3 * tone)));
                const far = isFar(t), target = far ? farBalls : balls, ti = far ? ifb++ : ib++;
                target.setMatrixAt(ti, m);
                if (t.kind === 2) col.setRGB(0.20 + 0.05 * tone, 0.36 + 0.08 * tone, 0.13);
                else if (tone > 0.93) col.setRGB(0.55, 0.42, 0.14);        // an early autumn tree
                else col.setRGB(0.17 + 0.10 * tone, 0.33 + 0.14 * tone, 0.11 + 0.05 * tone);
                target.setColorAt(ti, col);
            }
        }
        balls.count = ib; cones.count = ic; farBalls.count = ifb; trunks.count = it;

        // bushes reuse the crown geometry
        const bushes = new THREE.InstancedMesh(fn_crownGeometry(0, SEED + 92, 0.5),
            new THREE.MeshLambertMaterial({ vertexColors: true }), Math.max(1, this.m_bushes.length));
        let ik = 0;
        for (const b of this.m_bushes) {
            q.setFromAxisAngle(up, b.tone * 6.283);
            m.compose(p.set(b.x, b.y + b.s * 0.45, b.z), q, s.set(b.s * 1.1, b.s * 0.75, b.s));
            bushes.setMatrixAt(ik, m);
            bushes.setColorAt(ik++, col.setRGB(0.20 + 0.08 * b.tone, 0.34 + 0.12 * b.tone, 0.12));
        }
        bushes.count = ik;

        for (const im of [trunks, balls, farBalls, cones, bushes]) {
            im.userData.propPad = im === bushes ? 3 : 8;      // crown reach (m)
            im.instanceMatrix.needsUpdate = true;
            if (im.instanceColor) im.instanceColor.needsUpdate = true;
            im.frustumCulled = false;
            this.m_group.add(im);
        }
    }

    #fn_rocks() {
        if (!this.m_rocks.length) return;
        let g = new THREE.DodecahedronGeometry(1, 0);
        g.deleteAttribute('normal'); g.deleteAttribute('uv');
        g = mergeVertices(g);
        const p = g.attributes.position;
        for (let k = 0; k < p.count; ++k) {
            const x = p.getX(k), y = p.getY(k), z = p.getZ(k);
            const sN = 1 + 0.35 * (_noise(x * 2 + 9, z * 2 + y * 2 + 9, SEED + 95) - 0.5);
            p.setXYZ(k, x * sN, Math.max(-0.3, y) * sN * 0.6, z * sN);
        }
        g.computeVertexNormals();
        const rocks = new THREE.InstancedMesh(g, new THREE.MeshLambertMaterial({ color: 0xffffff }), this.m_rocks.length);
        const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
        const v = new THREE.Vector3(), s = new THREE.Vector3(), col = new THREE.Color();
        this.m_rocks.forEach((r, i) => {
            q.setFromAxisAngle(up, r.yaw);
            m.compose(v.set(r.x, r.y, r.z), q, s.set(r.s * (1 + 0.4 * r.tone), r.s, r.s));
            rocks.setMatrixAt(i, m);
            const g0 = 0.42 + 0.18 * r.tone;
            rocks.setColorAt(i, col.setRGB(g0 + 0.03, g0, g0 - 0.03));
        });
        rocks.instanceMatrix.needsUpdate = true;
        rocks.instanceColor.needsUpdate = true;
        rocks.frustumCulled = false;
        rocks.userData.propPad = 2.5;
        this.m_group.add(rocks);
    }

    #fn_grassTexture() {
        const W = 128, H = 128, c = _canvas(W, H), ctx = c.getContext('2d');
        const rnd = _rng(SEED + 101);
        for (let k = 0; k < 70; ++k) {
            const x0 = 8 + rnd() * (W - 16), h = H * (0.45 + rnd() * 0.55);
            const lean = (rnd() - 0.5) * 30;
            const g = 110 + rnd() * 70;
            ctx.strokeStyle = _rgb(g * 0.55, g, g * 0.35);
            ctx.lineWidth = 1.5 + rnd() * 2;
            ctx.beginPath();
            ctx.moveTo(x0, H);
            ctx.quadraticCurveTo(x0 + lean * 0.3, H - h * 0.6, x0 + lean, H - h);
            ctx.stroke();
        }
        const t = _canvasTexture(c, this.m_world.renderer, false);
        return t;
    }

    #fn_grass() {
        const rnd = _rng(SEED + 111);
        const quad = new THREE.PlaneGeometry(1, 1);
        quad.translate(0, 0.5, 0);
        const q2 = quad.clone(); q2.rotateY(Math.PI / 2);
        const q3 = quad.clone(); q3.rotateY(Math.PI / 4);
        const geo = mergeBufferGeometries([quad, q2, q3]);
        for (let k = 0; k < geo.attributes.normal.count; ++k) geo.attributes.normal.setXYZ(k, 0, 1, 0);

        const spots = [];
        const tufts = this.m_lite ? 3000 : 6000;
        for (let k = 0; k < tufts; ++k) {
            const a = rnd() * Math.PI * 2, r = 9 + Math.pow(rnd(), 0.7) * 150;
            const x = Math.cos(a) * r, z = Math.sin(a) * r;
            if (r > 30 && !this.fn_isFreeSpot(x, z, 0)) continue;
            if (r <= 30) {
                // keep the pad apron and the track mouth clear
                if (Math.abs(x) < 9 && Math.abs(z) < 9) continue;
                if (fn_distToPolyline(x, z, this.m_roads[2].pts) < 3) continue;
            }
            spots.push([x, z, 0.35 + rnd() * 0.45, rnd(), 0]);
        }
        if (this.m_pond) {           // reeds
            for (const [px, pz] of this.m_pond.pts) {
                for (let k = 0; k < 7; ++k) {
                    const dx = px - this.m_pond.cx, dz = pz - this.m_pond.cz, d = Math.hypot(dx, dz);
                    const o = -1 + rnd() * 5;
                    spots.push([px + dx / d * o + (rnd() - 0.5) * 3, pz + dz / d * o + (rnd() - 0.5) * 3, 1.2 + rnd() * 1.0, rnd(), 1]);
                }
            }
        }
        const mat = new THREE.MeshLambertMaterial({
            map: this.#fn_grassTexture(), alphaTest: 0.45, side: THREE.DoubleSide, transparent: false,
        });
        const im = new THREE.InstancedMesh(geo, mat, spots.length);
        const m = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
        const v = new THREE.Vector3(), s = new THREE.Vector3(), col = new THREE.Color();
        spots.forEach(([x, z, h, t, reed], i) => {
            q.setFromAxisAngle(up, t * 6.283);
            m.compose(v.set(x, 0, z), q, s.set(h * (reed ? 0.7 : 1.6), h, h * (reed ? 0.7 : 1.6)));
            im.setMatrixAt(i, m);
            if (reed) im.setColorAt(i, col.setRGB(0.55 + 0.2 * t, 0.62 + 0.1 * t, 0.36));
            else if (t > 0.75) im.setColorAt(i, col.setRGB(1.25, 1.05, 0.55));      // dry tuft
            else im.setColorAt(i, col.setRGB(0.85 + 0.3 * t, 0.9 + 0.2 * t, 0.70));
        });
        im.instanceMatrix.needsUpdate = true;
        im.instanceColor.needsUpdate = true;
        im.frustumCulled = false;
        im.name = 'green_grass';
        im.userData.propPad = 1.5;
        this.m_group.add(im);
    }

    #fn_clouds() {
        const N = 256, c = _canvas(N, N), ctx = c.getContext('2d');
        const rnd = _rng(SEED + 121);
        for (let k = 0; k < 22; ++k) {
            const x = N * (0.2 + 0.6 * rnd()), y = N * (0.35 + 0.35 * rnd());
            const r = N * (0.10 + 0.16 * rnd());
            const g = ctx.createRadialGradient(x, y, 0, x, y, r);
            const shade = 235 + 20 * rnd();
            g.addColorStop(0, `rgba(${shade},${shade},${shade + 2},0.55)`);
            g.addColorStop(0.6, `rgba(${shade},${shade},${shade},0.25)`);
            g.addColorStop(1, 'rgba(255,255,255,0)');
            ctx.fillStyle = g;
            ctx.fillRect(x - r, y - r, 2 * r, 2 * r);
        }
        const tex = _canvasTexture(c, null, false);
        const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: true });
        for (let k = 0; k < 26; ++k) {
            const sp = new THREE.Sprite(mat);
            const w = 300 + rnd() * 500;
            sp.scale.set(w, w * (0.45 + 0.2 * rnd()), 1);
            sp.position.set((rnd() * 2 - 1) * 4200, 650 + rnd() * 500, (rnd() * 2 - 1) * 4200);
            sp.renderOrder = 3;
            sp.name = 'green_cloud';
            this.m_clouds.push(sp);
            this.m_group.add(sp);
        }
    }
}
