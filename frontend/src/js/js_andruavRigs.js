/* ********************************************************************************
*   Andruav reference rigs (RR-Q1 drone, RR-R1 rover, RR-B1 mother boat)
*
*   The models, the phone cameras and the catalog come from the Units repo
*   (Units/common/export_sim.py -> Units/sim/). Copy them here with
*   frontend/tools/sync_andruav_rigs.sh - do not edit the copies.
*
*   A vehicle gets an Andruav rig when one of these is true (first wins):
*     1. URL  ?rig=<sysid>:<RIG>[,<sysid>:<RIG>...]   e.g. ?rig=1:RR-B1,2:RR-Q1
*        (a bare ?rig=RR-Q1 applies to every vehicle)
*     2. world stream hello.units[] row of that sysid has `rig`
*     3. that row has `andruav: true` -> the rig of its vehicle kind
*     4. URL  ?andruav=1  -> the rig of the HEARTBEAT MAV_TYPE
*        (quad -> RR-Q1, ground rover -> RR-R1, surface boat -> RR-B1)
*   Otherwise nothing changes: the vehicle gets the normal model.
*
*   Frames: glTF / three.js x forward, y up, z right (same as the scene).
*   Catalog camera pos_flu_m: x forward, y left, z up from the model origin.
*********************************************************************************** */

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const BASE_URL = '/models/vehicles/andruav/';
const CATALOG_URL = BASE_URL + 'andruav_rigs.json';
const DEG_2_RAD = Math.PI / 180.0;

// how long a new sysid waits for the facts that pick its rig before it
// falls back to the normal model (no HEARTBEAT / no world hello)
const WAIT_HEARTBEAT_MS = 3000;
const WAIT_HELLO_MS = 3000;
const WAIT_CATALOG_MS = 5000;

function _queryParam(name) {
    try {
        const v = new URLSearchParams(window.location.search || '').get(name);
        return v === null ? null : String(v).trim();
    } catch (_) { return null; }
}

/* rig ids are upper case: convert, do not refuse (RR-q1 -> RR-Q1) */
function _rigId(v) {
    return (v === null || v === undefined) ? null : String(v).trim().toUpperCase();
}

/* studio fc vehicle/model -> rig kind */
function _kindOfUnit(row) {
    if (row.kind) return String(row.kind).toLowerCase();
    const model = String(row.frame || '').toLowerCase();
    if (model.includes('boat') || model.includes('sail')) return 'boat';
    const veh = String(row.vehicle || '').toLowerCase();
    if (veh === 'copter' || veh === 'rover' || veh === 'boat') return veh;
    return null;
}

class CAndruavRigs {

    constructor() {
        this.m_catalog = null;
        this.m_catalogFailed = false;
        this.m_catalogPromise = null;
        this.m_t0 = performance.now();
        this.m_gltfCache = new Map();      // model file -> Promise<gltf>
        this.m_pending = new Map();        // sysid -> {firstMs, mavType}

        this.m_urlAll = null;              // ?rig=RR-Q1
        this.m_urlBySysid = new Map();     // ?rig=1:RR-B1,...
        const rigParam = _queryParam('rig');
        if (rigParam) {
            for (const part of rigParam.split(',')) {
                const kv = part.split(':');
                if (kv.length === 2 && kv[0].trim() !== '') {
                    this.m_urlBySysid.set(Number(kv[0]), _rigId(kv[1]));
                } else if (kv.length === 1 && kv[0].trim() !== '') {
                    this.m_urlAll = _rigId(kv[0]);
                }
            }
        }
        const a = _queryParam('andruav');
        this.m_urlAndruav = (a !== null && a !== '0' && a.toLowerCase() !== 'false');
    }

    /* true when the URL asks for Andruav rigs (?andruav= / ?rig=) */
    fn_requestedByUrl() {
        return this.m_urlAndruav || this.m_urlAll !== null || this.m_urlBySysid.size > 0;
    }

    /* Load the catalog once. Missing catalog = no Andruav rigs (warn). */
    fn_loadCatalog() {
        if (this.m_catalogPromise) return this.m_catalogPromise;
        this.m_catalogPromise = fetch(CATALOG_URL)
            .then(r => {
                if (!r.ok) throw new Error(`HTTP ${r.status}`);
                return r.json();
            })
            .then(j => { this.m_catalog = j; return j; })
            .catch(e => {
                this.m_catalogFailed = true;
                console.warn(`[andruav] no rig catalog at ${CATALOG_URL} (${e.message}) - ` +
                    'run frontend/tools/sync_andruav_rigs.sh');
                return null;
            });
        return this.m_catalogPromise;
    }

    #fn_worldScene(p_world) {
        const s = p_world && p_world.m_scene_env;
        return (s && typeof s.fn_vehicleLocalXYZ === 'function') ? s : null;
    }

    #fn_helloRow(p_world, p_sysid) {
        const s = this.#fn_worldScene(p_world);
        const hello = s && s.m_hello;
        if (!hello) return null;
        return (hello.units || []).find(u => Number(u.sysid) === Number(p_sysid)) || null;
    }

    /* true when anything could ask for an Andruav rig */
    #fn_mayWant(p_world) {
        return this.fn_requestedByUrl() || this.#fn_worldScene(p_world) !== null;
    }

    #fn_rig(p_id) {
        if (!p_id || !this.m_catalog) return null;
        const rig = this.m_catalog.rigs[p_id];
        if (!rig) {
            console.warn(`[andruav] unknown rig ${p_id} (catalog: ` +
                `${Object.keys(this.m_catalog.rigs).join(', ')})`);
            return null;
        }
        return { id: p_id, ...rig };
    }

    #fn_rigOfMavType(p_mavType) {
        const types = this.m_catalog.mav_types || {};
        for (const kind of Object.keys(types)) {
            if (types[kind].includes(Number(p_mavType))) {
                return this.#fn_rig(this.m_catalog.by_kind[kind]);
            }
        }
        return null;
    }

    /**
     * Decide the rig of a new sysid.
     * @param p_mavType HEARTBEAT type of this message, or null
     * @returns {wait:true} | {wait:false, rig:obj|null, mavType:number|null}
     */
    fn_decide(p_world, p_sysid, p_mavType) {
        const now = performance.now();
        let pend = this.m_pending.get(p_sysid);
        if (!pend) {
            pend = { firstMs: now, mavType: null };
            this.m_pending.set(p_sysid, pend);
        }
        if (p_mavType !== null && p_mavType !== undefined) pend.mavType = p_mavType;
        const done = (rig) => {
            this.m_pending.delete(p_sysid);
            return { wait: false, rig, mavType: pend.mavType };
        };

        if (!this.#fn_mayWant(p_world)) return done(null);

        // catalog first: nothing can be picked without it
        if (!this.m_catalog) {
            this.fn_loadCatalog();
            if (!this.m_catalogFailed && now - this.m_t0 < WAIT_CATALOG_MS) return { wait: true };
            return done(null);
        }

        // 1. explicit URL map
        const urlId = this.m_urlBySysid.get(Number(p_sysid)) || this.m_urlAll;
        if (urlId) return done(this.#fn_rig(urlId));

        // 2./3. world stream hello
        const world = this.#fn_worldScene(p_world);
        if (world && !world.m_hello && now - pend.firstMs < WAIT_HELLO_MS) return { wait: true };
        const row = this.#fn_helloRow(p_world, p_sysid);
        if (row && row.rig) return done(this.#fn_rig(_rigId(row.rig)));
        if (row && row.andruav) {
            const kind = _kindOfUnit(row);
            const id = kind && this.m_catalog.by_kind[kind];
            if (id) return done(this.#fn_rig(id));
            console.warn(`[andruav] unit ${row.name}: no rig for kind ${kind}`);
            return done(null);
        }

        // 4. ?andruav=1 by HEARTBEAT type
        if (this.m_urlAndruav) {
            if (pend.mavType === null && now - pend.firstMs < WAIT_HEARTBEAT_MS) return { wait: true };
            return done(pend.mavType === null ? null : this.#fn_rigOfMavType(pend.mavType));
        }
        return done(null);
    }

    #fn_loadGltf(p_file) {
        let p = this.m_gltfCache.get(p_file);
        if (!p) {
            p = new Promise((resolve, reject) => {
                new GLTFLoader().load(BASE_URL + p_file, resolve, undefined, reject);
            });
            this.m_gltfCache.set(p_file, p);
        }
        return p;
    }

    /**
     * Build the model and the phone camera list of a rig.
     * @returns Promise<{object: THREE.Group, length_m, height_m}>
     *          object origin = the vehicle reference point on the ground
     *          (drone skids / rover wheels) or the waterline (boat).
     */
    async fn_buildModel(p_rig) {
        const gltf = await this.#fn_loadGltf(p_rig.model);
        const root = new THREE.Group();
        root.name = p_rig.id;
        const model = gltf.scene.clone(true);
        model.position.y = p_rig.lift_m || 0;
        root.add(model);
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3());
        return { object: root, length_m: Math.max(size.x, size.z), height_m: box.max.y };
    }

    /**
     * Phone camera parameters for CameraController:
     *   fn_setCameraRelativePosition(fwd, left, up, roll, pitch, yaw)
     * yaw -90 deg turns the three.js camera (looks -z) to look forward;
     * pitch < 0 then tilts it down about the right axis; image top =
     * forward for a nadir camera.
     */
    fn_cameraPose(p_rig, p_cam) {
        const [f, l, u] = p_cam.pos_flu_m;
        return {
            fwd: f, left: l, up: u + (p_rig.lift_m || 0),
            roll: (p_cam.roll_deg || 0) * DEG_2_RAD,
            pitch: (p_cam.pitch_deg || 0) * DEG_2_RAD,
            yaw: -Math.PI / 2 - (p_cam.yaw_deg || 0) * DEG_2_RAD,
            vfov_deg: p_cam.vfov_deg,
            aspect: p_cam.width / p_cam.height,
        };
    }
}

export const js_andruavRigs = new CAndruavRigs();
