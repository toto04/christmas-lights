# Home Assistant

**WLED native integration** (add WLED in HA) gives power and brightness of the strips. The server's MQTT bridge adds the 3D show controls on top.

**MQTT setup:** install the Mosquitto add-on in HA and set on the server:
- `MQTT_URL=mqtt://homeassistant.local:1883` (empty = bridge off)
- `MQTT_USER`, `MQTT_PASS` if the broker needs them

The server publishes a device **Xmas Tree 3D** via MQTT discovery (`homeassistant/...`) with a **Scene** select, a **Preset** select, a **3D show** switch (streaming on/off) and a **Show brightness** number (0–100). A scene comes back with the parameters it last had. **Preset** lists the presets of all scenes, built-in and saved, as "Fire: Cosy": picking one also switches to its scene, and *Default* resets the scene that is on. The list follows what is saved in the portal; if you rename a preset, update the automations that use it. Availability uses an LWT, and it reconnects forever.

**Example automation** (show on at sunset):

```yaml
automation:
  - alias: Tree show at sunset
    trigger: { platform: sun, event: sunset }
    action: { service: switch.turn_on, target: { entity_id: switch.xmas_tree_3d_3d_show } }
```

**A preset at sunset** (the entity id is what HA shows for the *Preset* entity of the device):

```yaml
automation:
  - alias: Cosy fire at sunset
    trigger: { platform: sun, event: sunset }
    action:
      - { service: select.select_option, target: { entity_id: select.xmas_tree_3d_preset }, data: { option: "Fire: Cosy" } }
```

**Power:** the switch in the portal turns WLED itself on and off, the same as the WLED integration's light in HA. The strips still draw a few watts while dark: WLED has no relay pin set. A smart plug on the power supply removes that. WLED boots with the lights on, and the server resumes the show by itself once WLED is back.

**Fallback without MQTT:** add to `configuration.yaml` a `rest_command` that calls `POST http://<server>:8080/api/scene` with `{"id": "<scene id>", "preset": "Cosy"}` (preset optional), `POST /api/power` or `POST /api/streaming` with `{"on": true}`.
