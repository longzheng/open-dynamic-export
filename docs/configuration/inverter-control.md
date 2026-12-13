# Inverter control

Use this section of `config.json` to calculate limits without writing commands to inverters.

```json
{
    "inverterControl": {
        "enabled": false,
        "sampleSeconds": 5,
        "intervalSeconds": 1
    }
}
```

| Field             | Required | Behaviour                                                                                 |
| ----------------- | -------- | ----------------------------------------------------------------------------------------- |
| `enabled`         | Yes      | Set to `true` to send commands to all configured inverters. Leave off for MQTT inverters. |
| `sampleSeconds`   | No       | Averaging window for site and inverter readings. Defaults to 5 seconds.                   |
| `intervalSeconds` | No       | Minimum time between control cycles. Defaults to 1 second.                                |

Disabling writes leaves polling, setpoint calculations and configured communications active, including [MQTT publishing](/configuration/publish). If another system acts on published limits, check that system separately.

## Tuning the response

Both timing values accept non-negative numbers. Shorter sampling windows respond faster to changes in load but can cause oscillation. Longer windows smooth noisy readings but delay the response. Communication latency can extend the control interval, so a sudden drop in demand can briefly increase export.

Device `pollingIntervalMs` controls how often individual readings are collected, in milliseconds. It is separate from both settings above.
