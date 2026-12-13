# Battery

Some batteries start charging only when they detect surplus solar power. A zero or very low export limit can prevent that surplus from appearing.

## Charge buffer

The optional `battery` section sets a floor on an active export limit. Omit the section to leave the selected limit unchanged.

```json
{
    "battery": { "chargeBufferWatts": 100 }
}
```

With this setting, a 0 W or 50 W export limit becomes 100 W and the active source becomes `batteryChargeBuffer`. A 500 W limit stays at 500 W. If there is no export limit, the buffer creates none. Generation and disconnect constraints still apply.

> [!WARNING]
> The buffer can override a fixed, Amber, MQTT or utility export cap even when the battery is full. Leave it out if this could exceed your connection agreement or if you require zero export.

Open Dynamic Export does not command the battery or check its state of charge before applying the buffer. Use a [site meter](/configuration/meter) at the grid connection so charging and discharging are included in measured grid flow.
