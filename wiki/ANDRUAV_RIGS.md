# Andruav reference rigs

The viewer can draw the Andruav reference units from the Units repo
instead of the normal models:

| Rig | Vehicle | Model | Phone camera |
|---|---|---|---|
| RR-Q1 | Quad X, 650 mm | `rr_q1.glb` | Flat under the front, straight down (precision landing) |
| RR-R1 | 1/8 RC 4WD truck | `rr_r1.glb` | Mast, forward, 15° down |
| RR-B1 | 3.4 m uncrewed catamaran | `rr_b1_vessel.glb` | Mast 1.25 m above the deck, forward, 10° down |

These are virtual references, not products. The Andruav phone is the
only board and camera. A serious build uses DE cameras.

![RR-B1 with RR-Q1 on the tag-board pad and RR-R1 ashore](images/andruav_rigs_world.jpg)

![RR-Q1 phone camera over the RR-B1 tag board](images/andruav_rr_q1_phone.jpg)

## Turn it on

A vehicle gets a rig when one of these is true. The first one wins.

1. URL `?rig=<sysid>:<RIG>[,<sysid>:<RIG>...]`, for example
   `?rig=1:RR-Q1,2:RR-R1,3:RR-B1`. A bare `?rig=RR-Q1` applies to all
   vehicles. The rig id is converted to upper case.
2. World stream (`?world=`): the `hello.units` row of that sysid has
   `rig` (the studio unit key `rig:`).
3. World stream: that row has `andruav: true` (a studio unit with
   `android:`). The rig comes from the vehicle kind: copter → RR-Q1,
   rover → RR-R1, boat frame (`motorboat`) → RR-B1.
4. URL `?andruav=1`: the rig comes from the HEARTBEAT `MAV_TYPE`:
   quadrotor (2) → RR-Q1, ground rover (10) → RR-R1, surface boat
   (11) → RR-B1.

If none is true, nothing changes. The vehicle gets the normal model.

A new sysid waits a short time for the facts that pick its rig: the
catalog (5 s), the world `hello` (3 s) and, for `?andruav=1`, a
HEARTBEAT (3 s). After that it falls back to the normal model.
This wait occurs only when the URL or a world stream can ask for a rig.

### Studio

Mark a SITL unit as an Andruav rig with `rig:` in the sim or the
scenario fleet. The key is render-only; it has no effect on the run.

```yaml
units:
  - {block: copter, name: q1, rig: RR-Q1}
  - {block: rover,  name: r1, rig: RR-R1}
  - {block: boat,   name: b1, rig: RR-B1}
```

A unit with `android:` (a real Andruav phone) gets its rig from its
vehicle kind without `rig:`.

## Cameras

Each rig adds two cameras to the vehicle (`O` / `P` cycles them):

- `andruav_phone`: the phone back camera. It is fixed to the frame, with
  no stabilizer, because a phone mount is rigid. Vertical FOV 53.1°,
  aspect 4:3 (640 × 480: HFOV 67.3°).
- `followme`: an orbit camera. Its distance scales with the model length.

The render farm and the phone-rig monitor (`render=cameras|monitor`)
still use the camera spec in `hello.units[].camera`. They do not use the
rig phone camera yet.

## Update the models

The Units repo is the source. Do not edit the copies here.

```bash
cd ../Units && ./build_all.sh             # ends with common/export_sim.py -> Units/sim/
cd ../Mavlink3DMap2/frontend && tools/sync_andruav_rigs.sh
```

`tools/sync_andruav_rigs.sh` copies `Units/sim/` into
`frontend/public/models/vehicles/andruav/` and writes the Units commit
to `SOURCE`. Set `UNITS_DIR` if the Units repo is not at `../Units`.

Code: `frontend/src/js/js_andruavRigs.js` (catalog, decision, model,
camera pose), `js_arduVehicles.js` `fn_createAndruavRig`,
`js_websocket.js` (the wait before a new vehicle).
