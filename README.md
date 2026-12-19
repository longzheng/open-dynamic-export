<img src="docs/public/logo.svg" width="160" alt="Open Dynamic Export logo" />

# Open Dynamic Export

Control solar export locally using a site meter and one or more inverters. Open Dynamic Export adjusts generation as household demand changes. You can combine a fixed export cap (including zero export) with utility schedules, electricity prices and MQTT commands.

[Getting started](https://opendynamicexport.com/guide/) · [Configuration schema](config.schema.json) · [CSIP-AUS setup and eligibility](https://opendynamicexport.com/csip-aus/)

| Component  | Support                                                                  |
| ---------- | ------------------------------------------------------------------------ |
| Inverters  | SunSpec over Modbus TCP or RTU. MQTT provides readings only.             |
| Site meter | SunSpec, Tesla Powerwall 2 Gateway or MQTT                               |
| Setpoints  | Fixed limits, CSIP-AUS, MQTT and Amber feed-in prices                    |
| Monitoring | Web dashboard, REST API, optional MQTT publishing and InfluxDB 2 logging |

The CSIP-AUS client supports discovery, in-band registration, scheduled controls, default limits, ramping, DER reporting and site and inverter telemetry. Import and load limits are reported, but the controller does not manage battery charging or switch loads.

### Dynamic connection eligibility

Direct DNSP support for self-hosted Open Dynamic Export is limited. Third-party integrators have tested ODE-based systems with CACTUS. Those results do not give independent installations a CEC listing or production credentials through NEPKI. Energex and Ergon Energy stopped accepting standalone ODE for new applications on 1 November 2026. See [existing Queensland connections, testing and approval costs](https://opendynamicexport.com/csip-aus/#testing-and-eligibility).

## Upgrading

- Remove `setpoints.twoWayTariff` before upgrading from v0.22 or earlier. If you need scheduled limits, arrange a replacement such as [MQTT setpoints](https://opendynamicexport.com/configuration/setpoints#mqtt) first. Unknown setpoint keys prevent startup.
- If you use InfluxDB, **back up your dedicated bucket before upgrading**. The [automatic migration](docs/guide/index.md#influxdb-history) keeps 24 hours of raw data and 30 days of summaries.

## Quick start

From a fresh clone, create the two local configuration files.

```sh
cp .env.example .env
cp config/config.example.json config/config.json
```

**The example enables inverter writes and has no setpoints.** Set `inverterControl.enabled` to `false` before the first run. Set your time zone in `.env`, replace the example inverter and meter addresses and unit IDs, and configure [setpoints](https://opendynamicexport.com/configuration/setpoints). Keep the dashboard and API on a trusted network.

### Docker Compose

```sh
docker compose up -d
docker compose logs -f open-dynamic-export
```

Compose uses the [Docker Hub image](https://hub.docker.com/r/longzhengau/open-dynamic-export). Use `docker compose up -d --build` to build this checkout. See the [installation guide](https://opendynamicexport.com/guide/) for port mapping and serial device access.

### Node.js

Use Node.js 26 and the pnpm version pinned in [package.json](package.json).

```sh
npm install --global pnpm@12.29.0
pnpm install --frozen-lockfile
pnpm run build
pnpm start
```

Open the [dashboard](http://localhost:3000/) and [API documentation](http://localhost:3000/api/docs). Verify the meter direction, inverter readings and active limits before enabling writes and restarting. MQTT inverters need an external controller.

## Development

The pnpm workspace contains the Express API and coordinator in [backend/](backend/) and the React dashboard in [frontend/](frontend/). Run commands from the repository root. Keep `.env`, `config/` and `logs/` there.

| Command                    | What it runs                                                                                                                        |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm run dev`             | Both packages. Open the [Vite dashboard](http://localhost:5173/). Requests to `/api` go to Express on `SERVER_PORT` (default 3000). |
| `pnpm run dev:frontend`    | Vite alone. The UI starts without a device configuration. Live readings need a running backend.                                     |
| `pnpm run dev:backend`     | Express and the coordinator. Follow the [quick start](#quick-start) before connecting devices.                                      |
| `pnpm run routes:generate` | Generate Express routes and OpenAPI from the controllers, then update the [dashboard types](frontend/src/api/schema.d.ts).          |
| `pnpm run build`           | Build the backend, regenerate dashboard types, bundle the frontend and type-check it.                                               |

Build either package independently with `pnpm --filter backend run build` or `pnpm --filter frontend run build`. The frontend uses the checked-in API types. In production, `pnpm start` and the Docker image use one Node process to serve the API and the built dashboard on the same port.

- Run `pnpm run lint`, `pnpm run build` and `pnpm test` for application checks.
- Run `pnpm run docs:dev` for the website or `pnpm run docs:build` to build it.
- See [Runtime state machines](STATE_MACHINES.md) for polling, control and recovery behaviour.
- To debug in VS Code, select **Docker: Build debug and attach to Node**. Alternatively, run `docker compose -f docker-compose.yml -f docker-compose.debug.yml up -d --build` and attach to port 9229 on an isolated development network.

## Publishing a release

In GitHub Actions, select **Start release → Run workflow** on `main` and choose
`patch`, `minor` or `major`. The workflow runs CI and tags the tested commit using
the latest stable GitHub release as the version baseline. The commit must be
ahead of that release.

Follow the separate **Publish Docker image** run for the new tag. It publishes
the AMD64 and ARM64 images to Docker Hub, then creates a GitHub release with
generated notes. Pushing a stable `vX.Y.Z` tag manually also starts this workflow.

If publishing fails after the tag is created, rerun **Publish Docker image**
for that tag before starting another release. Existing release notes are preserved.

## Motivation

My parents needed a dynamic connection when adding a Tesla Powerwall to their Queensland solar installation. Their existing controller struggled with daisy-chained Fronius inverters. Debugging that setup and talking to Energy Queensland led me to build an open-source CSIP-AUS client with local inverter control.
