/* ********************************************************************************
*   Island world: sea, seabed, island terrain, trees (island rescue scenario)
*
*   Data: public/models/worlds/<name>/ from tools/make_island_world.py
*   (island.json, height.bin, tile_<r>_<c>.jpg, detail.jpg).
*
*   Frame: x north, z east, y up, metres; origin = scene origin (the boat
*   anchor / first vehicle home); water level y = 0. ?island_offset=n,e
*   moves the island (not the water) by n metres north and e metres east.
*
*   Used by CIslandScene (?scene=island, index_4w_island.html) and by the
*   world-stream scene (?world=...&scene=island).
*********************************************************************************** */

import * as THREE from 'three';

const SEA_SIZE_M = 24000;
const SKY_COLOR = 0x9cc4e4;
const WATER_NORMALS_URL = new URL('../../textures/waternormals.jpg', import.meta.url).href;

function _queryParam(name) {
    try {
        const v = new URLSearchParams(window.location.search || '').get(name);
        return v === null ? null : String(v).trim();
    } catch (_) { return null; }
}

/* true when the URL asks for the island world */
export function fn_islandRequested() {
    return (_queryParam('scene') || '').toLowerCase() === 'island';
}

export class IslandWorld {

    /**
     * @param p_world C_World (v_scene, renderer)
     * @param p_name  world folder under /models/worlds/
     */
    constructor(p_world, p_name = 'island_rescue') {
        this.m_world = p_world;
        this.m_base = `/models/worlds/${p_name}/`;
        this.m_meta = null;
        this.m_heights = null;           // Int16Array, decimetres
        this.m_group = new THREE.Group();     // island: terrain + trees
        this.m_group.name = 'island_' + p_name;
        this.m_water = null;
        this.m_lastMs = performance.now();
        this.m_loader = new THREE.TextureLoader();

        const off = (_queryParam('island_offset') || '').split(',').map(Number);
        this.m_offset = (off.length === 2 && off.every(Number.isFinite)) ? off : [0, 0];
        this.m_group.position.set(this.m_offset[0], 0, this.m_offset[1]);
    }

    async fn_load() {
        const scene = this.m_world.v_scene;
        this.#fn_sky(scene);
        this.#fn_water(scene);
        try {
            const [meta, bin] = await Promise.all([
                fetch(this.m_base + 'island.json').then(r => {
                    if (!r.ok) throw new Error(`island.json HTTP ${r.status}`);
                    return r.json();
                }),
                fetch(this.m_base + 'height.bin').then(r => {
                    if (!r.ok) throw new Error(`height.bin HTTP ${r.status}`);
                    return r.arrayBuffer();
                }),
            ]);
            this.m_meta = meta;
            this.m_heights = new Int16Array(bin);
            if (this.m_heights.length !== meta.grid.n * meta.grid.n) {
                throw new Error(`height.bin has ${this.m_heights.length} samples, ` +
                    `expected ${meta.grid.n}^2`);
            }
        } catch (e) {
            console.warn(`[island] no island data at ${this.m_base} (${e.message}) - ` +
                'sea only; run frontend/tools/make_island_world.py');
            this.#fn_seabed(scene, -30);
            return false;
        }
        this.#fn_seabed(scene, this.m_meta.sea_floor_m);
        this.#fn_terrain();
        this.#fn_trees();
        scene.add(this.m_group);
        return true;
    }

    /* per frame: water ripples drift */
    fn_update() {
        const now = performance.now();
        const dt = Math.min(0.1, (now - this.m_lastMs) / 1000);
        this.m_lastMs = now;
        if (this.m_water) {
            const m = this.m_water.material.normalMap;
            m.offset.x += dt * 0.012;
            m.offset.y += dt * 0.007;
        }
    }

    /* ground / seabed height (m) at local north, east; null outside the grid */
    fn_heightAt(p_n, p_e) {
        if (!this.m_meta) return null;
        const ex = this.m_meta.extent_ne_m, g = this.m_meta.grid.n;
        const fn = (p_n - this.m_offset[0] - ex.n0) / (ex.n1 - ex.n0) * (g - 1);
        const fe = (p_e - this.m_offset[1] - ex.e0) / (ex.e1 - ex.e0) * (g - 1);
        if (fn < 0 || fe < 0 || fn > g - 1 || fe > g - 1) return null;
        const i = Math.min(g - 2, Math.floor(fn)), j = Math.min(g - 2, Math.floor(fe));
        const a = fn - i, b = fe - j, H = this.m_heights;
        const h = (H[i * g + j] * (1 - b) + H[i * g + j + 1] * b) * (1 - a) +
            (H[(i + 1) * g + j] * (1 - b) + H[(i + 1) * g + j + 1] * b) * a;
        return h * this.m_meta.grid.unit_m;
    }

    // ------------------------------------------------------------------

    #fn_sky(scene) {
        const r = this.m_world.renderer;
        if (r) r.setClearColor(SKY_COLOR);
        scene.fog = new THREE.Fog(SKY_COLOR, 1800, 9000);
        // a sun for the water glint and the trees (the scenes have ambient only)
        const sun = new THREE.DirectionalLight(0xfff4e0, 0.55);
        sun.position.set(-500, 800, -350);      // from the north-west, high
        scene.add(sun);
        this.m_sun = sun;
    }

    #fn_water(scene) {
        const normals = this.m_loader.load(WATER_NORMALS_URL);
        normals.wrapS = normals.wrapT = THREE.RepeatWrapping;
        normals.repeat.set(SEA_SIZE_M / 14, SEA_SIZE_M / 14);    // ~14 m ripple tile
        const mat = new THREE.MeshPhongMaterial({
            color: 0x1d6c96,
            // three.js normalises Blinn-Phong: the peak gain is about
            // (0.5 * shininess + 1) / pi, so keep both low or the glint
            // saturates to a white patch in near views
            specular: 0x10181f,
            shininess: 40,
            normalMap: normals,
            normalScale: new THREE.Vector2(0.45, 0.45),
            transparent: true,
            opacity: 0.6,
            depthWrite: false,
        });
        const water = new THREE.Mesh(new THREE.PlaneGeometry(SEA_SIZE_M, SEA_SIZE_M), mat);
        water.rotation.x = -Math.PI / 2;
        water.position.y = 0.0;
        water.renderOrder = 2;
        water.name = 'sea_surface';
        scene.add(water);
        this.m_water = water;
    }

    #fn_seabed(scene, p_floor) {
        const mat = new THREE.MeshBasicMaterial({ color: 0x1b3549 });
        const bed = new THREE.Mesh(new THREE.PlaneGeometry(SEA_SIZE_M, SEA_SIZE_M), mat);
        bed.rotation.x = -Math.PI / 2;
        bed.position.y = p_floor - 0.5;
        bed.name = 'seabed';
        scene.add(bed);
    }

    #fn_texture(url, p_srgbTile) {
        const t = this.m_loader.load(url);
        const r = this.m_world.renderer;
        if (r && p_srgbTile) t.anisotropy = r.capabilities.getMaxAnisotropy();
        return t;
    }

    #fn_terrain() {
        const meta = this.m_meta, ex = meta.extent_ne_m, g = meta.grid.n;
        const T = meta.tiles.count, cells = (g - 1) / T;
        const tileN = (ex.n1 - ex.n0) / T, tileE = (ex.e1 - ex.e0) / T;
        const cellN = tileN / cells, cellE = tileE / cells;
        const unit = meta.grid.unit_m, H = this.m_heights;

        const detail = this.#fn_texture(this.m_base + meta.detail.file, false);
        detail.wrapS = detail.wrapT = THREE.RepeatWrapping;
        detail.repeat.set(tileE / meta.detail.repeat_m, tileN / meta.detail.repeat_m);

        for (let r = 0; r < T; ++r) {            // r = 0 at the north edge
            for (let c = 0; c < T; ++c) {
                const gi0 = (T - 1 - r) * cells;  // grid row of the tile's south edge
                const gj0 = c * cells;
                const nv = cells + 1;
                const pos = new Float32Array(nv * nv * 3);
                const uv = new Float32Array(nv * nv * 2);
                for (let i = 0; i < nv; ++i) {        // i: north index inside the tile
                    for (let j = 0; j < nv; ++j) {    // j: east index
                        const k = i * nv + j;
                        pos[k * 3] = ex.n0 + (gi0 + i) * cellN;
                        pos[k * 3 + 1] = H[(gi0 + i) * g + gj0 + j] * unit;
                        pos[k * 3 + 2] = ex.e0 + (gj0 + j) * cellE;
                        uv[k * 2] = j / cells;          // u: west -> east
                        uv[k * 2 + 1] = i / cells;      // v: south -> north (image top = north)
                    }
                }
                const idx = new Uint32Array(cells * cells * 6);
                let q = 0;
                for (let i = 0; i < cells; ++i) {
                    for (let j = 0; j < cells; ++j) {
                        const a = i * nv + j, b = a + 1, d = a + nv, e = d + 1;
                        // (a, b, d) and (b, e, d): normals point up (+y)
                        idx[q++] = a; idx[q++] = b; idx[q++] = d;
                        idx[q++] = b; idx[q++] = e; idx[q++] = d;
                    }
                }
                const geo = new THREE.BufferGeometry();
                geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
                geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
                geo.setAttribute('uv2', new THREE.BufferAttribute(uv, 2));   // detail (aoMap) uv
                geo.setIndex(new THREE.BufferAttribute(idx, 1));
                geo.computeBoundingSphere();

                const map = this.#fn_texture(this.m_base + `tile_${r}_${c}.jpg`, true);
                // lighting is baked into the tiles; the detail texture adds
                // fine grain for low cameras (aoMap multiplies the colour)
                const mat = new THREE.MeshBasicMaterial({ map, aoMap: detail, aoMapIntensity: 1.0 });
                mat.color.setScalar(1.12);
                const mesh = new THREE.Mesh(geo, mat);
                mesh.name = `island_tile_${r}_${c}`;
                this.m_group.add(mesh);
            }
        }
    }

    #fn_trees() {
        const trees = this.m_meta.trees || [];
        if (!trees.length) return;
        const broad = trees.filter(t => !t[5]), conif = trees.filter(t => t[5]);
        const trunkGeo = new THREE.CylinderGeometry(0.6, 1.0, 1, 6);
        trunkGeo.translate(0, 0.5, 0);
        const trunks = new THREE.InstancedMesh(trunkGeo,
            new THREE.MeshLambertMaterial({ color: 0x5a4330 }), trees.length);
        const coneGeo = new THREE.ConeGeometry(1, 1, 8);
        coneGeo.translate(0, 0.5, 0);
        const ballGeo = new THREE.IcosahedronGeometry(1, 1);
        const cones = new THREE.InstancedMesh(coneGeo,
            new THREE.MeshLambertMaterial({ color: 0xffffff }), Math.max(1, conif.length));
        const balls = new THREE.InstancedMesh(ballGeo,
            new THREE.MeshLambertMaterial({ color: 0xffffff }), Math.max(1, broad.length));

        const m = new THREE.Matrix4(), q = new THREE.Quaternion();
        const p = new THREE.Vector3(), s = new THREE.Vector3(), col = new THREE.Color();
        let it = 0, ic = 0, ib = 0;
        for (const [n, e, gh, r, h, isConifer] of trees) {
            const yaw = ((n * 7.31 + e * 3.17) % 6.283);
            q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
            const trunkH = isConifer ? 0.3 * h : 0.45 * h;
            m.compose(p.set(n, gh - 0.3, e), q, s.set(0.12 * r, trunkH + 0.3, 0.12 * r));
            trunks.setMatrixAt(it++, m);
            const tone = ((n * 13 + e * 7) % 40) / 40;
            if (isConifer) {
                m.compose(p.set(n, gh + trunkH * 0.6, e), q, s.set(r, h - trunkH * 0.6, r));
                cones.setMatrixAt(ic, m);
                cones.setColorAt(ic++, col.setRGB(0.12 + 0.05 * tone, 0.30 + 0.10 * tone, 0.14));
            } else {
                const ch = h - trunkH;
                m.compose(p.set(n, gh + trunkH + ch * 0.45, e), q, s.set(r, ch * 0.55, r));
                balls.setMatrixAt(ib, m);
                balls.setColorAt(ib++, col.setRGB(0.20 + 0.06 * tone, 0.40 + 0.12 * tone, 0.16));
            }
        }
        cones.count = ic;
        balls.count = ib;
        for (const im of [trunks, cones, balls]) {
            im.instanceMatrix.needsUpdate = true;
            if (im.instanceColor) im.instanceColor.needsUpdate = true;
            im.frustumCulled = false;      // instances span the whole island
            this.m_group.add(im);
        }
    }
}
