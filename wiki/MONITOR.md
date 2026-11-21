# Monitor mode — the phone rig view (`?render=monitor`)

The phone rig puts a real phone in front of a monitor that shows the
simulated drone camera, so the phone's own camera drives the real
DroneEngage modules (de_perceive, de_precland) in a closed loop while
the SITL drone flies in the world scene.

Monitor mode dedicates the page to **one** rig camera. It renders the
scene from that unit's live MAVLink pose through the world's lens and
mount — the same camera model `render=cameras` uses — into a
fixed-resolution canvas (the unit's `img_w x img_h` from the stream
hello) letterboxed full screen on black.

## URL

```
http://127.0.0.1:8080/index_4w.html
    ?world=ws://127.0.0.1:<stream_port>
    &mavlink=ws://127.0.0.1:<mav_ws_port>
    &render=monitor
    &unit=<name|sysid>
    &fps=<n>
```

| Param | Meaning |
|---|---|
| `world` | de.worldstream/1 feed — required (picks the world scene) |
| `mavlink` | MAVLink telemetry socket — optional, default 8811 |
| `render` | `monitor` — this mode |
| `unit` | rig camera unit by hello `name` or `sysid` — optional, default: first camera unit in hello |
| `fps` | render rate cap — optional, default: the unit spec `fps` (else 30) |

Put the browser full screen (F11). The image sits centered; the black
bars are the letterbox.

## On the image

- **frame_no strip** — the bottom 8 px carry 16 cells, cell *i* is bit
  *i* of `frame_no` (LSB first, white = 1) — the same in-band echo the
  `render=cameras` sink frames carry.
- **Four green corner brackets** — L marks at the image corners; point
  the phone so all four sit inside its frame.
- **Status line** — top-left `name  frame N  Ffps` in green.
- The browser console logs `[monitor] <unit> <fps>fps frame_no=N`
  every two seconds — the ≥30 fps check for the desk PC.

## Checkerboard — key `C`

Press **C** to swap the feed for a checkerboard page: **10 x 7
squares, 9 x 6 inner corners** (the same board
`droneengage_precision_landing/tools/gen_test_images` writes as
`chessboard_9x6.png`). Press C again to go back to the feed.

Calibrating the rig phone (de_precland CALIBRATE through the monitor):

1. Show the checkerboard (key C), browser full screen.
2. Measure one displayed square edge in mm.
3. Run the phone's calibration with `--square-size-m <mm/1000>` and
   tilt the monitor / phone through the usual checkerboard poses.
4. Press C — the feed returns; the phone now watches the sim camera.

## Notes

- Monitor mode needs the stream `hello` before it picks the rig —
  without a world feed the page stays black, and without the unit's
  MAVLink pose the image does not move.
- `render=cameras` (the v4l2 frame farm) and `render=full` are
  unchanged; monitor mode sends `frame_meta` events with `src:monitor`
  on the world stream.
