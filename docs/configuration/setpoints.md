# Setpoints

A setpoint supplies one or more limits. Combine sources under the same `setpoints` key. For example, a fixed cap of 5,000 W and an MQTT cap of 2,000 W give a 2,000 W export limit. When MQTT clears its cap, the fixed cap remains.

The supported keys under `setpoints` are `fixed`, `csipAus`, `mqtt` and `negativeFeedIn`. Unknown keys here prevent startup so a limit cannot be silently dropped.

[[toc]]

## Control modes

The controller selects the lowest number or `false` for each mode independently. With no applicable limit, connection and energisation default to true and power is uncapped by that mode. The optional [battery charge buffer](/configuration/battery) can then raise the export cap.

| MQTT and API field | Meaning                    | Fixed configuration field |
| ------------------ | -------------------------- | ------------------------- |
| `opModConnect`     | Grid connection            | `connect`                 |
| `opModEnergize`    | Energisation               | `connect`                 |
| `opModExpLimW`     | Site export in watts       | `exportLimitWatts`        |
| `opModGenLimW`     | Generation in watts        | `generationLimitWatts`    |
| `opModImpLimW`     | Site import in watts       | `importLimitWatts`        |
| `opModLoadLimW`    | Controllable load in watts | `loadLimitWatts`          |

Import and load limits appear in the API and MQTT output. The inverter controller does not enforce them by controlling battery charging or site loads.

## Fixed limit

For zero export, set `exportLimitWatts` to 0. The inverter can still supply local demand. A generation limit caps output regardless of demand. All fixed fields are optional and power limits must be non-negative.

```json
{
    "setpoints": {
        "fixed": { "exportLimitWatts": 0, "generationLimitWatts": 5000 }
    }
}
```

## CSIP-AUS dynamic connection

Obtain a [device certificate and connection details](/csip-aus/) from your provider. Replace the example server, DeviceCapability path and fallback values. Include `nmi` (10 or 11 characters) only when required for in-band registration.

```json
{
    "setpoints": {
        "csipAus": {
            "host": "https://utility.example",
            "dcapUri": "/dcap",
            "nmi": "1234567890",
            "fixedDefault": {
                "exportLimitWatts": 1500,
                "importLimitWatts": 5000
            }
        }
    }
}
```

Use `fixedDefault` only for agreed fallback values. If supplied, both limits are required. A selected utility default takes precedence over this object. Use a separate `fixed` setpoint for a cap that should also apply during scheduled events.

### Control response delivery

Keep `CONFIG_DIR` writable and persistent across restarts. Before sending a requested control response, the client saves it in `cache_derControlResponses_<scope>.json`. Each combination of server, device certificate and NMI has its own file. If the file cannot be written, the client logs a warning and still attempts delivery.

On restart, the client loads the cache immediately to prevent duplicates. Replay waits for discovery to find or create a matching, enabled EndDevice, complete any required connection point update and successfully read the Registration resource if advertised. A 403 pauses pending replay until rediscovery confirms registration again. The original deadlines continue to run while the client waits.

The client retries pending responses using the original timestamp and reply address. If the server returns HTTP 403, the client waits for a different `replyTo` address for the same control and keeps the original deadline. Invalid entries are skipped individually. Restoring responses does not reactivate scheduled controls. If the server accepted a response just before a crash, it may receive a duplicate.

The client attempts delivery immediately. It retries transient failures with exponential backoff and jitter for up to five minutes from the status change. For `EventStarted`, the retry window ends at the effective event end, following Energex guidance. A restart preserves the next retry time, including any server-specified `Retry-After` delay, and does not extend either window. The client remembers the last 1,000 successful, expired or permanently failed responses across restarts so repeated polls cannot start a fresh retry window for those responses.

## MQTT

Subscribe to a dedicated input topic. Add `username` and `password` if required. Use a different topic for [publishing results](/configuration/publish).

```json
{
    "setpoints": {
        "mqtt": { "host": "mqtt://192.168.1.123", "topic": "setpoints" }
    }
}
```

Publish a JSON object using any combination of the six fields above. Use booleans for connection and energisation and numbers for watts.

```json
{
    "opModConnect": true,
    "opModEnergize": true,
    "opModExpLimW": 0,
    "opModGenLimW": 5000,
    "opModImpLimW": 3000,
    "opModLoadLimW": 3500
}
```

Each valid message replaces the previous one. Send `{}` to clear all MQTT limits. Invalid JSON, validation failures and broker reconnects leave the last valid message in effect. There is no automatic expiry.

## Negative feed-in

Amber sets zero export when the current feed-in interval costs you money (positive `perKwh` in the Amber API). If no interval covers the current time, this source supplies no cap. Omit `siteId` only if the account has exactly one active site.

```json
{
    "setpoints": {
        "negativeFeedIn": {
            "type": "amber",
            "apiKey": "YOUR_AMBER_API_KEY",
            "siteId": "YOUR_SITE_ID"
        }
    }
}
```
