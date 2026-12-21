# Deploy (Farore)

Farore is a Debian LXC on Proxmox with Docker (nesting enabled). One container, host networking.

## First time

```sh
git clone <repo> christmas-lights && cd christmas-lights
mkdir -p data                    # optional: drop coords.json here (else a synthetic tree is used)
# edit docker-compose.yml: WLED_HOST, MQTT_URL / MQTT_USER / MQTT_PASS
docker compose up -d --build
docker compose logs -f xmas
```

Check `http://farore-lxc:8080` loads the portal.

## Update

```sh
git pull && docker compose up -d --build
```

`./data` survives rebuilds.

## Reverse proxy (HTTPS + WebSockets)

Calibration needs HTTPS (camera), and the portal uses WebSockets.

- **Nginx Proxy Manager:** Proxy Host `tree.<your-domain>` → `farore-lxc:8080`, enable **Websockets Support** and **Force SSL**.
- **Caddy:**

  ```
  tree.<your-domain> {
  	reverse_proxy farore-lxc:8080
  }
  ```

  Caddy upgrades WebSockets by default.

## WLED

Give the WLED controller a static DHCP lease so `WLED_HOST` never changes.
