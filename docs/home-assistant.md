# Home Assistant

The server's MQTT bridge is all the tree needs. Leave the lights of the **WLED integration** alone: the server keeps WLED switched off underneath (see *Power*), so its light says "off" while the show is on, and switching it on is undone within 2 s.

**MQTT setup:** install the Mosquitto add-on in HA and set on the server:
- `MQTT_URL=mqtt://homeassistant.local:1883` (empty = bridge off)
- `MQTT_USER`, `MQTT_PASS` if the broker needs them

The server publishes a device **Xmas Tree 3D** via MQTT discovery (`homeassistant/...`) with a **Scene** select, a **Preset** select, a **Lights** switch, a **Show brightness** number (0–100) and an **LED controller** connectivity sensor. A scene comes back with the parameters it last had. **Preset** lists only the favourites (the star in the portal), as "Fire: Cosy", or "Fire: Default" for a scene's own look: picking one also switches to its scene. It is empty while something else is on. If you rename a preset, update the automations that use it. Availability uses an LWT, and it reconnects forever.

**Example automation** (lights on at sunset):

```yaml
automation:
  - alias: Tree at sunset
    trigger: { platform: sun, event: sunset }
    action: { service: switch.turn_on, target: { entity_id: switch.salotto_xmas_tree_3d_3d_show } }
```

**A preset at sunset** (the entity id is what HA shows for the *Preset* entity of the device):

```yaml
automation:
  - alias: Cosy fire at sunset
    trigger: { platform: sun, event: sunset }
    action:
      - { service: select.select_option, target: { entity_id: select.salotto_xmas_tree_3d_preset }, data: { option: "Fire: Cosy" } }
```

## Power

WLED must never light the tree without the server. It boots with the lights off (`def.on: false` in its config, *LED Preferences → Turn LEDs on after power up*), and the server's frames light it up although it is "off". When they stop, it goes dark after its realtime timeout of 2.5 s. If somebody switches WLED itself on, the server switches it off again underneath.

The LED supply (5 V 20 A) hangs on a smart plug, `switch.grillplats_plug`. These automations live in Home Assistant, named "Christmas tree: …":

| Automation | What it does |
|---|---|
| schedule | Plug and lights on at 16:00, off at 01:30. The lights come on also if they were switched off by hand before, with the last scene. |
| the plug follows the lights | *Lights*, here or in the portal, also cuts the plug. Back on takes about 6 s. |
| the lights follow the plug | The same when the plug is switched by hand. |
| tell the server about the plug | Publishes `{"on": true, "watts": 17.6}`, retained, to `xmas-tree/plug`: the portal shows the watts. |
| restart a stuck controller | The ESP32 sometimes boots without joining the Wi-Fi. If the lights are on and *LED controller* (a sensor of the device: does WLED answer the server?) is off for a minute: plug off for 10 s and on again, up to 3 times, then a notification. |
| odd power draw | Notifies Tommaso's phone: on but under 3 W for 5 minutes, or over 40 W for a minute. |

What it draws from the mains (26 Dec 2026, all LEDs white): 5.9 W dark, 13 W at level 16 of 255, 17 W at 32, 20 W at 48, 22 W at 64, 26 W at 96, and never more than 28 W: WLED's limiter holds it there. See [hardware.md](hardware.md#power) for what that says about the current.

**Fallback without MQTT:** add to `configuration.yaml` a `rest_command` that calls `POST http://<server>:8080/api/scene` with `{"id": "<scene id>", "preset": "Cosy"}` (preset optional) or `POST /api/power` with `{"on": true}`.
