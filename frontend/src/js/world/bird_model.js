/* ********************************************************************************
 *  bird_model.js - low-poly world-stream bird (SL-0288)
 *
 *  One small 3D bird for cls: bird. size_m is the wing span. The model
 *  faces +z inside the entity group; the scene owns yaw, this model owns
 *  pitch and wing flap. Geometry is deliberately simple enough for the
 *  render farm: a few flat-shaded meshes, no textures.
 ********************************************************************************** */

import * as THREE from 'three';

const BODY_COLOR = 0x343a40;
const HEAD_COLOR = 0x282d33;
const WING_COLOR = 0x20252b;
const TAIL_COLOR = 0x2b3036;
const BEAK_COLOR = 0x171a1d;

function hash01(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; ++i) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 10000) / 10000;
}

/* A tapered flat wing prism. x is outward from the shoulder pivot,
   z is forward/back, y is thickness. sign +1 is the right wing. */
function wingGeometry(sign, span) {
    const length = span * 0.45;
    const chord_root = span * 0.26;
    const chord_tip = span * 0.10;
    const sweep = span * 0.10;
    const thick = Math.max(0.004, span * 0.018);
    const ty = thick / 2;
    const x = sign * length;
    const verts = [
        0, ty, chord_root / 2,
        0, ty, -chord_root / 2,
        x, ty, chord_tip / 2 - sweep,
        x, ty, -chord_tip / 2 - sweep,
        0, -ty, chord_root / 2,
        0, -ty, -chord_root / 2,
        x, -ty, chord_tip / 2 - sweep,
        x, -ty, -chord_tip / 2 - sweep,
    ];
    const idx = [
        0, 1, 2, 1, 3, 2,       // top
        4, 6, 5, 5, 6, 7,       // bottom
        0, 2, 4, 2, 6, 4,       // leading edge
        1, 5, 3, 3, 5, 7,       // trailing edge
        2, 3, 6, 3, 7, 6,       // tip
        0, 4, 1, 1, 4, 5,       // root
    ];
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position',
        new THREE.Float32BufferAttribute(verts, 3));
    geometry.setIndex(idx);
    geometry.computeVertexNormals();
    return geometry;
}

function tailGeometry(span) {
    const width = span * 0.20;
    const length = span * 0.22;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
        0, 0, 0,
        -width / 2, 0, -length,
        width / 2, 0, -length,
    ], 3));
    geometry.setIndex([0, 1, 2]);
    geometry.computeVertexNormals();
    return geometry;
}

/* Build one bird. The returned record is small and explicit so the
   scene can animate it without knowing the mesh layout. */
export function fn_makeBirdModel(entityId, wingSpanM) {
    const span = Math.max(0.1, wingSpanM || 0.4);
    const mats = {
        body: new THREE.MeshLambertMaterial({
            color: BODY_COLOR }),
        head: new THREE.MeshLambertMaterial({
            color: HEAD_COLOR }),
        wing: new THREE.MeshLambertMaterial({
            color: WING_COLOR,
            side: THREE.DoubleSide }),
        tail: new THREE.MeshLambertMaterial({
            color: TAIL_COLOR,
            side: THREE.DoubleSide }),
        beak: new THREE.MeshLambertMaterial({
            color: BEAK_COLOR }),
    };
    const materials = Object.values(mats);
    const group = new THREE.Group();       // pitch node
    // the scene yaw convention expects a model that faces +x at
    // heading 0; this model is authored nose-forward on +z
    const forwardGroup = new THREE.Group();
    forwardGroup.rotation.y = Math.PI / 2;
    const bodyGroup = new THREE.Group();
    forwardGroup.add(bodyGroup);
    group.add(forwardGroup);

    const body = new THREE.Mesh(
        new THREE.SphereGeometry(span * 0.12, 8, 6), mats.body);
    body.scale.set(0.72, 0.55, 1.65);
    bodyGroup.add(body);

    const head = new THREE.Mesh(
        new THREE.SphereGeometry(span * 0.065, 8, 6), mats.head);
    head.position.set(0, span * 0.025, span * 0.205);
    bodyGroup.add(head);

    const beak = new THREE.Mesh(
        new THREE.ConeGeometry(span * 0.025, span * 0.07, 5), mats.beak);
    beak.rotation.x = Math.PI / 2;
    beak.position.set(0, span * 0.02, span * 0.27);
    bodyGroup.add(beak);

    const tail = new THREE.Mesh(tailGeometry(span), mats.tail);
    tail.position.set(0, 0, -span * 0.16);
    bodyGroup.add(tail);

    const rightWing = new THREE.Group();
    rightWing.position.set(span * 0.05, span * 0.01, span * 0.02);
    rightWing.add(new THREE.Mesh(wingGeometry(1, span), mats.wing));
    bodyGroup.add(rightWing);

    const leftWing = new THREE.Group();
    leftWing.position.set(-span * 0.05, span * 0.01, span * 0.02);
    leftWing.add(new THREE.Mesh(wingGeometry(-1, span), mats.wing));
    bodyGroup.add(leftWing);

    const flapHz = 3.0 + 3.0 * hash01(`${entityId}:flap_hz`);
    const flapPhase = hash01(`${entityId}:flap_phase`) * Math.PI * 2;
    const outlineGeo = new THREE.BoxGeometry(
        span, span * 0.28, span * 0.58);
    group.name = `bird_${entityId}`;

    return {
        group, bodyGroup, leftWing, rightWing, flapHz, flapPhase,
        materials, outlineGeo,
        fade: {
            set transparent(v) {
                materials.forEach((m) => { m.transparent = v; });
            },
            set opacity(v) {
                materials.forEach((m) => { m.opacity = v; });
            },
            set needsUpdate(v) {
                materials.forEach((m) => { m.needsUpdate = v; });
            },
        },
    };
}

/* Flap both wings around the shoulder z axis. A little dihedral keeps
   the silhouette readable at the bottom of each stroke. */
export function fn_animateBird(bird, timeMs) {
    const seconds = timeMs / 1000.0;
    const wave = Math.sin(
        seconds * Math.PI * 2 * bird.flapHz + bird.flapPhase);
    const angle = 0.10 + wave * 0.72;
    bird.rightWing.rotation.z = angle;
    bird.leftWing.rotation.z = -angle;
    bird.bodyGroup.rotation.z = wave * 0.025;
}
