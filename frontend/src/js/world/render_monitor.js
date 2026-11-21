/* ********************************************************************************
 *  render_monitor.js - phone-rig monitor view (AN-0210)
 *
 *  ?world=ws://...&render=monitor&unit=<name|sysid> dedicates the whole
 *  page to ONE rig camera: the scene is rendered from the unit's live
 *  MAVLink pose through the world's lens and mount (same mount math as
 *  render_cameras.js) into a fixed-resolution canvas that the page
 *  letterboxes full screen. A phone parked in front of the monitor
 *  drives the real DroneEngage modules in a closed loop.
 *
 *  On the image itself, the phone sees:
 *    - the 16-cell frame_no strip on the bottom STRIP_ROWS rows (same
 *      in-band echo the v4l2 frames carry in 'cameras' mode),
 *    - four green corner brackets marking the image corners,
 *    - a one-line status strip (unit, frame, fps) top-left.
 *  Key 'C' swaps the feed for a checkerboard page (10 x 7 squares,
 *  9 x 6 inner corners - the de_precland CALIBRATE board) so the rig
 *  camera is calibrated through the same monitor it watches after.
 ********************************************************************************** */

import * as THREE from 'three';
import {
    mountThreeMatrix, expectedHfovDeg, STRIP_CELLS, STRIP_ROWS,
} from './frame_meta.js';

// checkerboard for de_precland CALIBRATE - same count as
// droneengage_precision_landing tools/gen_test_images chessboard_9x6.png
const CHECKER_COLS = 10;                // squares across
const CHECKER_ROWS = 7;                 // squares down (9x6 inner corners)
const CORNER_ARM_FRAC = 0.10;           // bracket arm / short image edge
const CORNER_WIDTH_PX = 5;

function getQueryParam(name) {
    try {
        const params = new URLSearchParams(window.location.search || '');
        const v = params.get(name);
        return v ? String(v).trim() : null;
    } catch (_) { }
    return null;
}

export class RenderMonitor {
    constructor(worldInstance, worldScene, streamClient) {
        this.world = worldInstance;
        this.scene = worldScene;
        this.client = streamClient;
        this.m_unitParam = getQueryParam('unit');
        this.m_fpsParam = getQueryParam('fps');
        this.m_rig = null;
        this.m_vehicle = null;
        this.m_frameNo = 0;
        this.m_lastRenderAt = 0;
        this.m_minFrameMs = 0;
        this.m_fpsWinStart = 0;
        this.m_fpsWinCount = 0;
        this.m_fps = 0;
        this.m_overlay = null;          // root fixed div
        this.m_canvas = null;           // feed canvas (spec resolution)
        this.m_ctx = null;
        this.m_board = null;            // checkerboard canvas
        this.m_boardOn = false;
        this.m_keyHandler = null;
    }

    fn_start(hello) {
        const camUnits = (hello.units || []).filter(u => u.camera);
        let spec = null;
        if (this.m_unitParam) {
            spec = camUnits.find(u =>
                u.name === this.m_unitParam ||
                String(u.sysid) === this.m_unitParam);
            if (!spec) {
                console.warn(`[monitor] no camera unit ` +
                    `'${this.m_unitParam}' in hello ` +
                    `(have: ${camUnits.map(u => u.name).join(',')})`);
            }
        }
        if (!spec) spec = camUnits[0];
        if (!spec) {
            console.warn('[monitor] hello carries no camera units');
            return;
        }
        this.m_rig = this._makeRig(spec);
        const fps = Number(this.m_fpsParam) || spec.camera.fps || 30;
        this.m_minFrameMs = Math.max(1, Math.round(1000 / fps));
        this._buildOverlay();
        console.log(`[monitor] unit '${spec.name}' ${this.m_rig.w}x` +
            `${this.m_rig.h} @${fps}fps (key C: checkerboard)`);
    }

    /* Same rig math as RenderCameras._makeRig: PerspectiveCamera on the
       camera spec plus the CV->three mount rotation. */
    _makeRig(spec) {
        const cam = spec.camera;
        const w = cam.img_w || 640, h = cam.img_h || 480;
        const three = new THREE.PerspectiveCamera(cam.vfov_deg, w / h,
                                                  0.1, 5000);
        const hfov = expectedHfovDeg(cam.vfov_deg, w, h);
        if (cam.hfov_deg && Math.abs(hfov - cam.hfov_deg) > 0.5)
            console.warn(`[monitor] ${spec.name}: hfov ${cam.hfov_deg} ` +
                `vs vfov+aspect ${hfov.toFixed(2)} (>0.5 deg)`);
        const m = mountThreeMatrix({
            roll_deg: cam.mount_roll_deg || 0,
            pitch_deg: cam.mount_pitch_deg,
            yaw_deg: cam.mount_yaw_deg || 0 });
        three.quaternion.setFromRotationMatrix(
            new THREE.Matrix4().set(
                m[0], m[1], m[2], 0, m[3], m[4], m[5], 0,
                m[6], m[7], m[8], 0, 0, 0, 0, 1));
        return { name: spec.name, sysid: spec.sysid, cam_spec: cam,
                 threeCam: three, mountQuat: three.quaternion.clone(),
                 w, h };
    }

    /* fixed full-screen layer: feed canvas (spec resolution, letterboxed
       by CSS object-fit) + a hidden checkerboard page on top. */
    _buildOverlay() {
        const rig = this.m_rig;
        const root = document.createElement('div');
        root.className = 'de-monitor';
        root.style.cssText =
            'position:fixed;inset:0;background:#000;z-index:9000;';
        const feed = document.createElement('canvas');
        feed.width = rig.w;
        feed.height = rig.h;
        feed.style.cssText =
            'position:absolute;inset:0;width:100%;height:100%;' +
            'object-fit:contain;background:#000;outline:none;';
        root.appendChild(feed);

        const board = document.createElement('canvas');
        // !important: styles.css has a global `canvas{display:block !important}`
        board.style.cssText =
            'position:absolute;inset:0;width:100%;height:100%;' +
            'display:none !important;background:#fff;outline:none;';
        root.appendChild(board);
        document.body.appendChild(root);

        this.m_overlay = root;
        this.m_canvas = feed;
        this.m_ctx = feed.getContext('2d');
        this.m_board = board;

        this.m_keyHandler = (ev) => {
            if (ev.code === 'KeyC' && !ev.ctrlKey && !ev.altKey &&
                    !ev.metaKey) {
                this.m_boardOn = !this.m_boardOn;
                if (this.m_boardOn) this._drawBoard();
                board.style.setProperty('display',
                    this.m_boardOn ? 'block' : 'none', 'important');
                ev.preventDefault();
            }
        };
        document.addEventListener('keydown', this.m_keyHandler, true);
    }

    /* Per-rAF hook (scene driver runs it before the views render so our
       drawImage still finds our own frame in the shared backbuffer). */
    fn_onFrame() {
        const rig = this.m_rig;
        const renderer = this.world.renderer;
        if (!rig || !renderer || this.m_boardOn) return;
        const now = performance.now();
        if (now - this.m_lastRenderAt < this.m_minFrameMs) return;

        if (!this.m_vehicle) {
            const v = this.world.v_drone && this.world.v_drone[rig.sysid];
            if (v && v.fn_getMesh()) this.m_vehicle = v;
        }
        if (!this.m_vehicle) return;
        const mesh = this.m_vehicle.fn_getMesh();

        // camera world transform = mesh pose * mount (three-space)
        mesh.updateMatrixWorld(true);
        rig.threeCam.quaternion.copy(mesh.quaternion)
            .multiply(rig.mountQuat);
        rig.threeCam.position.copy(mesh.position);
        rig.threeCam.updateMatrixWorld(true);

        // render into a spec-sized region of the shared backbuffer
        const rbw = renderer.domElement.width;
        const rbh = renderer.domElement.height;
        const w = Math.min(rig.w, rbw), h = Math.min(rig.h, rbh);
        const poseTms = Date.now();
        renderer.setViewport(0, 0, w, h);
        renderer.setScissor(0, 0, w, h);
        renderer.setScissorTest(true);
        renderer.render(this.world.v_scene, rig.threeCam);
        renderer.setScissorTest(false);

        // copy the rendered region into the spec canvas, then the
        // in-image furniture: strip, corner brackets, status line
        const ctx = this.m_ctx;
        ctx.drawImage(renderer.domElement, 0, rbh - h, w, h,
                      0, 0, rig.w, rig.h);
        this._drawStripCells(ctx, rig.w, rig.h);
        this._drawCorners(ctx, rig.w, rig.h);
        this._drawStatus(ctx);
        this.m_lastRenderAt = now;
        this.m_frameNo++;

        this.m_fpsWinCount++;
        if (now - this.m_fpsWinStart >= 2000) {
            this.m_fps = this.m_fpsWinCount * 1000 /
                (now - this.m_fpsWinStart || 1);
            this.m_fpsWinStart = now;
            this.m_fpsWinCount = 0;
            console.log(`[monitor] ${rig.name} ${this.m_fps.toFixed(1)}fps ` +
                `frame_no=${this.m_frameNo}`);
        }

        this.client.fn_sendEvent({
            src: 'monitor', kind: 'frame_meta',
            unit: rig.name, frame_no: this.m_frameNo,
            t_unix_ms: poseTms, render_t_ms: Date.now() });
    }

    /* strip echo: same 16-cell layout drawStrip writes into sink JPEGs -
       cell i = bit i of frame_no (LSB first), bottom STRIP_ROWS rows. */
    _drawStripCells(ctx, w, h) {
        const cellW = Math.floor(w / STRIP_CELLS);
        const y0 = h - STRIP_ROWS;
        for (let i = 0; i < STRIP_CELLS; ++i) {
            const on = (this.m_frameNo >>> i) & 1;
            ctx.fillStyle = on ? '#ffffff' : '#000000';
            ctx.fillRect(i * cellW, y0,
                         Math.min(cellW, w - i * cellW), STRIP_ROWS);
        }
    }

    _drawCorners(ctx, w, h) {
        const arm = Math.round(Math.min(w, h) * CORNER_ARM_FRAC);
        const t = CORNER_WIDTH_PX;
        ctx.fillStyle = '#33ff66';
        // L brackets at the four image corners
        ctx.fillRect(0, 0, arm, t); ctx.fillRect(0, 0, t, arm);
        ctx.fillRect(w - arm, 0, arm, t); ctx.fillRect(w - t, 0, t, arm);
        ctx.fillRect(0, h - t, arm, t); ctx.fillRect(0, h - arm, t, arm);
        ctx.fillRect(w - arm, h - t, arm, t);
        ctx.fillRect(w - t, h - arm, t, arm);
    }

    _drawStatus(ctx) {
        ctx.font = '12px monospace';
        ctx.fillStyle = '#33ff66';
        ctx.fillText(
            `${this.m_rig.name}  frame ${this.m_frameNo}  ` +
            `${this.m_fps.toFixed(0)}fps`, 8, 16);
    }

    /* 10x7 squares (9x6 inner corners) on white, centred with a quiet
       border - measured on screen for --square-size-m. */
    _drawBoard() {
        const board = this.m_board;
        board.width = board.clientWidth || window.innerWidth;
        board.height = board.clientHeight || window.innerHeight;
        const ctx = board.getContext('2d');
        const sq = Math.floor(Math.min(board.width / CHECKER_COLS,
                                       board.height / CHECKER_ROWS));
        const ox = Math.floor((board.width - CHECKER_COLS * sq) / 2);
        const oy = Math.floor((board.height - CHECKER_ROWS * sq) / 2);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, board.width, board.height);
        ctx.fillStyle = '#000000';
        for (let r = 0; r < CHECKER_ROWS; ++r)
            for (let c = 0; c < CHECKER_COLS; ++c)
                if ((r + c) % 2 === 0)
                    ctx.fillRect(ox + c * sq, oy + r * sq, sq, sq);
        ctx.fillStyle = '#000000';
        ctx.font = '16px monospace';
        ctx.fillText(
            `${CHECKER_COLS}x${CHECKER_ROWS} squares ` +
            `(${CHECKER_COLS - 1}x${CHECKER_ROWS - 1} inner corners) ` +
            `- key C back to feed`, 20, board.height - 20);
    }

    fn_stop() {
        if (this.m_keyHandler)
            document.removeEventListener('keydown', this.m_keyHandler, true);
        if (this.m_overlay) this.m_overlay.remove();
    }
}
