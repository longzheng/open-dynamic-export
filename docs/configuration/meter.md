# Site meter

Configure one `meter` for the site. Positive net real power means grid import and negative means grid export. All integrations accept `pollingIntervalMs`, which defaults to 200 milliseconds. Device response time can slow polling.

[[toc]]

## SunSpec

Use model 1 and one of 201, 202 or 203. The meter can share an inverter’s TCP address with a separate unit ID. Set `location` to match the wiring.

- `feedin` measures power at the grid connection.
- `consumption` measures site consumption. The controller subtracts solar generation to derive grid flow. Use a feed-in meter on sites with batteries because this calculation cannot account for battery power.

```json
{
    "meter": {
        "type": "sunspec",
        "connection": {
            "type": "tcp",
            "ip": "192.168.1.6",
            "port": 502
        },
        "unitId": 240,
        "location": "feedin",
        "pollingIntervalMs": 200
    }
}
```

Both SunSpec and SMA accept the same [TCP and RTU connection settings](/configuration/inverters#modbus-connections) as inverters.

## SMA

The Core1 integration reads grid metering registers directly. Use the device’s Modbus unit ID. The `location` field applies only to SunSpec.

```json
{
    "meter": {
        "type": "sma",
        "model": "core1",
        "connection": {
            "type": "tcp",
            "ip": "192.168.1.6",
            "port": 502
        },
        "unitId": 240,
        "pollingIntervalMs": 200
    }
}
```

## Tesla Powerwall 2

Use the Backup Gateway 2 local IP address and customer password. The optional request timeout defaults to 2 seconds. This integration reads grid flow only and does not control charging.

```json
{
    "meter": {
        "type": "powerwall2",
        "ip": "192.168.1.68",
        "password": "YOUR_GATEWAY_PASSWORD",
        "timeoutSeconds": 2,
        "pollingIntervalMs": 200
    }
}
```

## MQTT

Subscribe to a topic carrying site readings. Broker credentials are optional. The subscriber keeps the last valid message through reconnects and invalid updates.

```json
{
    "meter": {
        "type": "mqtt",
        "host": "mqtt://192.168.1.2",
        "username": "user",
        "password": "password",
        "topic": "site",
        "pollingIntervalMs": 200
    }
}
```

### Site message

Send real power in watts, reactive power in var, voltage in volts and frequency in hertz. Both power objects require `net`. Use `noPhase` for totals alone or `perPhaseNet` with all three phase fields. Use `null` for unknown phase values or frequency.

```json
{
    "realPower": {
        "type": "perPhaseNet",
        "phaseA": 1200.0,
        "phaseB": null,
        "phaseC": null,
        "net": 1200.0
    },
    "reactivePower": {
        "type": "noPhase",
        "net": 80.0
    },
    "voltage": {
        "type": "perPhase",
        "phaseA": 230.4,
        "phaseB": 229.9,
        "phaseC": null
    },
    "frequency": 50.0
}
```

An optional top-level `date` string can carry the observation time, for example `2026-01-01T00:00:00Z`. If it is missing or invalid, [published meter readings](/configuration/publish#meter-readings) use the message receipt time.
