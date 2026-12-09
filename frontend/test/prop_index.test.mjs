// PropIndex clear-zone test - node --test (SL-0263). The green and desert
// worlds tag decoration with userData.propPad; the world-stream scene hides
// every prop that reaches into a truth entity, area or obstacle zone.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { PropIndex, fn_distToPolygon } from '../src/js/world/prop_index.js';

/* a row of instanced "trees" every 5 m along x (z = 0), pad 3 m, plus
   one plain mesh "tent" at (0, 40) with pad 2 m */
function _world() {
    const root = new THREE.Group();
    const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1),
        new THREE.MeshBasicMaterial(), 21);
    const m = new THREE.Matrix4();
    for (let i = 0; i < 21; ++i) im.setMatrixAt(i, m.makeTranslation(i * 5 - 50, 0, 0));
    im.userData.propPad = 3;
    const tent = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    tent.position.set(0, 0, 40);
    tent.userData.propPad = 2;
    const untagged = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    root.add(im, tent, untagged);
    return { root, im, tent, untagged };
}

function _hiddenX(im) {
    const m = new THREE.Matrix4(), out = [];
    for (let i = 0; i < im.count; ++i) {
        im.getMatrixAt(i, m);
        if (m.elements[0] === 0 && m.elements[5] === 0) out.push(i * 5 - 50);
    }
    return out;
}

test('only tagged props are indexed', () => {
    const { root } = _world();
    assert.equal(new PropIndex(root).count, 22);
});

test('a circle hides every prop that reaches into it, anchor + pad', () => {
    const { root, im } = _world();
    const idx = new PropIndex(root);
    // r 15 + pad 3: anchors at |x| < 18 go -> -15..15
    assert.equal(idx.fn_clearCircle(0, 0, 15), 7);
    assert.deepEqual(_hiddenX(im), [-15, -10, -5, 0, 5, 10, 15]);
    // hidden props stay hidden and are not counted twice
    assert.equal(idx.fn_clearCircle(0, 0, 15), 0);
    assert.equal(idx.hidden, 7);
});

test('a plain mesh prop is hidden with visible=false', () => {
    const { root, tent, untagged } = _world();
    const idx = new PropIndex(root);
    assert.equal(idx.fn_clearCircle(0, 30, 9), 1);       // 10 m < 9 + 2
    assert.equal(tent.visible, false);
    assert.equal(untagged.visible, true);
});

test('a polygon hides props inside it and within margin + pad', () => {
    const { root, im } = _world();
    const idx = new PropIndex(root);
    const square = [[20, -5], [30, -5], [30, 5], [20, 5]];
    // inside: 20, 25, 30; margin 10 + pad 3 reaches anchors 8 < x < 43
    idx.fn_clearPolygon(square, 10);
    assert.deepEqual(_hiddenX(im), [10, 15, 20, 25, 30, 35, 40]);
});

test('distance to a polygon is 0 inside and the edge distance outside', () => {
    const sq = [[0, 0], [10, 0], [10, 10], [0, 10]];
    assert.equal(fn_distToPolygon(5, 5, sq), 0);
    assert.equal(fn_distToPolygon(13, 5, sq), 3);
    assert.equal(fn_distToPolygon(13, 14, sq), 5);
});
