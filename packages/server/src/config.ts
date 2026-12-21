// OWNER: T03. All config from env vars (docker-compose sets them).
export const config = {
  httpPort: Number(process.env.HTTP_PORT ?? 8080),
  dataDir: process.env.DATA_DIR ?? "./data",
  webDist: process.env.WEB_DIST ?? new URL("../../web/dist", import.meta.url).pathname,
  wledHost: process.env.WLED_HOST ?? "", // empty = no hardware (virtual tree only)
  fps: Number(process.env.FPS ?? 50),
  strands: (process.env.STRANDS ?? "200,200,200,200").split(",").map(Number),
  mqttUrl: process.env.MQTT_URL ?? "", // e.g. mqtt://homeassistant.local:1883; empty = HA bridge off
  mqttUser: process.env.MQTT_USER,
  mqttPass: process.env.MQTT_PASS,
};
