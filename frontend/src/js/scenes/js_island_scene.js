/* ********************************************************************************
*   Island scene: sea + island rescue terrain (world/island_world.js)
*
*   ?scene=island on any page, or index_4w_island.html. The island sits
*   in the scene frame (x north, z east) with the origin at the first
*   vehicle home (the boat anchor); ?island_offset=n,e moves it.
*********************************************************************************** */

import * as THREE from 'three';
import SimObject from '../js_object.js';
import { CBaseScene } from './js_base_scene.js';
import { IslandWorld } from '../world/island_world.js';

export class CIslandScene extends CBaseScene {
    constructor(worldInstance) {
        super(worldInstance, { tileRange: 0 });
        this.m_island = new IslandWorld(worldInstance);
    }

    init(p_XZero, p_YZero) {
        this._addLights();
        this.m_island.fn_load();
        // per-frame hook for the water animation
        const driver = new SimObject('island_driver');
        driver.fn_addMesh(new THREE.Group());
        driver.fn_setAnimate(() => this.m_island.fn_update());
        this.world.fn_addRobot('island_driver', driver);
        this.world.v_scene.add(driver.fn_getMesh());
    }

    // one fixed world: no tiles to stream, nothing to rebuild on a new home
    updateTiles(_x, _y) { }
    async loadMapFromHome(_lat, _lng) { }
    fn_onNewTileCreated(_x, _y) { }
    fn_onTileRemoved(_x, _y) { }
}
