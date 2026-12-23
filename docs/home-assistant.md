# Home Assistant

**WLED native integration** (add WLED in HA) gives power and brightness of the strips. The server's MQTT bridge adds the 3D show controls on top.

**MQTT setup:** install the Mosquitto add-on in HA and set on the server:
- `MQTT_URL=mqtt://homeassistant.local:1883` (empty = bridge off)
- `MQTT_USER`, `MQTT_PASS` if the broker needs them

The server publishes a device **Xmas Tree 3D** via MQTT discovery (`homeassistant/...`) with a **Scene** select, a **3D show** switch (streaming on/off) and a **Show brightness** number (0–100). A scene comes back with the parameters it last had. Availability uses an LWT, and it reconnects forever.

**Example automation** (show on at sunset):

```yaml
automation:
  - alias: Tree show at sunset
    trigger: { platform: sun, event: sunset }
    action: { service: switch.turn_on, target: { entity_id: switch.xmas_tree_3d_3d_show } }
```

**Fallback without MQTT:** add to `configuration.yaml` a `rest_command` that calls `POST http://<server>:8080/api/scene` with `{"id": "<scene id>"}` or `POST /api/streaming` with `{"on": true}`.
