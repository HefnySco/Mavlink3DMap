# Island scene (sea + island rescue terrain)

A sea world with one island for the island rescue scenario (GL-0424).
It works with the Andruav reference rigs ([ANDRUAV_RIGS.md](ANDRUAV_RIGS.md)):
the RR-B1 boat floats on the water, beaches in the bay, and puts the
RR-R1 rover on the sand; the RR-Q1 drone flies over the island.

This island is a viewer design. It is not a real place. When the studio
island world (SL-0254) gives a coastline, the scene must use it.

![Island map (top-down tiles)](images/island_map.jpg)

![RR-B1 phone camera at the beach: rover on the sand, drone over the forest](images/island_boat_phone.jpg)

![RR-B1 beached in the bay](images/island_boat_beached.jpg)

## Open it

| How | URL |
|---|---|
| Island page | `index_4w_island.html` (landing page: "Island / sea world") |
| Any page | `?scene=island` |
| With the studio world stream | `?world=ws://127.0.0.1:<port>&scene=island` |
| With the Andruav rigs | add `&andruav=1` or `&rig=1:RR-Q1,2:RR-R1,3:RR-B1` |
| Move the island | `&island_offset=<north_m>,<east_m>` |

## Frame

- x = north, z = east, y = up, metres. The water level is y = 0.
- The origin is the scene origin: the first vehicle home in a plain
  page, `hello.origin` with a world stream. Put the boat home at the
  anchor point.
- The island centre is 1750 m north of the origin. The beach waterline
  is at about 1466 m north, 0 m east. Use `island_offset` to move the
  island for another home.

## What is in it

| Item | Value |
|---|---|
| Island | about 600 m across, 25.8 ha of land, peak 38.5 m |
| Beach | sandy bay on the south side (toward the anchor), 1:20 face, 30 m of dry sand. RR-B1 needs 1:22 or steeper |
| Other shores | rock, steep, with surf and rocks under the water |
| Clearing | meadow, radius 32 m, at 1720 m N, 40 m W: the drop zone / lost group place |
| Track | 4 m dirt track from the beach to the clearing (rover route) |
| Trees | 1342 3D trees (conifers and broadleaf) on the canopy marks in the tiles |
| Seabed | sand and seagrass in the shallows, down to 30 m deep |
| Water | transparent, moving ripples (`waternormals.jpg`), soft sun glint, fog at the horizon |

The data is in `frontend/public/models/worlds/island_rescue/`:

| File | Contents |
|---|---|
| `island.json` | extent, grid, tiles, named places, tree list |
| `height.bin` | 513 × 513 heights, Int16 LE decimetres (2.3 m grid) |
| `tile_<r>_<c>.jpg` | 4 × 4 top-down colour tiles, 1024 px, 0.29 m per pixel, lighting baked in |
| `detail.jpg` | fine grain for low cameras (repeats every 4 m) |

## Change the island

Edit the design constants at the top of
`frontend/tools/make_island_world.py` (centre, radius, beach direction
and slope, hill, clearing, track), then run:

```bash
cd frontend && python3 tools/make_island_world.py      # about 30 s, needs numpy + Pillow
```

The script writes all the files above. Do not edit them by hand.

Code: `frontend/src/js/world/island_world.js` (sea, seabed, terrain,
trees, sun, fog), `frontend/src/js/scenes/js_island_scene.js`, and the
`&scene=island` branch in `js_world_stream_scene.js`.

## Limits

- The tiles have 0.29 m per pixel. A phone camera very near the ground
  (the rover, 0.35 m) sees soft sand and grass; the detail texture adds
  grain only.
- The water is a flat plane with moving ripples. There are no waves, no
  wake and no buoyancy. The boat height comes from MAVLink only.
- The trees are simple shapes. There are no buildings and no persons
  unless the world stream sends them.
- The drone and rover do not collide with the terrain in the viewer.
