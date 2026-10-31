# AGENTS.md — Mavlink3DMap2

3D MAVLink map viewer: a Node.js backend bridges MAVLink UDP telemetry
into WebSocket streams; a web frontend renders vehicles/terrain with
Three.js (+ optional Mapbox). Used by `droneengage_studio` `render:`
modes (`./sim view`), found via `MAVLINK3DMAP_DIR`.

## Quickstart

    cd frontend && npm install && npm run dev      # vite dev server
    node backend/src/udp2websocket.js              # UDP -> ws bridge

## Index — `.agents/wiki/`

| File | What it covers |
|---|---|
| [`agents_overview.md`](.agents/wiki/agents_overview.md) | backend/frontend layout, run modes, viewer variants |

See `../AGENTS.md` for the workspace conventions.
