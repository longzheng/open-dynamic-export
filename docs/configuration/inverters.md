# Inverters

Add one entry per inverter to the `inverters` array. Each device reports generation, voltage, frequency, ratings and status. The controller uses the combined readings of responding inverters. The optional `pollingIntervalMs` defaults to 200 milliseconds per device.

[[toc]]

## SunSpec

Use a device with SunSpec models 1, one of 101–103, and 120, 121, 122 and 123. Enable Modbus on the inverter and check the unit ID and TCP port. For Fronius, see the [Modbus configuration walkthrough](https://github.com/longzheng/open-dynamic-export/wiki/Fronius-SunSpec-Modbus-configuration).

```json
{
    "inverters": [
        {
            "type": "sunspec",
            "connection": {
                "type": "tcp",
                "ip": "192.168.1.6",
                "port": 502
            },
            "unitId": 1,
            "pollingIntervalMs": 200
        }
    ]
}
```

Run `pnpm run debug:sunspec-discovery` from a configured Node.js checkout to inspect the models exposed by SunSpec devices.

## SMA

The SMA integration uses the Core1 register map. Set `model` to `core1` and use the unit ID configured on your device.

```json
{
    "inverters": [
        {
            "type": "sma",
            "model": "core1",
            "connection": {
                "type": "tcp",
                "ip": "192.168.1.6",
                "port": 502
            },
            "unitId": 1,
            "pollingIntervalMs": 200
        }
    ]
}
```

## Modbus connections

Both integrations accept TCP or serial RTU. TCP requires an IPv4 address and port. For devices sharing a connection, set each device’s `unitId` (1–255, default 1).

For RTU, replace the TCP `connection` inside the inverter or meter entry with the following field. The serial path must be accessible to the running process. Match the device baud rate (up to 115200).

```json
{
    "connection": {
        "type": "rtu",
        "path": "/dev/ttyUSB0",
        "baudRate": 9600
    }
}
```

## MQTT

> [!WARNING]
> MQTT inverters provide readings only. Set `inverterControl.enabled` to `false` to avoid control errors. This disables writes for every inverter. An external controller can read the [published limits](/configuration/publish).

Subscribe to one topic per inverter. Broker credentials are optional. The poller reuses the last valid message across reconnects and timestamps it at polling time. Monitor upstream freshness separately.

```json
{
    "inverters": [
        {
            "type": "mqtt",
            "host": "mqtt://192.168.1.2",
            "username": "user",
            "password": "password",
            "topic": "inverters/1",
            "pollingIntervalMs": 200
        }
    ]
}
```

### Inverter message

Send all fields shown below. Positive real power means generation. Use watts, volt-amperes, reactive volt-amperes, volts and hertz. Unavailable phase voltages and the two nullable settings can be `null`.

```json
{
    "inverter": {
        "realPower": 1234.5,
        "reactivePower": 120.0,
        "voltagePhaseA": 230.4,
        "voltagePhaseB": null,
        "voltagePhaseC": null,
        "frequency": 50.0
    },
    "nameplate": {
        "type": 4,
        "maxW": 5000,
        "maxVA": 5500,
        "maxVar": 2000
    },
    "settings": {
        "maxW": 5000,
        "maxVA": null,
        "maxVar": null
    },
    "status": {
        "operationalModeStatus": 2,
        "genConnectStatus": 7
    }
}
```

- `nameplate.type` is 4 for PV or 82 for PV with storage.
- `operationalModeStatus` is 0 for unknown, 1 for off, 2 for operational or 3 for test.
- `genConnectStatus` combines flags for connected (1), available (2), operating (4), test (8) and fault (16). A value of 7 sets the first three flags.
