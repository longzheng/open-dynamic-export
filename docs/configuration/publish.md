# Publishing and monitoring

Use the local API to inspect live state. MQTT publishing and InfluxDB logging are optional and independent.

[[toc]]

## REST API and OpenAPI

Use the dashboard origin, for example `http://localhost:3000`, with the following paths.

| Path                      | Contents                                                                               |
| ------------------------- | -------------------------------------------------------------------------------------- |
| `/api/docs`               | Interactive API reference                                                              |
| `/api/docs/swagger.json`  | OpenAPI document                                                                       |
| `/api/coordinator/status` | Running state, readings, per-source limits, selected limits and inverter configuration |
| `/api/csipAus/status`     | Connection, identifiers, polling history, programs and fallback limits                 |
| `/api/sunspec/data`       | SunSpec device data                                                                    |

Keep access restricted to trusted clients. The API also allows coordinator start and stop requests without authentication.

## MQTT

Set the main topic in `publish.mqtt.topic`. Credentials and the two topic overrides are optional. Messages are non-retained. Control updates can repeat even when values are unchanged.

```json
{
    "publish": {
        "mqtt": {
            "host": "mqtt://192.168.1.2",
            "username": "user",
            "password": "password",
            "topic": "limits",
            "csipAus": "limits/csipAus",
            "meters": "limits/meters"
        }
    }
}
```

### Active limits

The main topic contains the selected value and source for each active [control mode](/configuration/setpoints#control-modes). Unset fields are omitted. An empty object means no active limits. Sources include `fixed`, `mqtt`, `csipAus`, `negativeFeedIn` and `batteryChargeBuffer`.

```json
{
    "opModConnect": {
        "value": true,
        "source": "fixed"
    },
    "opModEnergize": {
        "value": true,
        "source": "fixed"
    },
    "opModGenLimW": {
        "value": 5000,
        "source": "csipAus"
    },
    "opModExpLimW": {
        "value": 0,
        "source": "negativeFeedIn"
    }
}
```

### CSIP-AUS

The CSIP-AUS base topic defaults to `<topic>/csipAus`.
It contains the CSIP-AUS connection status, current limit, default limits, DERSettings `setGradW` value, and scheduled controls.

`connected` reflects DeviceCapability polling. ODE can continue publishing the current limit and schedule during a utility connection outage. `defaultLimits` holds the fallback before ramping, even when a scheduled control is active. Its `source` is `defaultDerControl` for a utility default or `fixedDefault` when ODE uses the configured fallback. Unspecified fields are omitted. `defaultLimits` is `null` when no fallback is available.

The example shows a utility default with no scheduled events. A `setGradW` of 28 represents 0.28% per second.

```json
{
    "connected": true,
    "limit": {
        "source": "csipAus",
        "opModExpLimW": 1500
    },
    "defaultLimits": {
        "source": "defaultDerControl",
        "opModExpLimW": 1500
    },
    "setGradW": 28,
    "schedules": {
        "opModExpLimW": [],
        "opModGenLimW": [],
        "opModImpLimW": [],
        "opModLoadLimW": [],
        "opModEnergize": [],
        "opModConnect": []
    }
}
```

### Meter readings

The meters topic defaults to `<topic>/meters`. A new site or inverter reading publishes a snapshot with these fields.

- `site` contains the site meter readings. Positive `realPower.net` is grid import, and negative is grid export.
- `solar` contains the aggregate readings from reporting inverters. Positive `realPower.net` is generation.
- `load` contains estimated site consumption in `realPower.net`, calculated as `site.realPower.net + solar.realPower.net`.

Power readings in `realPower.net` are in watts. `site` and `solar` include active power, reactive power, voltage and frequency. A missing reading is `null`. `load` requires values from both inputs.

Each reading has an ISO 8601 `date`. For an MQTT site meter that omits its timestamp, ODE uses the time it received the reading. `load.date` is the older of the two input timestamps so consumers can detect stale input.

## InfluxDB

Use a dedicated bucket and back it up before upgrading. Review [automatic migration and retention](/guide/#influxdb-history) before enabling logging. The token needs permission to read and write data, manage buckets and create tasks.

For an existing InfluxDB 2 server, set `INFLUXDB_HOST` (hostname only), `INFLUXDB_PORT`, `INFLUXDB_ADMIN_TOKEN`, `INFLUXDB_ORG` and `INFLUXDB_BUCKET` in `.env`. Logging stays disabled if any of these values are missing. The client uses HTTP.

To run the bundled service, uncomment the `influxdb` service and the application’s `depends_on` block in `docker-compose.yml`. Enable all `INFLUXDB_*` entries in `.env`, including the initial username and password. Use `influxdb` as the host, replace the example credentials and token, then run `docker compose up -d`.
