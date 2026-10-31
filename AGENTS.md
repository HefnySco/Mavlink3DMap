# AGENTS.md — Mavlink3DMap2

3D MAVLink map viewer: a Node.js backend bridges MAVLink UDP telemetry
(from SITL, a real `de_mavlink` unit, or the webclient_connector MAVLink
hub) into WebSocket streams, and a web frontend renders vehicles,
camera views and terrain with Three.js (+ optional Mapbox real-world
terrain). Used by `droneengage_studio` `render:` modes (`./sim view`),
which finds it via `MAVLINK3DMAP_DIR` (default `$DE_CODE/Mavlink3DMap2`).
See `../AGENTS.md` for the workspace conventions.

## Layout / run

- `backend/` — `src/udp2websocket.js` (UDP→ws bridge), `server.js`,
  `websocket*.js`, `render_sink.js`, `mavlink.js`,
  `create_virtual_video_linux.sh` (virtual video feed helper).
- `frontend/` — vite + Three.js app: `npm install && npm run dev`
  (`npm run build` → `dist/`; `test/`). `index_4w*.html` variants —
  4-way split / map views.
- `docs/`, `wiki/` — design and user docs; `README.md` — overview.
