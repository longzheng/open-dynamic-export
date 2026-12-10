# Publish

Optionally publish active limits and meter readings to an external system.

[[toc]]

## REST API/OpenAPI

The active limits (and other metrics and configurations) can be accessed from the `http://<host>:3000/coordinator/status` "coordinator status" REST API.

You can access the API documentation/OpenAPI schema at `http://<host>:3000/docs`. The server port can be configured in the `.env` `SERVER_PORT`.

## MQTT

Write active limits, CSIP-AUS data and meter readings to MQTT topics.
Published MQTT messages are not retained. Control updates are published even if the payload has not changed.

To configure a MQTT output, add the following property to `config.json`

```jsonc
{
    "publish": {
        "mqtt": {
            "host": "mqtt://192.168.1.2", // (string) required: the MQTT broker host
            "username": "user", // (string) optional: the MQTT broker username
            "password": "password", // (string) optional: the MQTT broker password
            "topic": "limits", // (string) required: the MQTT topic to write active limits to
            "csipAus": "limits/csipAus", // (string) optional: defaults to <topic>/csipAus
            "meters": "limits/meters" // (string) optional: defaults to <topic>/meters
        }
    }
    ...
}
```

The active limits MQTT topic will contain a JSON message that meets the following schema

```jsonc
{
    // Active inverter control limits currently in effect.
    //
    // Each field is either:
    //   - undefined (no active control / not currently applied), OR
    //   - an object { value: <boolean|number>, source: <InverterControlTypes> }
    //
    // InverterControlTypes:
    //   "fixed" | "mqtt" | "csipAus" | "twoWayTariff" | "negativeFeedIn" | "batteryChargeBuffer"

    // Energize / enable inverter operation.
    "opModEnergize": {
        "value": true,
        "source": "csipAus",
    },

    // Connect/disconnect inverter to/from grid (or enable grid connection mode).
    "opModConnect": {
        "value": true,
        "source": "fixed",
    },

    // Generation limit in watts (W).
    "opModGenLimW": {
        "value": 5000,
        "source": "twoWayTariff",
    },

    // Export limit in watts (W).
    "opModExpLimW": {
        "value": 0,
        "source": "negativeFeedIn",
    },

    // Import limit in watts (W).
    "opModImpLimW": undefined,

    // Load limit in watts (W).
    "opModLoadLimW": {
        "value": 3000,
        "source": "batteryChargeBuffer",
    },
}
```

The CSIP-AUS base topic defaults to `<topic>/csipAus`.
It contains the CSIP-AUS connection status, current limit, default limits, DERSettings `setGradW` value, and scheduled controls.

`connected` reflects DeviceCapability polling. ODE can continue publishing the current limit and schedule during a utility connection outage. `defaultLimits` holds the fallback before ramping, even when a scheduled control is active. Its `source` is `defaultDerControl` for a utility default or `fixedDefault` when ODE uses the configured fallback. Unspecified fields are omitted. `defaultLimits` is `null` when no fallback is available.

```jsonc
{
    "connected": true,
    "limit": {
        "source": "csipAus",
        "opModEnergize": true,
        "opModConnect": true,
        "opModGenLimW": 5000,
        "opModExpLimW": 5000,
        "opModImpLimW": undefined,
        "opModLoadLimW": undefined,
    },
    "defaultLimits": {
        "source": "defaultDerControl",
        "opModExpLimW": 1500,
        "opModImpLimW": 0,
    },
    // DERSettings setGradW in hundredths of a percent per second.
    // 28 means a 0.28% per second active power ramp rate.
    "setGradW": 28,
    "schedules": {
        "opModExpLimW": [
            {
                "startInclusive": "2026-01-01T00:00:00.000Z",
                "endExclusive": "2026-01-01T01:00:00.000Z",
                "effectiveStartInclusive": "2026-01-01T00:00:00.000Z",
                "effectiveEndExclusive": "2026-01-01T01:00:00.000Z",
                "randomizeStart": undefined,
                "randomizeDuration": undefined,
                "mRID": "control-1",
                "derControlBase": {
                    "opModExpLimW": {
                        "value": 5000,
                        "multiplier": 0,
                    },
                },
                "responseRequired": "00",
                "replyToHref": "/edev/1/rsps",
            },
        ],
        "opModGenLimW": [],
        "opModImpLimW": [],
        "opModLoadLimW": [],
        "opModEnergize": [],
        "opModConnect": [],
    },
}
```

The meters topic defaults to `<topic>/meters`. A new site or inverter reading publishes a snapshot with these fields.

- `site` contains the site meter readings. Positive `realPower.net` is grid import, and negative is grid export.
- `solar` contains the aggregate readings from reporting inverters. Positive `realPower.net` is generation.
- `load` contains estimated site consumption in `realPower.net`, calculated as `site.realPower.net + solar.realPower.net`.

Power readings in `realPower.net` are in watts. `site` and `solar` include active power, reactive power, voltage and frequency. A missing reading is `null`. `load` requires values from both inputs.

Each reading has an ISO 8601 `date`. For an MQTT site meter that omits its timestamp, ODE uses the time it received the reading. `load.date` is the older of the two input timestamps so consumers can detect stale input.
