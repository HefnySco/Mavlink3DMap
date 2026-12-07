/* ********************************************************************************
*   M A V L I N K 3 D - M A P        JAVASCRIPT  LIB
*   
*   Author: Mohammad S. Hefny
*
*   Date:   26 OCT 2020
*
*********************************************************************************** */
import * as THREE from 'three';
import { CameraController } from './js_camera.js';
import Vehicle from './js_vehicle.js';
import { getMetersPerDegreeLng, metersPerDegreeLat } from './js_globals.js';
import { EVENTS as js_event } from './js_eventList.js'
import { js_eventEmitter } from './js_eventEmitter.js';
import { CSS2DObject} from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { getQuadType } from './js_storage.js';
import { js_andruavRigs } from './js_andruavRigs.js';

const FRAME_TYPE_PLUS = 0;
const FRAME_TYPE_PLANE = 1;
const FRAME_TYPE_X = 2;
const FRAME_TYPE_CUSTOM = 998;
const FRAME_TYPE_UNKNOWN = 999;


class c_ArduVehicles extends Vehicle {


    constructor(p_name) {
        super(p_name);

        this.sid = 0;

        const v = new URLSearchParams(window.location.search);
        this.m_vtol = (v.get("vtol") != null);
        this.mGpsLocation = {
            lat: 0.0,
            lng: 0.0,
            alt: 0.0
        };

        this.m_homeLat = 0;
        this.m_homeLng = 0;
        this.m_homeAlt = 0;

        this.m_zero_set = false;
        // false until the first valid GLOBAL_POSITION_INT (non 0,0 fix); the
        // mesh stays hidden and the status overlay shows a waiting pill.
        this.m_hasPose = false;
        this.world = null;  // Reference to C_World
    }

    /**
     * Configure this drone's ball thrower. Options: { offset:{x,y,z}, velocity:{x,y,z}, radius, color }
     */
    fn_setBallThrower(options) {
        if (this.m_trigger && this.m_trigger.setThrower) {
            this.m_trigger.setThrower(options || {});
        }
    }


    /**
     *  must be called after mesh is created.
     * @returns 
     */
    fn_addLabel(p_label_text)
    {
        if (!this.m_Mesh) {
            console.warn('Cannot add SID label: Mesh not initialized');
            return;
        }

        // Create HTML element for the label
        const labelDiv = document.createElement('div');
        labelDiv.className = 'drone-sid-label';
        labelDiv.textContent = p_label_text;
        labelDiv.style.background = 'rgba(0, 0, 0, 0.59)';
        labelDiv.style.color = 'white';
        labelDiv.style.padding = '2px 5px';
        labelDiv.style.borderRadius = '3px';
        labelDiv.style.fontSize = '10px';
        labelDiv.style.pointerEvents = 'none'; // Prevent mouse interaction

        // Create CSS2DObject and attach to mesh
        this.m_label_object = new CSS2DObject(labelDiv);
        this.m_label_object.position.set(0.0, 0.5, 0.0); // Position above drone; adjust as needed
        this.m_Mesh.add(this.m_label_object);
    }

    fn_updateLabel(p_label_text) {
        if (this.m_label_object) {
            this.m_label_object.element.textContent = p_label_text;
        }
    }

    

    fn_setLatLngAlt(lat, lng, alt_abs, alt_res) {

        if (this.m_homeLat === 0.0 && this.m_homeLng === 0.0) {
            this.fn_setHomeLatLngAlt(lat, lng, alt_abs - alt_res); // create an initial home locaion.
        }
        if (lat !== 0 || lng !== 0) this.m_hasPose = true;
        this.mGpsLocation.lat = lat / 1e7; // Convert from 1e7 degrees to degrees
        this.mGpsLocation.lng = lng / 1e7;
        this.mGpsLocation.alt = alt_res / 1000; // Convert from mm to meters
        this.mGpsLocation.alt_abs = alt_abs / 1000; // Convert from mm to meters
    }


    fn_setHomeLatLngAlt(lat, lng, alt) {
        this.m_homeLat = lat / 1e7;
        this.m_homeLng = lng / 1e7;
        this.m_homeAlt = alt / 1000;


        js_eventEmitter.fn_dispatch(js_event.EVT_VEHICLE_HOME_CHANGED,
            {
                lat: lat,
                lng: lng,
                alt: alt,
                vehicle: this
            });
    }


    fn_getLocalPositionFromLatLng() {
        // world-stream world scene (?world=): the scene owns the shared
        // reference frame (hello.origin + harness flat-earth formula).
        // null = frame not ready yet (no hello) - fall through to the
        // home-relative path so the drone still tracks its GPS.
        const sceneEnv = this.world && this.world.m_scene_env;
        if (sceneEnv && typeof sceneEnv.fn_vehicleLocalXYZ === 'function') {
            const pos = sceneEnv.fn_vehicleLocalXYZ(
                this.mGpsLocation.lat, this.mGpsLocation.lng,
                this.mGpsLocation.alt_abs, this.m_homeAlt);
            if (pos) return pos;
        }

        if (this.m_homeLat === 0.0 && this.m_homeLng === 0.0) {
            return { x: 0, y: 0, z: 0 }; // Home not set yet
        }

        let refLat = this.m_homeLat;
        let refLng = this.m_homeLng;
        let refAlt = this.m_homeAlt;

        // Use global ref if available (for multi-vehicle consistency)
        if (this.world && this.world.m_scene_env.refLat !== null) {
            refLat = this.world.m_scene_env.refLat;
            refLng = this.world.m_scene_env.refLng;
            refAlt = this.world.m_scene_env.refAlt;
        }

        const deltaLat = this.mGpsLocation.lat - refLat;
        const deltaLng = this.mGpsLocation.lng - refLng;
        const avgLat = (this.mGpsLocation.lat + refLat) / 2;

        const x = deltaLat * metersPerDegreeLat; // North (x)
        const z = deltaLng * getMetersPerDegreeLng(avgLat); // East (z)
        const y = this.mGpsLocation.alt_abs - refAlt / 1000.0; 

        return { x, y, z };
    }

    fn_createVehicle(p_classType, p_attachCamera, p_customObject, p_callbackfunc, p_addtoscene) {

        this.m_label_text = 'droneX';
        switch (p_classType) {
            case FRAME_TYPE_X: this.m_type = FRAME_TYPE_X;
                this.#fn_createDroneX(p_attachCamera, p_callbackfunc, p_addtoscene);
                break;

            case FRAME_TYPE_PLUS: this.m_type = FRAME_TYPE_PLUS;
                this.#fn_createDronePlus(p_attachCamera, p_callbackfunc, p_addtoscene);
                break;

            case FRAME_TYPE_PLANE: this.m_type = FRAME_TYPE_PLANE;
                if (this.m_vtol !== true) {
                    this.#fn_createDronePlane(p_attachCamera, p_callbackfunc, p_addtoscene);
                }
                else {
                    this.#fn_createDroneVTOLPlane(p_attachCamera, p_callbackfunc, p_addtoscene);
                }
                break;

            case FRAME_TYPE_PLANE:
                {
                    this.m_type = FRAME_TYPE_CUSTOM;
                    this.fn_createCustom(p_customObject, p_callbackfunc);
                }
                break;

            default: this.m_type = FRAME_TYPE_UNKNOWN;
                this.#fn_createUnknown(p_attachCamera, p_callbackfunc);
                break;
        }
    }

    /**
     * Andruav reference rig (RR-Q1 / RR-R1 / RR-B1, see js_andruavRigs.js):
     * the Units model + the phone camera fixed to the frame (no
     * stabilizer - a phone mount is rigid) + a follow-me camera sized
     * to the model.
     */
    fn_createAndruavRig(p_rig, p_attachCamera, p_callbackfunc) {
        this.m_type = FRAME_TYPE_CUSTOM;
        this.m_andruavRig = p_rig;
        const Me = this;
        js_andruavRigs.fn_buildModel(p_rig).then(({ object, length_m, height_m }) => {
            Me.m_andruavHeight = height_m;
            if (p_attachCamera === true) {
                for (const cam of p_rig.cameras || []) {
                    const pose = js_andruavRigs.fn_cameraPose(p_rig, cam);
                    const v_cam = new CameraController(Me, true, pose.vfov_deg, 'andruav_' + cam.name);
                    v_cam.fn_setRotationIndependence(false, false, false);
                    v_cam.fn_setCameraRelativePosition(pose.fwd, pose.left, pose.up,
                        pose.roll, pose.pitch, pose.yaw);
                    v_cam.m_cameraThree.aspect = pose.aspect;
                    v_cam.m_cameraThree.far = 5000;     // the island is ~1.5 km from the anchor
                    v_cam.m_cameraThree.updateProjectionMatrix();
                    Me.m_cameras.push(v_cam);
                }
                const back = Math.max(1.5, 1.5 * length_m);
                const v_cam_follow_me = new CameraController(Me, false, 45, 'followme');
                v_cam_follow_me.fn_setRotationIndependence(true);
                v_cam_follow_me.fn_setOrbitMode(true);
                v_cam_follow_me.fn_setCameraRelativePosition(-back, 0.0, Math.max(1.5, back * 0.7),
                    0.0, -0.5, 0.0);
                Me.m_cameras.push(v_cam_follow_me);
            }
            if (p_rig.kind === 'copter') {
                // the kit drop (gripper) uses the same thrower as the default quad
                Me.fn_setBallThrower({
                    offset: { x: 0, y: 0.0, z: 0 },
                    velocity: { x: 0, y: 0, z: 0 },
                    radius: 0.2,
                    color: 0xff5533
                });
            }
            Me.fn_createCustom(object, p_callbackfunc);
        }).catch((e) => {
            console.warn(`[andruav] ${p_rig.id}: model ${p_rig.model} failed (${e && e.message}) - default model`);
            Me.m_andruavRig = null;
            Me.fn_createVehicle(p_rig.kind === 'copter' ? FRAME_TYPE_X : FRAME_TYPE_UNKNOWN,
                p_attachCamera, null, p_callbackfunc);
        });
    }

    #fn_createDroneX(p_attachCamera, p_callbackfunc) {

        const quad_type = getQuadType();
        switch(quad_type)
        {
            case 'normal':
                this.#fn_createDroneXDefault(p_attachCamera, p_callbackfunc);
                break;
            case 'tailsitter':
                this.#fn_createDroneTailSitter(p_attachCamera, p_callbackfunc);
                break;
            default:
                this.#fn_createDroneXDefault(p_attachCamera, p_callbackfunc);
                break;
        }
        
        
    }

    #fn_createDronePlus(p_attachCamera, p_callbackfunc) {
        const c_loader = new THREE.ObjectLoader();
        let Me = this;
        c_loader.load('./models/vehicles/quadplus.json', (p_obj) =>  {
            /*
            Adjust relative object position & orientation here if needed.
            */

            // extract object from Group

            if (p_attachCamera === true) {
                //this.fn_attachedCamera(false,false,false);
                let v_cam_down = new CameraController(Me, true);
                v_cam_down.fn_setRotationIndependence(true, true);
                // facing down with stabilizer
                v_cam_down.fn_setCameraRelativePosition(0.0, 0.0, 0.0,
                    1.57, -1.57, -1.57);
                
                let v_cam_follow_me = new CameraController(Me, false, 45, 'followme');
                v_cam_follow_me.fn_setRotationIndependence(true);
                v_cam_follow_me.fn_setOrbitMode(true);
                v_cam_follow_me.fn_setCameraRelativePosition(-1.5, 0.0, 1.5
                    , 0.0, -0.5, 0.0);

                
                Me.m_cameras.push(v_cam_down);
                Me.m_cameras.push(v_cam_follow_me);
            }

            Me.fn_createCustom(p_obj, p_callbackfunc);
        });
    }


    #fn_createDrone4(p_attachCamera, p_callbackfunc) {
        const c_loader = new THREE.ObjectLoader();
        let Me = this;
        c_loader.load('./models/vehicles/drone4/drone-4.json', (p_obj) =>  {
            /*
            Adjust relative object position & orientation here if needed.
            */

            // extract object from Group

            if (p_attachCamera === true) {
                //this.fn_attachedCamera(false,false,false);
                let v_cam_down = new CameraController(Me, true, 90);
                v_cam_down.fn_setRotationIndependence(true, true);
                // facing down with stabilizer
                v_cam_down.fn_setCameraRelativePosition(-0.1, -0.3, 0.8,
                    1.57, -1.57, -1.57);
                
                
                let v_cam_follow_me = new CameraController(Me, false, 45, 'followme');
                v_cam_follow_me.fn_setRotationIndependence(true);
                v_cam_follow_me.fn_setOrbitMode(true);
                v_cam_follow_me.fn_setCameraRelativePosition(-1.5, 0.0, 1.5
                    , 0.0, -0.5, 0.0);

                
                // var v_cam3 = new CameraController(Me, true);
                // v_cam3.fn_setCameraRelativePosition(1.0, 0.0, 0.0,
                //     0.0, 0.0, 0.0);

                Me.m_cameras.push(v_cam_down);  // drone cam
                Me.m_cameras.push(v_cam_follow_me);  // follow-me
            }

            Me.fn_createCustom(p_obj, function (p_mesh) {
                p_callbackfunc(p_mesh);
            });
        });
    }

    // Override
    fn_translateXYZ() {
        // No valid pose yet: do not report a drone parked at the origin.
        if (!this.m_hasPose) return { x: 0, y: 0, z: 0 };
        return this.fn_getLocalPositionFromLatLng();
    }

    #fn_createDronePlane(p_attachCamera, p_callbackfunc) {
        const c_loader = new THREE.ObjectLoader();
        let Me = this;
        c_loader.load('./models/vehicles/plane_model1.json',  (p_obj) => {
            /*
            Adjust relative object position & orientation here if needed.
            */

            if (p_attachCamera === true) {
                //this.fn_attachedCamera(false,false,false);
                let v_cam_front = new CameraController(Me, true);
                // 6 & 7 are servo channels that is used by gimbal... you can use them to get real feedback
                //v_cam1.fn_setRotationIndependence (false, false, false, 6, 7);
                v_cam_front.fn_setRotationIndependence(false, true, false, null,null);
                // facing down with stabilizer
                v_cam_front.fn_setCameraRelativePosition(0.4, 0.0, 0.0,
                    0.0, 0.0, 0.0);
                
                let v_cam_follow_me = new CameraController(Me, false, 45, 'followme');
                v_cam_follow_me.fn_setRotationIndependence(true);
                v_cam_follow_me.fn_setOrbitMode(true);
                v_cam_follow_me.fn_setCameraRelativePosition(-1.5, 0.0, 1.5
                    , 0.0, -0.5, 0.0);

                
                Me.m_cameras.push(v_cam_front);
                Me.m_cameras.push(v_cam_follow_me);  // follow-me
            }

            Me.fn_setBallThrower({
                //offset: { x: 0, y: -0.1, z: 0 },
                offset: { x: 0, y: 0.0, z: 0 },
                velocity: { x: 0, y: 0, z: 0 },
                radius: 0.2,
                color: 0x5533ff
            });
              
            Me.fn_createCustom(p_obj, p_callbackfunc);
        });
    }


    #fn_createDroneVTOLPlane(p_attachCamera, p_callbackfunc, p_addtoscene) {
        const c_loader = new THREE.ObjectLoader();
        let Me = this;
        c_loader.load('./models/vehicles/vtol3Motor/model.json', (p_obj) =>  {

            /*
            Adjust relative object position & orientation here if needed.
            */

            const c_ServoChannels = [10, 11, 12];
            const c_MotorNumber = [1, 2, 3];
            //const c_MotorOffset = [[-40,-45,0], [40,-45,0], [0,100,0]];
            for (let x = 0; x < c_MotorNumber.length; ++x) {
                let label = "M" + (x + 1).toString();
                let M = p_obj.getObjectByName(label);
                if (M != null) {
                    let pivot = new THREE.Group();
                    pivot.add(M);
                    p_addtoscene(pivot);
                    p_obj.add(pivot);

                    let _offset = new THREE.Vector3();
                    M.geometry.computeBoundingBox();
                    let center_motor = M.geometry.boundingBox.getCenter(_offset).clone();
                    // //.geometry.center()
                    M.geometry.center();
                    M.parent.translateX(center_motor.x * M.scale.x);
                    M.parent.translateY(center_motor.y * M.scale.y);
                    M.parent.translateZ(center_motor.z * M.scale.z);

                    M.angle_old = 0;
                    Me.m_children.push(
                        {
                            "index": x,
                            "motor": M,
                            "channel": c_ServoChannels[x] - 9,  // servos are from number 9
                            "offset": M.geometry.boundingSphere.center.clone(),

                        });
                }
            }

            if (p_attachCamera === true) {
                //this.fn_attachedCamera(false,false,false);
                let v_cam1 = new CameraController(Me, true);
                // channel 6 Servo
                //v_cam1.fn_setRotationIndependence (false, false, false, null, null);
                //v_cam1.m_cameraThree.setRotationFromQuaternion(p_obj.quaternion);
                //v_cam1.fn_setRotationIndependence (true);
                // facing down with stabilizer
                v_cam1.fn_setCameraRelativePosition(1.0, 0.0, 0.0,
                    0.0, 0.0, 0.0);
                
                let v_cam_follow_me = new CameraController(Me, false, 45, 'followme');
                v_cam_follow_me.fn_setRotationIndependence(true);
                v_cam_follow_me.fn_setOrbitMode(true);
                v_cam_follow_me.fn_setCameraRelativePosition(-1.5, 0.0, 1.5
                    , 0.0, -0.5, 0.0);

                
                Me.m_cameras.push(v_cam1);
                Me.m_cameras.push(v_cam_follow_me);  // follow-me
            }

            Me.fn_createCustom(p_obj, function (p_mesh) {
                p_callbackfunc(p_obj);
            });
        });
    }


    #fn_createUnknown(p_attachCamera, p_callbackfunc) {
        this.m_Mesh = new THREE.Group();

        const geometry = new THREE.SphereGeometry(0.5, 16, 16);
        const material = new THREE.MeshBasicMaterial({ color: 0xf80008 });
        const sphere = new THREE.Mesh(geometry, material);
        sphere.m_tag = this.m_Mesh;
        this.m_Mesh.add(sphere);

        if (p_callbackfunc != null) p_callbackfunc(this.m_Mesh);
    }


    #fn_createDroneXDefault(p_attachCamera, p_callbackfunc) {
        const c_loader = new THREE.ObjectLoader();
        let Me = this;
        c_loader.load('/models/vehicles/quadX.json', (p_obj) =>  {
            /*
            Adjust relative object position & orientation here if needed.
            */

            // extract object from Group

            if (p_attachCamera === true) {
                let v_cam_down = new CameraController(Me, true, 90);
                v_cam_down.fn_setRotationIndependence(false, true,true);
                // facing down with stabilizer
                v_cam_down.fn_setCameraRelativePosition(0.0, 0.0, 0.0,
                    -1.5708, -1.5708, 0);

                let v_cam_front = new CameraController(Me, true, 90);
                v_cam_front.fn_setRotationIndependence(false, true, true);
                v_cam_front.fn_setCameraRelativePosition(0.3, 0.0, 0.0,
                    0.0, 0.0, -1.5708);

                let v_cam_follow_me = new CameraController(Me, false, 45, 'followme');
                v_cam_follow_me.fn_setRotationIndependence(true);
                v_cam_follow_me.fn_setOrbitMode(true);
                v_cam_follow_me.fn_setCameraRelativePosition(-1.5, 0.0, 1.5
                    , 0.0, -0.5, 0.0);

                
                Me.m_cameras.push(v_cam_down);  // drone cam
                Me.m_cameras.push(v_cam_front);  // drone cam front
                Me.m_cameras.push(v_cam_follow_me);  // follow-me
                
            }

            // Set a default thrower: free fall from slight below center; velocity can be customized later via fn_setBallThrower
            Me.fn_setBallThrower({
                //offset: { x: 0, y: -0.1, z: 0 },
                offset: { x: 0, y: 0.0, z: 0 },
                velocity: { x: 0, y: 0, z: 0 },
                radius: 0.2,
                color: 0xff5533
            });

            Me.fn_createCustom(p_obj, function (p_mesh) {
                p_callbackfunc(p_mesh);
            });
        });
    }

    #fn_createDroneTailSitter(p_attachCamera, p_callbackfunc) {
        const c_loader = new THREE.ObjectLoader();
        let Me = this;
        c_loader.load('/models/vehicles/tailsitter/tailsitter.json', (p_obj) =>  {
            /*
            Adjust relative object position & orientation here if needed.
            */

            // extract object from Group

            if (p_attachCamera === true) {
                let v_cam_down = new CameraController(Me, true, 90);
                //v_cam_down.fn_setRotationIndependence(false, true,true);
                v_cam_down.fn_setRotationIndependence(false, false,false);
                // facing down with stabilizer
                v_cam_down.fn_setCameraRelativePosition(0.0, 0.0, 0.5,
                    1.5708, 1.5708, 0);

                let v_cam_follow_me = new CameraController(Me, false, 45, 'followme');
                v_cam_follow_me.fn_setRotationIndependence(true);
                v_cam_follow_me.fn_setOrbitMode(true);
                v_cam_follow_me.fn_setCameraRelativePosition(-1.5, 0.0, 1.5
                    , 0.0, -0.5, 0.0);

                
                Me.m_cameras.push(v_cam_down);  // drone cam
                //Me.m_cameras.push(v_cam_front);  // drone cam front
                Me.m_cameras.push(v_cam_follow_me);  // follow-me
                
            }

            // Set a default thrower: free fall from slight below center; velocity can be customized later via fn_setBallThrower
            Me.fn_setBallThrower({
                //offset: { x: 0, y: -0.1, z: 0 },
                offset: { x: 0, y: 0, z: 0 },
                velocity: { x: 0, y: 25.00, z: 0 },
                radius: 0.1,
                color: 0xff1111,
            });

            Me.fn_createCustom(p_obj, function (p_mesh) {
                p_callbackfunc(p_mesh);
            });
        });
    }

    /**
     * Apply actions depends on RCChannels
     */
    fn_applyRCChannels() {

    }


    /**
     * Apply actions depends on Servo Status
     */
    fn_applyServos() {
        const rig = this.world && this.world.m_scene_env && this.world.m_scene_env.m_physicsRig;
        if (rig) rig.fn_onServo(this, this.m_servoValues);
    }



    fn_updateSimulationStep() {
        this.fn_applyRCChannels();
        this.fn_applyServos();
        super.fn_updateSimulationStep();
    }

}


export { c_ArduVehicles };