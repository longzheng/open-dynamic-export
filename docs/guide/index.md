# Getting started

Open Dynamic Export runs on a computer that can reach your inverters and site meter. It starts monitoring and calculating limits when the server starts. You can use a fixed cap without a utility account. For a new dynamic connection, check [distributor eligibility](/csip-aus/#testing-and-eligibility) first. Direct support for self-hosted installations is limited.

## Prepare the configuration

```sh
git clone https://github.com/longzheng/open-dynamic-export.git
cd open-dynamic-export
cp .env.example .env
cp config/config.example.json config/config.json
```

Keep the example environment variables, including the SEP2 file names even if you are not using CSIP-AUS. Set `TZ` to the site’s time zone. By default the application reads `config.json` and any device credentials from `CONFIG_DIR=./config`. Keep these files private.

> [!WARNING]
> The supplied example enables inverter writes with an empty set of limits. Set `inverterControl.enabled` to `false` before starting. An empty `setpoints` object does not disable control.

Here is a complete monitoring configuration for a SunSpec inverter and a meter on the same TCP endpoint. It calculates a 1,500 W export limit. Replace the IP addresses, unit IDs and limit with values for your site.

```json
{
    "setpoints": { "fixed": { "exportLimitWatts": 1500 } },
    "inverters": [
        {
            "type": "sunspec",
            "connection": { "type": "tcp", "ip": "192.168.1.6", "port": 502 },
            "unitId": 1
        }
    ],
    "inverterControl": { "enabled": false },
    "meter": {
        "type": "sunspec",
        "connection": { "type": "tcp", "ip": "192.168.1.6", "port": 502 },
        "unitId": 240,
        "location": "feedin"
    }
}
```

The configuration pages show individual sections. Merge them into one JSON object without comments or trailing commas. See the [configuration schema](https://github.com/longzheng/open-dynamic-export/blob/main/config.schema.json) for field types and defaults.

## Run the server

> [!WARNING]
> If you use InfluxDB, **back up your dedicated bucket before upgrading**. The [automatic migration](#influxdb-history) retains 24 hours of raw data and 30 days of five-minute summaries.

Choose one installation method. Keep the server on a trusted network. The API has no built-in authentication and includes commands to start and stop the coordinator.

### Docker Compose

```sh
docker compose up -d
docker compose logs -f open-dynamic-export
```

Compose mounts `./config` and `./logs` into the container. Keep `CONFIG_DIR=./config` and `SERVER_PORT=3000` with the supplied mapping. To expose port 8080 on the host, change the Compose port mapping to `8080:3000` and leave the application port at 3000. The supplied service runs privileged for USB access. Remove `privileged: true` if you only use network devices.

To update the published image, run `docker compose pull` followed by `docker compose up -d`. To build the checked-out source, run `docker compose up -d --build`.

### Node.js

Use Node.js 26 and the pnpm version in `package.json`. Install pnpm if needed.

```sh
npm install --global pnpm@12.29.0
pnpm install --frozen-lockfile
pnpm run build
pnpm start
```

For a direct Node installation, `SERVER_PORT` in `.env` sets the listening port.

## Verify the site

1. Open `http://localhost:3000/` or substitute the server address and host port. Check **Readings** for each [inverter](/configuration/inverters). Missing inverters can make the generation and load totals inaccurate.
2. Check the [site meter](/configuration/meter) against known import and export. Grid import is positive and export is negative. Solar generation is positive.
3. Open **Limits** to check each [setpoint](/configuration/setpoints) and which source wins. A calculated limit alone does not confirm the inverter has applied it.
4. For supported Modbus inverters, enable [inverter control](/configuration/inverter-control) when ready. Restart after changing configuration. Use `docker compose restart open-dynamic-export` for JSON changes or `docker compose up -d --force-recreate` for environment changes. With Node, stop and restart `pnpm start`. Verify the measured export as demand changes.

![Dashboard showing site readings and limits](/dashboard.png)

## How control works

```mermaid
flowchart LR
    S["Fixed, CSIP-AUS, MQTT or Amber limits"] --> C["Controller"]
    M["Site meter"] --> C
    I["Inverters"] -->|Generation| C
    C -->|Enabled Modbus controls| I
    C --> D["Dashboard and API"]
    C --> P["Optional MQTT and InfluxDB"]
```

The controller combines limits separately for each control mode. A [battery charge buffer](/configuration/battery) can raise the resulting export limit. See [publishing and monitoring](/configuration/publish) for API routes, MQTT payloads and InfluxDB setup.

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
