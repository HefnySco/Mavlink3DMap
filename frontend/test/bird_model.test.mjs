/* bird_model tests - node --test. The scene owns entity yaw with the
 * world-stream convention rotation.y=-heading. These tests pin the
 * model-local compensation that makes the bird nose point along compass
 * heading in the x=north,z=east world frame.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { fn_makeBirdModel, fn_animateBird } from '../src/js/world/bird_model.js';

function noseDirection(heading_deg) {
    const root = new THREE.Group();
    root.rotation.y = -heading_deg * Math.PI / 180;
    const bird = fn_makeBirdModel('test_bird', 0.4);
    root.add(bird.group);
    root.updateMatrixWorld(true);
    const nose = bird.bodyGroup.localToWorld(new THREE.Vector3(0, 0, 1));
    const origin = bird.bodyGroup.localToWorld(new THREE.Vector3(0, 0, 0));
    const direction = nose.sub(origin);
    direction.y = 0;
    return direction.normalize();
}

test('nose follows compass heading in the world frame', () => {
    for (const heading_deg of [0, 45, 90, 180, 270, 359]) {
        const rad = heading_deg * Math.PI / 180;
        const want = new THREE.Vector3(Math.cos(rad), 0, Math.sin(rad));
        const got = noseDirection(heading_deg);
        assert.ok(got.distanceTo(want) < 1e-9,
            `heading ${heading_deg}: got ${got.toArray()} want ${want.toArray()}`);
    }
});

test('flap rate is deterministic, bounded and entity-specific', () => {
    const a1 = fn_makeBirdModel('bird_a', 0.4);
    const a2 = fn_makeBirdModel('bird_a', 0.4);
    const b = fn_makeBirdModel('bird_b', 0.4);
    assert.equal(a1.flapHz, a2.flapHz);
    assert.equal(a1.flapPhase, a2.flapPhase);
    for (const bird of [a1, b]) {
        assert.ok(bird.flapHz >= 3.0 && bird.flapHz <= 6.0,
            `flapHz ${bird.flapHz}`);
    }
    assert.notEqual(`${a1.flapHz}:${a1.flapPhase}`,
                    `${b.flapHz}:${b.flapPhase}`);
});

test('wing animation mirrors the wings and moves over time', () => {
    const bird = fn_makeBirdModel('flap_test', 0.4);
    fn_animateBird(bird, 1000);
    const right0 = bird.rightWing.rotation.z;
    const left0 = bird.leftWing.rotation.z;
    assert.ok(Math.abs(right0 + left0) < 1e-12,
        `right ${right0} left ${left0}`);
    fn_animateBird(bird, 1125);
    assert.notEqual(bird.rightWing.rotation.z, right0);
    assert.ok(Math.abs(bird.rightWing.rotation.z +
                       bird.leftWing.rotation.z) < 1e-12);
});
