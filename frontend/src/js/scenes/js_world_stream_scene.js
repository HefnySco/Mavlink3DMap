/* ********************************************************************************
*   world-stream world scene (TASK-P5-14)
*
*   Selected by ?world=ws://127.0.0.1:<stream_port> - connects to the
*   simulation harness de.worldstream/1 feed and draws the world the
*   fleet is playing in: obstacles (buildings opaque, canopies a
*   translucent crown), truth entities with their latest look state
*   (seen / miss / occluded - occluded shows as an outline), bot
*   world-model targets with uncertainty rings, reported detections,
*   and ground-anchored clutter - all in the harness reference frame
*   (hello.origin, M_PER_DEG_LAT = 111320 flat earth), the same frame
*   the MAVLink vehicles are placed in once the stream's hello arrives.
*   Fully offline: no tiles, no CDN, no external fetches.
*********************************************************************************** */
import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { CBaseScene } from './js_base_scene.js';
import SimObject from '../js_object.js';
import { WorldClient } from '../world/world_client.js';
import { RenderCameras } from '../world/render_cameras.js';
import { RenderMonitor } from '../world/render_monitor.js';
import { fn_makeWorldConverter } from '../world/geo.js';
import { IslandWorld, fn_islandRequested } from '../world/island_world.js';
import { GreenWorld } from '../world/green_world.js';
import { DesertWorld } from '../world/desert_world.js';
import { PhysicsRig } from '../world/physics_rig.js';
import { fn_makeBirdModel, fn_animateBird } from '../world/bird_model.js';
import { EVENTS as js_event } from '../js_eventList.js';
import { js_eventEmitter } from '../js_eventEmitter.js';

const PI_div_2 = Math.PI / 2;
const TICK_MS = 100;                    // stream ticks arrive at 10 Hz
const DETECTION_MARKER_MAX = 40;
const TARGET_RING_RADIUS_M = 5.0;

/* SL-0263 clear zones: the world YAML is the truth, so the procedural
   green/desert decoration keeps out of these (metres) */
const CLEAR_ENTITY_M = 15;              // around every truth entity
const CLEAR_OBSTACLE_M = 0;             // inside every obstacle polygon
const CLEAR_MOVE_M = 2;                 // re-clear a moving entity after this

/* &scene=green|desert -> that ground, else null (island and the plain
   plane are handled apart) */
function fn_proceduralGround() {
    let v = null;
    try {
        v = new URLSearchParams(window.location.search || '').get('scene');
    } catch (_) { /* no window: plain plane */ }
    v = (v || '').trim().toLowerCase();
    return (v === 'green' || v === 'desert') ? v : null;
}

/* AN-0211 phone rig: cls pad carries the real de_precland board
   textures (rendered from droneengage_precision_landing's
   landing-target.json / landing-target-aruco.json layouts) and
   person/car entities carry photo billboards so a phone watching the
   monitor feed sees what de_perceive/de_precland would see on a real
   field. The board image is the marker area plus its quiet zone baked
   onto a square, centred - the pad quad edge is the entity size_m. */
const PAD_TAG_TEXTURE_URL =
    new URL('../objects/textures/pad_tag36h11.png', import.meta.url).href;
const PAD_ARUCO_TEXTURE_URL =
    new URL('../objects/textures/pad_aruco5x5.png', import.meta.url).href;
const PERSON_TEXTURE_URLS = [
    new URL('../objects/textures/person.png', import.meta.url).href,
    new URL('../objects/textures/person2.png', import.meta.url).href,
];
const CAR_TEXTURE_URL =
    new URL('../objects/textures/car.png', import.meta.url).href;
const PERSON_HEIGHT_PER_SIZE = 3.4;    // size_m 0.5 -> ~1.7 m tall

/* SL-0265 posed person (pose: standing | lying): a low-poly 3D body so a
   camera sees the real silhouette from any angle - from straight above
   too - and the ID pass paints exactly that shape. Clothes by id hash. */
const POSE_SHIRTS = [0xc0392b, 0x2e5fa8, 0xe0b020, 0xe67e22, 0xe8e8e8,
                     0x3d7a3a, 0x7f8c8d, 0x222222, 0x8e44ad, 0xd4ff2a];
const POSE_TROUSERS = [0x1f2a44, 0x1a1a1a, 0x8b7d5a, 0x555b63, 0x34507a];
const POSE_SKIN = [0xf1c8a8, 0xd9a57e, 0xb07850, 0x7a4b2c];
const POSE_HAIR = [0x1d1712, 0x4a3220, 0x8a6a3a, 0xb8b0a0];
const PERSON_ASPECT = 150 / 415;       // billboard crop w/h
const CAR_ASPECT = 360 / 640;          // billboard crop w/h

// per-cls display colors (entity truth layer)
const CLS_COLORS = {
    person: 0xe8873a,
    phone: 0x3ad2e8,
    car: 0x9aa4ad,
    bird: 0x30363c,
    pad: 0xffffff,
    pad_aruco: 0xffffff,
    clutter: 0x888888,
};

// entity state ring colors (also the F2 map key swatches)
const STATE_RING_COLORS = {
    unseen: 0x666666, seen: 0x33cc66, miss: 0xddaa33, occluded: 0xdd4444,
};

export class CWorldStreamScene extends CBaseScene {
    constructor(worldInstance, streamUrl, renderMode, sinkUrl) {
        super(worldInstance, { tileRange: 0 });
        this.m_client = new WorldClient(streamUrl);
        // P5-15: 'cameras' turns this scene into the headless render
        // farm (frames to the v4l2 sink) instead of a viewer
        this.m_renderMode = renderMode || null;
        this.m_sinkUrl = sinkUrl || null;
        this.m_renderFarm = null;
        // AN-0210: 'monitor' is the phone-rig view - one rig camera
        // full screen on a physical monitor
        this.m_monitor = null;
        this.m_physicsRig = new PhysicsRig(this);
        this.m_converter = null;          // built on hello.origin
        this.m_hello = null;
        this.m_entitySpecs = new Map();   // id -> hello entity spec
        this.m_textureCache = new Map();  // url -> THREE.Texture
        this.m_entities = new Map();      // id -> visual record
        this.m_clutterMeshes = new Map();
        this.m_targetMarkers = new Map();
        this.m_detectionMarkers = [];
        this.m_overlay = null;
        this.m_obstacleGroup = null;
        // SL-0263: &scene=green|desert procedural ground + its clear zones
        this.m_groundStyle = fn_proceduralGround();
        this.m_ground = null;
        this.m_clearedAt = new Map();     // entity id -> {x, z} last cleared
        this.m_hudEl = null;
        this.m_hudRows = new Map();       // tid -> div
        this.m_hudStatus = null;
        this.m_hudClock = null;
        this.m_hudRefreshAt = 0;
        this.m_connState = false;

        // vehicles' altitude reference: first reported vehicle home in
        // raw MAVLink mm - same convention as CBaseScene.refAlt. refLat
        // is set from hello.origin earlier, which makes the base
        // scene's own home handler a no-op, so alt lands here instead
        js_eventEmitter.fn_subscribe(js_event.EVT_VEHICLE_HOME_CHANGED,
            this, (p_me, { alt }) => {
                if (p_me.refAlt === null) p_me.refAlt = alt;
            });

        this.m_client.fn_onHello = (m) => this._onHello(m);
        this.m_client.fn_onTick = (m) => this._onTick(m);
        this.m_client.fn_onCmd = (m) => this.m_physicsRig.fn_onCmd(m);
        this.m_client.fn_onConnectionChange = (c) => {
            this.m_connState = c;
            this._hudUpdateStatus();
        };
    }

    // -------------------------------------------------- scene hooks

    init(p_XZero, p_YZero) {
        this._addLights();
        this._buildGround();
        this._buildHud();
        // a robot-registered driver object gives the scene a per-frame
        // hook (10 Hz ticks -> render-rate interpolation)
        const driver = new SimObject('world_stream_driver');
        driver.fn_addMesh(new THREE.Group());
        driver.fn_setAnimate(() => this._onFrame());
        this.world.fn_addRobot('world_stream_driver', driver);
        this.world.v_scene.add(driver.fn_getMesh());
        this.m_client.fn_connect();
    }

    // the world scene has no tile system - one ground plane, no reloads
    updateTiles(_x, _y) { }
    async loadMapFromHome(_lat, _lng) { }
    fn_onNewTileCreated(_x, _y) { }

    _addLights() {
        // the green and desert worlds bring their own sky, sun and fog
        if (this.m_groundStyle) return;
        this.world.v_scene.add(new THREE.AmbientLight(0xffffff, 0.65));
        const sun = new THREE.DirectionalLight(0xffffff, 0.8);
        sun.position.set(200, 400, 100);
        this.world.v_scene.add(sun);
    }

    /* Vehicle frame hook: c_ArduVehicles delegates its lat/lng -> xyz
       conversion here when the world scene is active, so vehicles use
       the harness formula and hello.origin - cm-level parity (D2).
       Before hello, returns null - the caller falls back to the
       vehicle's own home-relative frame, so a stream that never comes
       (a bare sim URL without a world feed, or a page opened early)
       still shows movement instead of pinning the drone at 0,0,0. */
    fn_vehicleLocalXYZ(lat, lng, altAbsM, fallbackAltM) {
        if (!this.m_converter) return null;
        const { x, z } = this.m_converter.fn_latLngToXZ(lat, lng);
        const refAltM = (this.refAlt !== null && this.refAlt !== undefined)
            ? this.refAlt / 1000.0 : (fallbackAltM || 0);
        return { x, y: altAbsM - refAltM, z };
    }

    // ------------------------------------------------- stream events

    _onHello(msg) {
        this.m_hello = msg;
        const [originLat, originLng] = msg.origin;
        this.m_converter = fn_makeWorldConverter(originLat, originLng);
        // base-scene reference in degrees - vehicles align to it through
        // fn_vehicleLocalXYZ; home events no longer move the frame
        this.refLat = originLat;
        this.refLng = originLng;
        this.homeLat = originLat;
        this.homeLng = originLng;

        this._buildObstacles(msg.obstacles || []);
        this.m_physicsRig.fn_onHello(msg);
        // SL-0268: an area is a search outline for the viewer; in the
        // camera farm it would paint a cyan line into the frames
        if (this.m_renderMode !== 'cameras') this._buildAreas(msg.areas || {});
        this._clearGroundZones(msg);
        for (const e of (msg.entities || [])) {
            this.m_entitySpecs.set(e.id, e);
            this._hudAddEntity(e.id, e.cls);
        }
        // 'cameras' is headless-farm only; 'full' renders the cameras
        // AND keeps the viewer chrome on
        if ((this.m_renderMode === 'cameras' || this.m_renderMode === 'full')
                && !this.m_renderFarm) {
            this.m_renderFarm = new RenderCameras(
                this.world, this, this.m_client, this.m_sinkUrl);
            this.m_renderFarm.fn_start(msg);
        }
        if (this.m_renderMode === 'monitor' && !this.m_monitor) {
            this.m_monitor = new RenderMonitor(
                this.world, this, this.m_client);
            this.m_monitor.fn_start(msg);
        }
        this._frameCameraOnWorld();
        this._hudUpdateStatus();
    }

    _onTick(msg) {
        if (!this.m_converter) return;
        this.m_physicsRig.fn_onTick(msg);
        const now = performance.now();
        const seen = new Set();
        for (const e of (msg.entities || [])) {
            seen.add(e.id);
            this._updateEntity(e, now);
        }
        for (const id of [...this.m_entities.keys()]) {
            if (!seen.has(id)) this._removeEntity(id);
        }
        for (const id of [...this.m_entitySpecs.keys()]) {
            if (!seen.has(id)) this._removeEntity(id);
        }
        this._updateClutter(msg.clutter || []);
        if (msg.overlay) {
            this.m_overlay = msg.overlay;
            this._updateTargets(msg.overlay.targets || {});
            this._updateDetections(msg.overlay.detections || []);
            this._applyEntityStates(msg.overlay.states || {});
        }
        if (now >= this.m_hudRefreshAt) {
            this.m_hudRefreshAt = now + 500;
            this._hudRefresh(msg);
        }
    }

    _onFrame() {
        if (this.m_island) this.m_island.fn_update();
        if (this.m_ground) this.m_ground.fn_update();
        if (!this.m_converter) return;
        this.m_physicsRig.fn_onFrame();
        if (this.m_monitor) this.m_monitor.fn_onFrame();
        const now = performance.now();
        for (const rec of this.m_entities.values()) {
            if (!rec.hasPos) continue;
            const a = Math.min(1.0, (now - rec.t0) / TICK_MS);
            rec.mesh.position.set(
                rec.prev.x + (rec.next.x - rec.prev.x) * a,
                rec.prev.y + (rec.next.y - rec.prev.y) * a,
                rec.prev.z + (rec.next.z - rec.prev.z) * a);
            rec.mesh.rotation.y = -rec.heading * Math.PI / 180.0;
            if (rec.bird) {
                rec.bird.group.rotation.x =
                    -(rec.climb || 0) * Math.PI / 180.0;
                fn_animateBird(rec.bird, now);
            }
        }
    }

    // --------------------------------------------------- world build

    _buildGround() {
        // &scene=island: sea + island rescue terrain instead of the
        // green plane (frame origin = hello.origin, water level 0)
        if (fn_islandRequested()) {
            this.m_island = new IslandWorld(this.world);
            this.m_island.fn_load();
            return;
        }
        // &scene=green|desert (SL-0263): the countryside or the desert;
        // the render farm gets the lighter level of detail
        if (this.m_groundStyle) {
            const opts = { lite: this.m_renderMode === 'cameras' };
            this.m_ground = this.m_groundStyle === 'desert'
                ? new DesertWorld(this.world, opts)
                : new GreenWorld(this.world, opts);
            this.m_ground.fn_load();
            return;
        }
        const geometry = new THREE.PlaneGeometry(4000, 4000);
        const material = new THREE.MeshLambertMaterial({ color: 0x4a7c3a });
        const ground = new THREE.Mesh(geometry, material);
        ground.rotation.x = -PI_div_2;
        ground.position.y = -0.05;
        this.world.v_scene.add(ground);
        // local forest texture tiles when present - cosmetic only;
        // the color above is the offline fallback
        this.textureLoader.load(
            '/models/images/forest/forest_0_0.png',
            (tex) => {
                tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
                tex.repeat.set(160, 160);
                material.map = tex;
                material.color.set(0xffffff);
                material.needsUpdate = true;
            },
            undefined,
            () => { /* offline fallback: plain green plane */ });
    }

    /* footprint ring (lat/lng) -> THREE.Shape in the (north, -east)
       plane; extruded along +z then rotated -PI/2 about x so shape.y
       becomes world z = east and the extrusion becomes +y up */
    _footprintShape(poly) {
        const shape = new THREE.Shape();
        poly.forEach(([lat, lng], i) => {
            const { x, z } = this.m_converter.fn_latLngToXZ(lat, lng);
            if (i === 0) shape.moveTo(x, -z);
            else shape.lineTo(x, -z);
        });
        shape.closePath();
        return shape;
    }

    _buildObstacles(obstacles) {
        if (this.m_obstacleGroup) {
            this.world.v_scene.remove(this.m_obstacleGroup);
        }
        const group = new THREE.Group();
        for (const obs of obstacles) {
            if (!obs.poly || obs.poly.length < 3) continue;
            const depth = Math.max(0.1, obs.height_m - (obs.base_m || 0));
            const geometry = new THREE.ExtrudeGeometry(
                this._footprintShape(obs.poly),
                { depth, bevelEnabled: false });
            if (obs.kind === 'building') {
                const mesh = new THREE.Mesh(geometry,
                    new THREE.MeshLambertMaterial({ color: 0x6b655e }));
                mesh.rotation.x = -PI_div_2;
                mesh.position.y = obs.base_m || 0;
                group.add(mesh);
            } else {
                // canopy: a translucent crown band; opacity loosely
                // follows gap_fraction (cosmetic - occlusion truth is
                // the world model's, not this mesh's)
                const opacity = Math.max(0.25, Math.min(0.85,
                    1.0 - (obs.gap_fraction ?? 0.5)));
                const mesh = new THREE.Mesh(geometry,
                    new THREE.MeshLambertMaterial({
                        color: 0x2e6b2e, transparent: true,
                        opacity, depthWrite: false
                    }));
                mesh.rotation.x = -PI_div_2;
                mesh.position.y = obs.base_m || 0;
                group.add(mesh);
                // sparse deterministic tree cones for readability
                this._scatterTrees(group, obs);
            }
        }
        this.m_obstacleGroup = group;
        this.world.v_scene.add(group);
    }

    _scatterTrees(group, obs) {
        const pts = obs.poly.map(([lat, lng]) =>
            this.m_converter.fn_latLngToXZ(lat, lng));
        const xs = pts.map(p => p.x), zs = pts.map(p => p.z);
        const minX = Math.min(...xs), maxX = Math.max(...xs);
        const minZ = Math.min(...zs), maxZ = Math.max(...zs);
        const area = (maxX - minX) * (maxZ - minZ);
        const count = Math.min(60, Math.max(6, Math.floor(area / 400)));
        // a tree per scatter point: trunk rooted on the ground, crown
        // cone filling the canopy band [base_m, height_m]
        const baseM = obs.base_m || 0;
        const topM = obs.height_m || 10;
        const crownH = Math.max(1.0, topM - baseM);
        const trunkH = Math.max(0.5, baseM + crownH * 0.2);
        const trunkGeo = new THREE.CylinderGeometry(0.12, 0.22, trunkH, 5);
        const crownGeo = new THREE.ConeGeometry(
            Math.max(1.2, crownH * 0.35), crownH, 6);
        const trunkMat = new THREE.MeshLambertMaterial({ color: 0x5a4632 });
        const treeMat = new THREE.MeshLambertMaterial({ color: 0x3f5d33 });
        let placed = 0;
        for (let i = 0; placed < count && i < count * 20; ++i) {
            // deterministic scatter inside the footprint
            const rx = _hash01(`${obs.id}:${i}`);
            const rz = _hash01(`${obs.id}:${i}:z`);
            const px = minX + rx * (maxX - minX);
            const pz = minZ + rz * (maxZ - minZ);
            if (!_pointInPolyXZ(px, pz, pts)) continue;
            const tree = new THREE.Group();
            const trunk = new THREE.Mesh(trunkGeo, trunkMat);
            trunk.position.y = trunkH / 2;
            const crown = new THREE.Mesh(crownGeo, treeMat);
            crown.position.y = baseM + crownH / 2;
            tree.add(trunk, crown);
            tree.position.set(px, 0, pz);
            group.add(tree);
            placed++;
        }
    }

    _buildAreas(areas) {
        const group = new THREE.Group();
        const material = new THREE.LineBasicMaterial({ color: 0x34e0ff });
        for (const [name, spec] of Object.entries(areas)) {
            const poly = spec && (spec.poly || spec.polygon);
            if (!Array.isArray(poly) || poly.length < 3) continue;
            const pts = poly.map(([lat, lng]) => {
                const { x, z } = this.m_converter.fn_latLngToXZ(lat, lng);
                return new THREE.Vector3(x, 0.08, z);
            });
            const geo = new THREE.BufferGeometry().setFromPoints(
                [...pts, pts[0]]);
            const line = new THREE.Line(geo, material);
            group.add(line);
            const center = pts.reduce((a, p) => a.add(p), new THREE.Vector3())
                .multiplyScalar(1 / pts.length);
            const label = this._makeLabel(name, '#34e0ff');
            label.position.copy(center);
            label.position.y = 2.0;
            group.add(label);
        }
        this.world.v_scene.add(group);
    }

    _frameCameraOnWorld() {
        // give every view a sane starting pose over the world origin
        for (const view of (this.world.v_views || [])) {
            const cam = view.m_main_camera;
            if (!cam) continue;
            cam.position.set(60, 60, 60);
            cam.lookAt(new THREE.Vector3(0, 0, 0));
            if (cam.m_controls) {
                cam.m_controls.target.set(0, 0, 0);
                cam.m_controls.update();
            }
        }
    }

    // ----------------------------------------------------- entities

    /* SL-0263: hide the procedural decoration that reaches into an
       obstacle footprint - the world's own canopy and building meshes
       stand there. SL-0268: a world area is a search outline, not a
       thing on the ground, so its decoration stays */
    _clearGroundZones(msg) {
        if (!this.m_ground) return;
        const toXZ = (poly) => poly.map(([lat, lng]) => {
            const { x, z } = this.m_converter.fn_latLngToXZ(lat, lng);
            return [x, z];
        });
        let n = 0;
        for (const obs of (msg.obstacles || [])) {
            if (obs.poly && obs.poly.length >= 3)
                n += this.m_ground.fn_clearPolygon(toXZ(obs.poly), CLEAR_OBSTACLE_M);
        }
        console.log(`[world] ${this.m_groundStyle} ground: ${n} props cleared for obstacles`);
    }

    /* SL-0263: keep the decoration CLEAR_ENTITY_M away from a truth
       entity - static ones on their first tick, moving ones as they go */
    _clearAroundEntity(id, x, z) {
        if (!this.m_ground) return;
        const last = this.m_clearedAt.get(id);
        if (last && Math.hypot(x - last.x, z - last.z) < CLEAR_MOVE_M) return;
        this.m_clearedAt.set(id, { x, z });
        this.m_ground.fn_clearCircle(x, z, CLEAR_ENTITY_M);
    }

    _updateEntity(e, now) {
        const { x, z } = this.m_converter.fn_latLngToXZ(e.lat, e.lng);
        this._clearAroundEntity(e.id, x, z);
        const y = e.alt_m || 0;
        let rec = this.m_entities.get(e.id);
        if (!rec) {
            rec = this._spawnEntity(e);
            this.m_entities.set(e.id, rec);
        }
        const cur = rec.hasPos ? rec.mesh.position : { x, y, z };
        rec.prev = { x: cur.x, y: cur.y, z: cur.z };
        rec.next = { x, y, z };
        rec.t0 = now;
        rec.hasPos = true;
        rec.heading = e.heading_deg || 0;
        rec.climb = e.climb_deg || 0;
        rec.moving = !!e.moving;
    }

    /* Entity photo/board textures are cache-shared across instances;
     * unlike the generic scene disposal this keeps material.map alive. */
    _disposeEntityNode(node) {
        if (!node) return;
        if (node.traverse) {
            node.traverse((child) => {
                if (child.material?.dispose) child.material.dispose();
                if (child.geometry?.dispose) child.geometry.dispose();
            });
        } else {
            if (node.material?.dispose) node.material.dispose();
            if (node.geometry?.dispose) node.geometry.dispose();
        }
    }

    _removeEntity(id) {
        const rec = this.m_entities.get(id);
        if (rec) {
            this.world.v_scene.remove(rec.mesh);
            if (rec.label && rec.label.element)
                rec.label.element.remove();
            this._disposeEntityNode(rec.mesh);
            this.m_entities.delete(id);
        }
        this.m_entitySpecs.delete(id);
        this.m_clearedAt.delete(id);
        const row = this.m_hudRows.get(id);
        if (row) {
            row.remove();
            this.m_hudRows.delete(id);
        }
    }

    /* Photo/board textures are shared across entities; each keeps its
       own material so the occluded state can fade one entity only. */
    _loadEntityTexture(url) {
        let tex = this.m_textureCache.get(url);
        if (!tex) {
            tex = this.textureLoader.load(url);
            this.m_textureCache.set(url, tex);
        }
        return tex;
    }

    /* cls pad (AN-0211): the de_precland tag board lying flat, edge =
     * entity size_m. Entity field board: 'aruco' / 'DICT_5X5_100' (or
     * cls pad_aruco for streams that forward no extra fields) swaps the
     * tag36h11 layout for the AN-0206 ArUco board. */
    _spawnPad(group, e, spec, mat) {
        const board_sel = String(spec.board || '').toLowerCase();
        const use_aruco = board_sel === 'aruco' ||
            board_sel === 'dict_5x5_100' || spec.cls === 'pad_aruco';
        const size_m = spec.size_m || e.size_m || 0.8;
        const geo = new THREE.PlaneGeometry(size_m, size_m);
        mat.map = this._loadEntityTexture(
            use_aruco ? PAD_ARUCO_TEXTURE_URL : PAD_TAG_TEXTURE_URL);
        const mesh = new THREE.Mesh(geo, mat);
        mesh.rotation.x = -PI_div_2;
        mesh.position.y = 0.02;
        group.add(mesh);
        return geo;
    }

    /* person / car (AN-0211): a photo-textured billboard that always
     * faces the active camera - flat low-poly shapes are too weak for
     * the YOLO model the rig phone runs. */
    _spawnBillboard(group, e, spec, url, height_m, aspect) {
        const h = height_m, w = height_m * aspect;
        const mat = new THREE.SpriteMaterial({
            map: this._loadEntityTexture(url), transparent: true });
        const sprite = new THREE.Sprite(mat);
        sprite.scale.set(w, h, 1);
        sprite.position.y = h / 2;
        group.add(sprite);
        // separate material ref for the occluded fade
        return { mat, outlineGeo: new THREE.PlaneGeometry(w, h),
                 outlineY: h / 2 };
    }

    /* SL-0265: a low-poly 3D person, feet at y 0, facing +z when
     * standing; lying = on the back, face up, at a hashed yaw. Returns
     * the spawn record parts {mat, outlineGeo, outlineY}; mat fans the
     * occluded fade out to every body material. */
    _spawnPosedPerson(group, e, pose, height_m) {
        const k = height_m / 1.7;
        const pick = (arr, salt) =>
            arr[Math.floor(_hash01(`${e.id}:${salt}`) * arr.length)];
        const mats = [pick(POSE_SHIRTS, 'shirt'), pick(POSE_TROUSERS, 'legs'),
                      pick(POSE_SKIN, 'skin'), pick(POSE_HAIR, 'hair'),
                      0x2b2b2b]
            .map((c) => new THREE.MeshLambertMaterial({ color: c }));
        const [shirt, trousers, skin, hair, shoes] = mats;
        const lying = pose === 'lying';
        const body = new THREE.Group();
        const part = (geo, mat, x, y, z, rz = 0) => {
            const m = new THREE.Mesh(geo, mat);
            m.position.set(x * k, y * k, z * k);
            m.rotation.z = rz;
            m.scale.setScalar(k);
            body.add(m);
            return m;
        };
        const limb = (r0, r1, len) => {
            const g = new THREE.CylinderGeometry(r0, r1, len, 8);
            g.translate(0, -len / 2, 0);           // pivot at the top
            return g;
        };
        // legs, shoes, hips
        for (const sx of [-1, 1]) {
            part(limb(0.085, 0.065, 0.80), trousers, sx * 0.10, 0.88, 0,
                 sx * (lying ? 0.10 : 0.03));
            part(new THREE.BoxGeometry(0.11, 0.08, 0.24), shoes,
                 sx * (lying ? 0.18 : 0.12), 0.04, 0.04);
        }
        part(new THREE.BoxGeometry(0.36, 0.20, 0.22), trousers, 0, 0.92, 0);
        // torso, shoulders, arms, hands
        const torso = new THREE.CylinderGeometry(0.20, 0.17, 0.56, 10);
        torso.scale(1, 1, 0.62);
        part(torso, shirt, 0, 1.28, 0);
        const sh = new THREE.SphereGeometry(0.075, 8, 6);
        for (const sx of [-1, 1]) {
            part(sh, shirt, sx * 0.21, 1.50, 0);
            const arm = part(limb(0.06, 0.05, 0.62), shirt, sx * 0.23, 1.52, 0,
                             sx * (lying ? 0.55 : 0.10));
            const hand = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), skin);
            hand.position.y = -0.66;
            arm.add(hand);
        }
        // neck, head, hair cap
        part(new THREE.CylinderGeometry(0.05, 0.06, 0.08, 8), skin, 0, 1.58, 0);
        part(new THREE.SphereGeometry(0.105, 12, 10), skin, 0, 1.70, 0.01);
        part(new THREE.SphereGeometry(0.112, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55),
             hair, 0, 1.71, -0.01);
        const yaw = _hash01(`${e.id}:yaw`) * Math.PI * 2;
        let outlineGeo, outlineY;
        if (lying) {
            // rotate -90 deg about x: the front (+z) faces up, the head
            // points to -z; lift so the back rests on the ground
            body.rotation.set(-PI_div_2, yaw, 0, 'YXZ');
            body.position.y = 0.12 * k;
            outlineGeo = new THREE.BoxGeometry(0.62 * k, 0.26 * k, height_m);
            outlineGeo.translate(0, 0, -height_m / 2);
            outlineGeo.rotateY(yaw);
            outlineY = 0.13 * k;
        } else {
            body.rotation.y = yaw;
            outlineGeo = new THREE.BoxGeometry(0.55 * k, height_m, 0.32 * k);
            outlineY = height_m / 2;
        }
        body.name = `person_${pose}`;
        group.add(body);
        const fan = {
            set transparent(v) { mats.forEach((m) => { m.transparent = v; }); },
            set opacity(v) { mats.forEach((m) => { m.opacity = v; }); },
            set needsUpdate(v) { mats.forEach((m) => { m.needsUpdate = v; }); },
        };
        return { mat: fan, outlineGeo, outlineY };
    }

    _spawnEntity(e) {
        const spec = this.m_entitySpecs.get(e.id) || {};
        const cls = e.cls || spec.cls || 'object';
        const group = new THREE.Group();
        const color = CLS_COLORS[cls] ?? 0xccbbaa;
        const mat = new THREE.MeshLambertMaterial({ color });
        let outlineGeo, outlineY, solidMat = mat;
        let bird = null;
        if (cls === 'pad' || cls === 'pad_aruco') {
            outlineGeo = this._spawnPad(group, e, spec, mat);
            outlineY = 0.05;
        } else if (cls === 'bird') {
            const size_m = spec.size_m || e.size_m || 0.4;
            bird = fn_makeBirdModel(e.id, size_m);
            group.add(bird.group);
            solidMat = bird.fade;
            outlineGeo = bird.outlineGeo;
            outlineY = 0;
        } else if (cls === 'person' && spec.pose) {
            const size_m = spec.size_m || e.size_m || 0.5;
            ({ mat: solidMat, outlineGeo, outlineY } = this._spawnPosedPerson(
                group, e, spec.pose, size_m * PERSON_HEIGHT_PER_SIZE));
        } else if (cls === 'person') {
            const size_m = spec.size_m || e.size_m || 0.5;
            const url = PERSON_TEXTURE_URLS[
                Math.floor(_hash01(`${e.id}:tex`) *
                    PERSON_TEXTURE_URLS.length)];
            ({ mat: solidMat, outlineGeo, outlineY } =
                this._spawnBillboard(group, e, spec, url,
                    size_m * PERSON_HEIGHT_PER_SIZE, PERSON_ASPECT));
        } else if (cls === 'car' || cls === 'vehicle') {
            const size_m = spec.size_m || e.size_m || 4.5;
            ({ mat: solidMat, outlineGeo, outlineY } =
                this._spawnBillboard(group, e, spec, CAR_TEXTURE_URL,
                    size_m * CAR_ASPECT, 1 / CAR_ASPECT));
        } else if (cls === 'phone') {
            const geo = new THREE.BoxGeometry(0.2, 0.35, 0.06);
            const m = new THREE.Mesh(geo, mat);
            m.position.y = 0.2;
            group.add(m);
            outlineGeo = geo;
            outlineY = 0.2;
        } else {
            // clutter / default: low-poly humanoid
            const body = new THREE.CylinderGeometry(0.14, 0.18, 0.9, 8);
            const head = new THREE.SphereGeometry(0.14, 8, 6);
            const bm = new THREE.Mesh(body, mat);
            bm.position.y = 0.55;
            const hm = new THREE.Mesh(head, mat);
            hm.position.y = 1.15;
            group.add(bm);
            group.add(hm);
            outlineGeo = body;
            outlineY = 0.55;
        }
        // occluded outline (D4): wireframe shell toggled by state
        const outline = new THREE.Mesh(
            outlineGeo,
            new THREE.MeshBasicMaterial({
                color: 0xff4444, wireframe: true,
                transparent: true, opacity: 0.9
            }));
        outline.scale.setScalar(1.12);
        outline.visible = false;
        if (cls === 'pad' || cls === 'pad_aruco')
            outline.rotation.x = -PI_div_2;
        // match the body's position inside the group
        outline.position.y = outlineY;
        // SL-0265: in the camera farm a posed person carries no viewer
        // chrome - the ring and outline would be in the frames YOLO
        // reads and in the ID pass; they stay detached, state still works.
        // A bird is a camera target too, so the same rule applies.
        const no_camera_chrome =
            (cls === 'person' && spec.pose) || cls === 'bird';
        const chrome = !(no_camera_chrome &&
                         this.m_renderMode === 'cameras');
        if (chrome) group.add(outline);
        const label = this._makeLabel(e.id, '#ffffff');
        label.position.y = 1.6;
        if (chrome) group.add(label);
        // status ring under the entity: grey unseen / green seen /
        // orange miss / red occluded
        const ring = new THREE.Mesh(
            new THREE.RingGeometry(0.5, 0.7, 24),
            new THREE.MeshBasicMaterial({
                color: 0x666666, side: THREE.DoubleSide,
                transparent: true, opacity: 0.8
            }));
        ring.rotation.x = -PI_div_2;
        ring.position.y = 0.03;
        if (chrome) group.add(ring);
        this.world.v_scene.add(group);
        return {
            id: e.id, cls, mesh: group, label, ring, outline,
            solidMat, bird, prev: { x: 0, y: 0, z: 0 },
            next: { x: 0, y: 0, z: 0 }, t0: 0, hasPos: false,
            heading: 0, climb: 0, state: 'unseen'
        };
    }

    _applyEntityStates(states) {
        for (const rec of this.m_entities.values()) {
            const state = states[rec.id] || 'unseen';
            if (state === rec.state) continue;
            rec.state = state;
            rec.outline.visible = state === 'occluded';
            rec.solidMat.transparent = state === 'occluded';
            rec.solidMat.opacity = state === 'occluded' ? 0.35 : 1.0;
            rec.solidMat.needsUpdate = true;
            rec.ring.material.color.set(
                STATE_RING_COLORS[state] || STATE_RING_COLORS.unseen);
        }
    }

    _updateClutter(points) {
        const seen = new Set();
        for (const c of points) {
            seen.add(c.id);
            let mesh = this.m_clutterMeshes.get(c.id);
            const { x, z } = this.m_converter.fn_latLngToXZ(c.lat, c.lng);
            if (!mesh) {
                const mat = new THREE.MeshLambertMaterial({
                    color: CLS_COLORS.clutter });
                const body = new THREE.CylinderGeometry(0.12, 0.15, 0.8, 6);
                mesh = new THREE.Mesh(body, mat);
                mesh.position.y = 0.4;
                this.m_clutterMeshes.set(c.id, mesh);
                this.world.v_scene.add(mesh);
            }
            mesh.position.x = x;
            mesh.position.z = z;
        }
        for (const [id, mesh] of this.m_clutterMeshes) {
            if (!seen.has(id)) {
                this.world.v_scene.remove(mesh);
                mesh.geometry.dispose();
                mesh.material.dispose();
                this.m_clutterMeshes.delete(id);
            }
        }
    }

    // ------------------------------------------------------ overlays

    _updateTargets(targets) {
        const seen = new Set();
        for (const [tid, t] of Object.entries(targets)) {
            const pos = t && t.pos;
            const lat = pos && (pos.lat ?? pos[0]);
            const lng = pos && (pos.lng ?? pos[1]);
            if (lat === undefined || lng === undefined) continue;
            seen.add(tid);
            let marker = this.m_targetMarkers.get(tid);
            const { x, z } = this.m_converter.fn_latLngToXZ(lat, lng);
            if (!marker) {
                marker = new THREE.Group();
                const ring = new THREE.Mesh(
                    new THREE.RingGeometry(
                        TARGET_RING_RADIUS_M * 0.9, TARGET_RING_RADIUS_M, 32),
                    new THREE.MeshBasicMaterial({
                        color: 0xffff55, side: THREE.DoubleSide,
                        transparent: true, opacity: 0.85
                    }));
                ring.rotation.x = -PI_div_2;
                ring.position.y = 0.06;
                marker.add(ring);
                const pin = new THREE.Mesh(
                    new THREE.ConeGeometry(0.5, 1.4, 8),
                    new THREE.MeshLambertMaterial({ color: 0xffe14d }));
                pin.position.y = 1.2;
                marker.add(pin);
                const label = this._makeLabel(
                    `${t.cls || 'target'}:${tid}`, '#ffe14d');
                label.position.y = 2.4;
                marker.add(label);
                this.m_targetMarkers.set(tid, marker);
                this.world.v_scene.add(marker);
            }
            marker.position.x = x;
            marker.position.z = z;
            marker.position.y = pos.alt_m ?? pos[2] ?? 0;
        }
        for (const [tid, marker] of this.m_targetMarkers) {
            if (!seen.has(tid)) {
                this.world.v_scene.remove(marker);
                this.m_targetMarkers.delete(tid);
            }
        }
    }

    _updateDetections(detections) {
        // the render farm is the camera's eye: viewer overlay markers
        // would sit on top of the truth entity in every frame
        if (this.m_renderMode === 'cameras') {
            for (const m of this.m_detectionMarkers) m.visible = false;
            return;
        }
        // one marker per reported detection position, pooled and
        // capped - newest at the tail
        while (this.m_detectionMarkers.length <
               Math.min(detections.length, DETECTION_MARKER_MAX)) {
            const m = new THREE.Mesh(
                new THREE.OctahedronGeometry(0.4),
                new THREE.MeshBasicMaterial({ color: 0x4dff9e }));
            this.world.v_scene.add(m);
            this.m_detectionMarkers.push(m);
        }
        const tail = detections.slice(-DETECTION_MARKER_MAX);
        for (let i = 0; i < this.m_detectionMarkers.length; ++i) {
            const m = this.m_detectionMarkers[i];
            const d = tail[i];
            if (!d || d.lat === undefined) {
                m.visible = false;
                continue;
            }
            const { x, z } = this.m_converter.fn_latLngToXZ(d.lat, d.lng);
            m.visible = true;
            m.position.set(x, (d.alt_m || 0) + 0.6, z);
        }
    }

    /* F2 map key - rebuilt on every open (js_view) so it lists only
       what this scenario actually shows: the entity classes and
       obstacle kinds in hello, clutter once a point has spawned, the
       overlay rows once a target or detection has landed. */
    fn_getMapKeyHtml() {
        const hex = (c) => '#' + c.toString(16).padStart(6, '0');
        const sw = (color, ring) =>
            `<span class="de-world-key-swatch${ring ? ' ring' : ''}" ` +
            `style="${ring ? 'border-color' : 'background'}:${color}"></span>`;
        const row = (icon, text) =>
            `<div class="de-world-key-row">${icon}<span>${text}</span></div>`;
        const hello = this.m_hello;
        const title = '<div class="de-world-key-title">map key - ' +
            `${(hello && hello.sim) || 'world'}</div>`;
        if (!hello) {
            return title + '<div class="de-world-key-empty">' +
                'waiting for world stream</div>';
        }
        const rows = [];
        if ((hello.units || []).length) {
            rows.push(row(sw('#8fc1ff'), 'live vehicle - mavlink feed'));
        }
        const clss = [...new Set(
            (hello.entities || []).map(e => e.cls || 'object'))];
        for (const cls of clss) {
            rows.push(row(sw(hex(CLS_COLORS[cls] ?? 0xccbbaa)),
                `${cls} - truth entity (white id label)`));
        }
        if (clss.length) {
            rows.push(row(
                sw(hex(STATE_RING_COLORS.unseen), 1) +
                sw(hex(STATE_RING_COLORS.seen), 1) +
                sw(hex(STATE_RING_COLORS.miss), 1) +
                sw(hex(STATE_RING_COLORS.occluded), 1),
                'state ring - unseen / seen / miss / occluded'));
            rows.push(row(sw('#ff4444', 1),
                'occluded entity - red outline shell'));
        }
        const kinds = new Set((hello.obstacles || []).map(o => o.kind));
        if (kinds.has('building')) {
            rows.push(row(sw('#6b655e'), 'building - opaque prism'));
        }
        if (kinds.has('canopy')) {
            rows.push(row(sw('rgba(46,107,46,0.6)'),
                'canopy - translucent crown band'));
            rows.push(row(sw('#3f5d33'), 'tree - trunk + crown'));
        }
        if (Object.keys(hello.areas || {}).length) {
            rows.push(row(sw('#34e0ff', 1), 'area - named polygon'));
        }
        if (this.m_clutterMeshes.size) {
            rows.push(row(sw('#888888'), 'clutter - seeded ground point'));
        }
        if (this.m_targetMarkers.size ||
                this.m_detectionMarkers.some(m => m.visible)) {
            rows.push('<div class="de-world-key-sec">overlay</div>');
            if (this.m_targetMarkers.size) {
                rows.push(row(sw('#ffe14d'),
                    'target pin + 5 m ring - cls:tid label'));
            }
            if (this.m_detectionMarkers.some(m => m.visible)) {
                rows.push(row(sw('#4dff9e'),
                    'detection - reported position'));
            }
        }
        return title + rows.join('');
    }

    // ----------------------------------------------------------- HUD

    _makeLabel(text, color) {
        const div = document.createElement('div');
        div.className = 'drone-sid-label';
        div.textContent = text;
        div.style.color = color || 'white';
        const label = new CSS2DObject(div);
        return label;
    }

    _buildHud() {
        const host = document.getElementById('mav3dmap') || document.body;
        const hud = document.createElement('div');
        hud.className = 'de-world-hud';
        hud.innerHTML =
            `<div class="de-world-hud-head">` +
            `<span class="de-world-hud-title">world</span>` +
            `<span class="de-world-hud-status" data-v="off">offline</span>` +
            `<span class="de-world-hud-clock">t 0.0</span></div>` +
            `<div class="de-world-hud-list"></div>`;
        host.appendChild(hud);
        this.m_hudEl = hud;
        this.m_hudStatus = hud.querySelector('.de-world-hud-status');
        this.m_hudClock = hud.querySelector('.de-world-hud-clock');
        this.m_hudList = hud.querySelector('.de-world-hud-list');
    }

    _hudAddEntity(id, cls) {
        if (this.m_hudRows.has(id)) return;
        const row = document.createElement('div');
        row.className = 'de-world-hud-row';
        row.innerHTML =
            `<span class="de-world-hud-dot"></span>` +
            `<span class="de-world-hud-id">${id}</span>` +
            `<span class="de-world-hud-cls">${cls || ''}</span>` +
            `<span class="de-world-hud-state">unseen</span>`;
        this.m_hudList.appendChild(row);
        this.m_hudRows.set(id, row);
    }

    _hudUpdateStatus() {
        if (!this.m_hudStatus) return;
        const on = this.m_connState;
        this.m_hudStatus.dataset.v = on ? 'on' : 'off';
        this.m_hudStatus.textContent = on
            ? (this.m_hello ? `stream ${this.m_hello.sim}` : 'connected')
            : 'offline';
    }

    _hudRefresh(tick) {
        if (this.m_hudClock && tick) {
            this.m_hudClock.textContent = `t ${(tick.t_s ?? 0).toFixed(1)}`;
        }
        const states = (this.m_overlay && this.m_overlay.states) || {};
        for (const [id, row] of this.m_hudRows) {
            const state = states[id] || 'unseen';
            const el = row.querySelector('.de-world-hud-state');
            el.textContent = state;
            row.dataset.state = state;
        }
    }
}

function _hash01(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; ++i) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return ((h >>> 0) % 10000) / 10000;
}

/* point-in-polygon on scene (x, z) coords - even-odd ray cast; poly is
   [{x: north, z: east}] as produced by the world converter */
function _pointInPolyXZ(px, pz, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i].x, zi = poly[i].z;
        const xj = poly[j].x, zj = poly[j].z;
        if (((zi > pz) !== (zj > pz)) &&
            (px < (xj - xi) * (pz - zi) / (zj - zi) + xi)) {
            inside = !inside;
        }
    }
    return inside;
}
