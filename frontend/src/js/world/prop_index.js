/* ********************************************************************************
 *  prop_index.js - clear zones for procedural decoration (SL-0263)
 *
 *  The green and desert worlds scatter trees, bushes, rocks, palms and
 *  grass at random. In a world-stream sim the world YAML is the truth: a
 *  random tree must never hide a person the truth calls visible. A world
 *  tags each decoration mesh with userData.propPad (metres the prop
 *  reaches out from its anchor); PropIndex reads the anchors of every
 *  tagged instance once, and fn_clearCircle / fn_clearPolygon hide the
 *  props that reach into a zone (zero-scale instance matrix, or
 *  visible=false for a plain mesh). Hidden props stay hidden.
 *
 *  Frame: x north, z east (metres), like every world in this folder.
 ********************************************************************************** */

import * as THREE from 'three';

const CELL_M = 32;
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

function _key(cx, cz) { return cx * 100003 + cz; }

function _distToSegment(x, z, ax, az, bx, bz) {
    const dx = bx - ax, dz = bz - az;
    const l2 = dx * dx + dz * dz;
    let t = l2 > 0 ? ((x - ax) * dx + (z - az) * dz) / l2 : 0;
    t = Math.max(0, Math.min(1, t));
    return Math.hypot(x - (ax + t * dx), z - (az + t * dz));
}

/* signed-free distance: 0 inside the polygon, else to the nearest edge */
export function fn_distToPolygon(x, z, pts) {
    let inside = false, d = Infinity;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, zi] = pts[i], [xj, zj] = pts[j];
        if (((zi > z) !== (zj > z)) && (x < (xj - xi) * (z - zi) / (zj - zi) + xi)) inside = !inside;
        d = Math.min(d, _distToSegment(x, z, xi, zi, xj, zj));
    }
    return inside ? 0 : d;
}

export class PropIndex {

    /* p_root: the world group; every descendant with userData.propPad is a prop */
    constructor(p_root) {
        this.m_cells = new Map();          // key -> [prop]
        this.m_count = 0;
        this.m_hidden = 0;
        this.m_maxPad = 0;
        const m = new THREE.Matrix4(), v = new THREE.Vector3();
        p_root.updateMatrixWorld(true);
        p_root.traverse((o) => {
            const pad = o.userData && o.userData.propPad;
            if (!pad) return;
            if (o.isInstancedMesh) {
                for (let i = 0; i < o.count; ++i) {
                    o.getMatrixAt(i, m);
                    v.setFromMatrixPosition(m);
                    this.#fn_add({ obj: o, idx: i, x: v.x, z: v.z, pad });
                }
            } else {
                o.getWorldPosition(v);
                this.#fn_add({ obj: o, idx: -1, x: v.x, z: v.z, pad });
            }
        });
    }

    get count() { return this.m_count; }
    get hidden() { return this.m_hidden; }

    #fn_add(p) {
        const k = _key(Math.floor(p.x / CELL_M), Math.floor(p.z / CELL_M));
        let a = this.m_cells.get(k);
        if (!a) { a = []; this.m_cells.set(k, a); }
        a.push(p);
        this.m_count++;
        this.m_maxPad = Math.max(this.m_maxPad, p.pad);
    }

    /* props whose anchor lies inside the box, expanded by the largest pad */
    #fn_visit(x0, z0, x1, z1, fn) {
        const grow = this.m_maxPad;
        const cx0 = Math.floor((x0 - grow) / CELL_M), cx1 = Math.floor((x1 + grow) / CELL_M);
        const cz0 = Math.floor((z0 - grow) / CELL_M), cz1 = Math.floor((z1 + grow) / CELL_M);
        for (let cx = cx0; cx <= cx1; ++cx) {
            for (let cz = cz0; cz <= cz1; ++cz) {
                const a = this.m_cells.get(_key(cx, cz));
                if (a) for (const p of a) if (!p.hidden) fn(p);
            }
        }
    }

    #fn_hide(p) {
        p.hidden = true;
        this.m_hidden++;
        if (p.idx < 0) { p.obj.visible = false; return; }
        p.obj.setMatrixAt(p.idx, ZERO);
        p.obj.instanceMatrix.needsUpdate = true;
    }

    /* hide every prop that reaches within r_m of (x, z); returns the number hidden */
    fn_clearCircle(x, z, r_m) {
        let n = 0;
        this.#fn_visit(x - r_m, z - r_m, x + r_m, z + r_m, (p) => {
            if (Math.hypot(p.x - x, p.z - z) < r_m + p.pad) { this.#fn_hide(p); n++; }
        });
        return n;
    }

    /* hide every prop that reaches inside the polygon or within margin_m of it */
    fn_clearPolygon(pts, margin_m = 0) {
        if (!pts || pts.length < 3) return 0;
        let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
        for (const [x, z] of pts) {
            x0 = Math.min(x0, x); x1 = Math.max(x1, x);
            z0 = Math.min(z0, z); z1 = Math.max(z1, z);
        }
        let n = 0;
        this.#fn_visit(x0 - margin_m, z0 - margin_m, x1 + margin_m, z1 + margin_m, (p) => {
            if (fn_distToPolygon(p.x, p.z, pts) < margin_m + p.pad) { this.#fn_hide(p); n++; }
        });
        return n;
    }
}
