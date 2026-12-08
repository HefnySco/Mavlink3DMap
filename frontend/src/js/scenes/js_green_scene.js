import * as THREE from 'three';
import { getMetersPerDegreeLng, metersPerDegreeLat, _map_lat, _map_lng } from '../js_globals.js';
import { CBaseScene } from './js_base_scene.js';
import { Building } from '../physical_objects/js_building.js';
import SimObject from '../js_object.js';
import { GreenWorld, fn_groundStyle } from '../world/green_world.js';
import { DesertWorld } from '../world/desert_world.js';

const PI_div_2 = Math.PI / 2;

/* ********************************************************************************
*   Green field scene (sceneType 'greengrass', the default).
*
*   Default: the procedural countryside of world/green_world.js. The map
*   tiles stay as invisible bookkeeping markers, so the per-tile hooks
*   (buildings, cars, planes, airports) work as before; objects that
*   stand on the ground spawn only inside the flat play area.
*
*   ?ground=desert (or window.groundStyle = 'desert', index_4w_desert.html):
*   the dune desert of world/desert_world.js, same hooks.
*   ?ground=classic: the old flat forest PNG tiles under ambient light.
*********************************************************************************** */
export class CGrassScene extends CBaseScene {
    constructor(worldInstance, homeLat = _map_lat, homeLng = _map_lng) {
        super(worldInstance, { homeLat, homeLng, tileRange: 2 });
        this.m_env_name = 'forest';
        this.m_max_titles_lat = 2;
        this.m_max_titles_lng = 2;
        this.zoomLevel = 16;
        const style = fn_groundStyle();
        this.m_classic = style === 'classic';
        // m_green: the procedural world (countryside or desert); null in classic mode
        this.m_green = this.m_classic ? null
            : (style === 'desert' ? new DesertWorld(worldInstance) : new GreenWorld(worldInstance));
    }

    init(p_XZero, p_YZero) {
        if (this.m_green) {
            this.m_green.fn_load();
            // per-frame hook for the water and the clouds
            const driver = new SimObject('green_driver');
            driver.fn_addMesh(new THREE.Group());
            driver.fn_setAnimate(() => this.m_green.fn_update());
            this.world.fn_addRobot('green_driver', driver);
            this.world.v_scene.add(driver.fn_getMesh());
        }
        super.init(p_XZero, p_YZero);
    }

    // the countryside brings its own sun, sky and fill light; add them once
    _addLights() {
        if (!this.m_green) super._addLights();
    }

    /* true when a ground object at (x north, z east) stands on the flat play area */
    _onFlatGround(p_x, p_z, p_margin_m = 0) {
        if (!this.m_green) return true;
        return Math.hypot(p_x, p_z) < this.m_green.m_flatRadius - p_margin_m;
    }

    _addCar(p_id, p_x, p_y, p_radius) {
        // the car drives a circle of p_radius around (p_x, p_y)
        if (!this._onFlatGround(p_x, p_y, (p_radius || 0) + 20)) return;
        super._addCar(p_id, p_x, p_y, p_radius);
    }

    _addPlane(p_id, p_x, p_y, p_hight, p_radius) {
        // a plane parked on the ground needs flat ground
        if (p_hight < 1 && !this._onFlatGround(p_x, p_y, 30)) return;
        super._addPlane(p_id, p_x, p_y, p_hight, p_radius);
    }

    updateTiles(droneX, droneY) {
        const adjustedX = droneX - this.displacementX;
        const adjustedY = -droneY - this.displacementY;

        // Convert vehicle position to geographic coordinates
        const centerLat = this.homeLat + (adjustedX / metersPerDegreeLat);
        const metersPerDegreeLng = getMetersPerDegreeLng(centerLat);
        const centerLng = this.homeLng + (adjustedY / metersPerDegreeLng);

        // Calculate current Mapbox tile coordinates for vehicle position
        const n = Math.pow(2, this.zoomLevel);
        const gridTileX = Math.floor((centerLng + 180) / 360 * n);
        const gridTileY = Math.floor((1 - Math.log(Math.tan(centerLat * Math.PI / 180) + 1 / Math.cos(centerLat * Math.PI / 180)) / Math.PI) / 2 * n);

        // Create a set of required tile coordinates, including preload range
        const requiredTiles = new Set();
        const preloadRange = this.tileRange + 1;
        for (let x = gridTileX - preloadRange; x <= gridTileX + preloadRange; x++) {
            for (let y = gridTileY - preloadRange; y <= gridTileY + preloadRange; y++) {
                requiredTiles.add(`${x},${y}`);
            }
        }

        // Remove tiles outside extended range (tileRange + 2)
        const maxRange = this.tileRange + 2;
        for (const key of this.tiles.keys()) {
            const [x, y] = key.split(',').map(Number);
            if (Math.abs(x - gridTileX) > maxRange || Math.abs(y - gridTileY) > maxRange) {
                const tile = this.tiles.get(key);
                const centerX = tile?.position?.x ?? 0;
                const centerY = tile?.position?.z ?? 0;
                this.world.v_scene.remove(tile);
                if (tile.material?.map) tile.material.map.dispose();
                tile.material?.dispose?.();
                tile.geometry?.dispose?.();
                this.tiles.delete(key);
                if (typeof this.fn_onTileRemoved === 'function') {
                    this.fn_onTileRemoved(centerX, centerY);
                }
            }
        }

        // Add new tiles
        for (const key of requiredTiles) {
            if (!this.tiles.has(key)) {
                const [tileX, tileY] = key.split(',').map(Number);
                // Convert tile center back to world coordinates
                const lon = (tileX + 0.5) / n * 360 - 180;
                const latRad = Math.atan(0.5 * (Math.exp(Math.PI - 2 * Math.PI * (tileY + 0.5) / n) - Math.exp(-(Math.PI - 2 * Math.PI * (tileY + 0.5) / n))));
                const lat = (180 / Math.PI) * latRad;
                const p_XZero = (lat - this.homeLat) * metersPerDegreeLat - this.displacementX;
                const p_YZero = (lon - this.homeLng) * getMetersPerDegreeLng(lat) - this.displacementY;
                this._addMapboxTile(p_XZero, p_YZero, tileX, tileY);
            }
        }
    }

    _adjustCameras(p_XZero, p_YZero) {
            for (let j = 0; j < this.world.m_objects_attached_cameras.length; ++j) {
                const cam = this.world.m_objects_attached_cameras[j];
                if (cam instanceof THREE.PerspectiveCamera) {
                    // Position camera above the vehicle with an offset
                    cam.position.set(p_XZero + 5, 5, p_YZero);
                    cam.lookAt(new THREE.Vector3(p_XZero, 0, p_YZero));
                    // Update OrbitControls if present
                    if (cam.m_controls) {
                        cam.m_controls.target.set(p_XZero, 0, p_YZero);
                        cam.m_controls.update();
                    }
                }
            }
    }

    _addMapboxTile(p_XZero, p_YZero, tileX, tileY) {
        const adjustedX = p_XZero + this.displacementX;
        const adjustedY = p_YZero + this.displacementY;

        const centerLat = this.homeLat + (adjustedX / metersPerDegreeLat);
        const metersPerDegreeLng = getMetersPerDegreeLng(centerLat);
        const centerLng = this.homeLng + (adjustedY / metersPerDegreeLng);

        // Compute actual tile bounds
        const n = Math.pow(2, this.zoomLevel);
        const lonLeft = tileX / n * 360 - 180;
        const lonRight = (tileX + 1) / n * 360 - 180;
        const deltaLng = lonRight - lonLeft;

        const latNorth = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(Math.PI - 2 * Math.PI * tileY / n) - Math.exp(-(Math.PI - 2 * Math.PI * tileY / n))));
        const latSouth = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(Math.PI - 2 * Math.PI * (tileY + 1) / n) - Math.exp(-(Math.PI - 2 * Math.PI * (tileY + 1) / n))));
        const deltaLat = latNorth - latSouth;

        // Compute dimensions in meters
        const tileWidth = deltaLng * metersPerDegreeLng;
        const tileHeight = deltaLat * metersPerDegreeLat;
        const x= tileX % this.m_max_titles_lng;
        const y= tileY % this.m_max_titles_lat;
        const tileUrl = `../../models/images/${this.m_env_name}/${this.m_env_name}_${x}_${y}.png?${this.zoomLevel}`;

        if (this.m_green) {
            // countryside mode: an invisible marker keeps the tile bookkeeping
            // and the per-tile object hooks; the ground itself is green_world
            const marker = new THREE.Object3D();
            marker.position.set(p_XZero, 0, p_YZero);
            marker.name = `green_tile_${tileX}_${tileY}`;
            this.tiles.set(`${tileX},${tileY}`, marker);
            if (typeof this.fn_onNewTileCreated === 'function') {
                this.fn_onNewTileCreated(p_XZero, p_YZero);
            }
            return;
        }

        const geometry = new THREE.PlaneGeometry(tileWidth, tileHeight);
        this.textureLoader.load(
            tileUrl,
            (loadedTexture) => {
                const material = new THREE.MeshBasicMaterial({ map: loadedTexture, side: THREE.DoubleSide });
                const tile = new THREE.Mesh(geometry, material);
                tile.position.set(p_XZero, -0.01, p_YZero);
                tile.rotation.x = -PI_div_2;
                tile.rotation.z = -PI_div_2;
                const tileKey = `${tileX},${tileY}`;
                this.tiles.set(tileKey, tile);
                this.world.v_scene.add(tile);
                if (typeof this.fn_onNewTileCreated === 'function') {
                    this.fn_onNewTileCreated(p_XZero, p_YZero);
                }
            },
            undefined,
            (error) => {
                console.error('Failed to load green scene tile texture', tileUrl, error);
            }
        );
    }

    _addBuildings(p_XZero, p_YZero) {
        if (!this.m_green) {
            CBaseScene.prototype._addBuildings.call(this, p_XZero, p_YZero, 2);
            return;
        }
        // countryside: the same random spread as CBaseScene, but only on the
        // flat play area and off the pad, the roads and the pond
        const tag = `${p_XZero},${p_YZero}`;
        for (let i = 0; i < 2; i++) {
            for (let tries = 0; tries < 6; tries++) {
                const x = p_XZero - 160 + Math.random() * 320;
                const z = p_YZero - 160 + Math.random() * 440;
                if (!this._onFlatGround(x, z, 15) || !this.m_green.fn_isFreeSpot(x, z, 10)) continue;
                Building.create(this.world, {
                    url: './models/building1.json',
                    position: { x, y: 0.01, z },
                    width: 8,
                    height: 12,
                    depth: null,
                    rotationY: 0,
                    tag,
                    onLoaded: (obj) => this._registerObjects(obj, tag)
                });
                break;
            }
        }
    }
}