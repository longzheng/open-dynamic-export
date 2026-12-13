# Getting started

## Introduction

_Open Dynamic Export_ is a Node/TypeScript project implementing dynamic export control/solar curtailment of inverters. It aims to solve these use cases:

- dynamic connection requirements (CSIP-AUS/SEP2/IEEE 2030.5) of various Australian energy distributors (DNSPs)
- fixed/zero export limitations (e.g. 1.5kW export limit)
- two-way tariffs (e.g.time based) export limitation
- negative feed-in (e.g. Amber) export limitation

## Architecture

```mermaid
flowchart LR
    ODE(("open-dynamic-export"))
    I["Inverter(s)"]
    M["Site meter"]

    CSIP-AUS --> DC
    DC & F & T & NFI & MQTTL --> ODE
    Configuration --> F
    A["Amber API"] --> NFI
    R["Tariff rules"] --> T
    ODE <--> SunSpec & Modbus & HTTP & Proprietary & MQTT
    Protocols <--> I & M

    subgraph Setpoints
    DC["Dynamic exports"]
    F["Fixed/zero export"]
    T["Two-way tariffs"]
    NFI["Negative feed-in"]
    MQTTL["MQTT"]
    end

    subgraph Protocols
    SunSpec
    Modbus["Modbus TCP/RTU"]
    HTTP
    MQTT
    Proprietary
    end
```

### Setpoints

The system uses one or more "setpoints" to set the operating envelope of the site. All setpoints are restrictive, that is a combination of multiple setpoints will evaluate all setpoints and enforce the most prohibitive value of each control type at any one time. [Learn more about configuring setpoints](/configuration/setpoints).

### Inverters

The system supports one or more inverters to measure the site's generation metrics and control the power output. [Learn more about configuring inverters](/configuration/inverters).

### Site meter

The system supports one site meter to measure the site's load and export metrics. [Learn more about configuring site meter](/configuration/meter).

## Install

1. Clone Git repo

2. Copy `.env.example` and rename it to `.env` and change the values to suit your environment

3. In the `/config` folder, make a copy of the `config.example.json` file and rename it to `config.json`. Update it with the relevant values, see the "Configuration" section for more details.

Use Node or Docker to run the project.

### Node

You can run the Node project directly with the Node.js runtime.

1. Install dependencies with `pnpm install`

2. Build the project with `pnpm run build`

3. Run the project with `pnpm start`

### Docker compose

1. Run `docker compose up -d` to use from the [Docker Hub image](https://hub.docker.com/r/longzhengau/open-dynamic-export) (optionally run `docker compose up -d --build` to build the image from the source code)

2. If InfluxDB is configured, the app **automatically migrates the bucket on startup** to 24 hours of raw data and 30 days of summaries. Back up existing data before upgrading. See [InfluxDB history](#influxdb-history) for raw retention, five-minute rollups and migration.

### Web UI

You can view the dashboard at `http://localhost:3000` (or the server port you specified in the `.env` file).

![Dashboard UI](/dashboard.png)

## InfluxDB history

Readings and Limits default to **24h**. Choose **7d** or **30d** for longer trends. Limits also shows the next 24 hours of schedules. The `/api/data/*` endpoints accept the same values in the optional `range` query parameter.

| History | Power                   | Controls                  |
| ------- | ----------------------- | ------------------------- |
| 24h     | Last reading per minute | Last value per minute     |
| 7d      | 15-minute averages      | Last value per 15 minutes |
| 30d     | Hourly averages         | Last value per hour       |

### Automatic migration for new and existing InfluxDB 2 installations

The app automatically migrates the configured InfluxDB 2 bucket at startup. Existing installations need no new settings or CLI commands. With InfluxDB disabled, the app skips migration.

**Back up the dedicated Open Dynamic Export bucket before upgrading.** After migration, InfluxDB permanently expires raw data older than 24 hours. Only five-minute summaries remain for up to 30 days. The app checks each series against current and known historical measurement names, fields and tags. Other applications that write identical series cannot be distinguished.

For a new installation, configure InfluxDB in `.env` and optionally uncomment the InfluxDB service in Compose. The token needs permission to read and write data, manage buckets and create tasks.

On startup the app performs these steps in the background.

1. Check the configured raw bucket and create a 30-day history bucket named after it with a `_5m` suffix. For example, `data` gets `data_5m`. Migration stops if the name belongs to an unrelated bucket or if the configured source is itself a managed archive.
2. Backfill up to 30 days of complete hours in daily batches and check the stored counts for each series.
3. Recheck the raw bucket for unrelated series before creating or upgrading the task. If this check fails, the app leaves the backfill in place for retry and skips task and retention changes.
4. Install an hourly [InfluxDB task](https://docs.influxdata.com/influxdb/v2/process-data/common-tasks/downsample-data/) and then set raw retention to 24 hours. Space is reclaimed as [whole shards expire](https://docs.influxdata.com/influxdb/v2/reference/internals/data-retention/).

Look for `InfluxDB history ready` in the app logs. Restarts reuse the bucket and task and rebuild up to 24 hours of complete windows from the remaining raw data. The app upgrades its previous two-hour task automatically and leaves manually changed or disabled tasks alone. If maintenance fails, the app retries every five minutes. Charts keep using a verified archive when available and otherwise use raw history.

### History resolution

The hourly task resumes from the [last successful run](https://docs.influxdata.com/flux/v0/stdlib/influxdata/influxdb/tasks/lastsuccess/) with one hour of overlap. It normally processes two complete hours and can catch up on up to 24 hours after failures. Reprocessing the same five-minute windows replaces their summaries. It averages samples and keeps the last control and Amber values per series. Latency stays in the raw bucket. At one sample per second, each continuous series goes from 86,400 values per day to 288 in the history bucket.

Longer charts join older summaries to recent raw readings at a whole-hour boundary. Averages of summaries give equal weight to each populated five-minute window. Short peaks and control changes within a window may be lost. Check the task in InfluxDB after outages, as missed windows can only be rebuilt while raw data remains.
