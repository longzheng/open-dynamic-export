# CSIP-AUS

[CSIP-AUS (Common Smart Inverter Profile Australia)](https://arena.gov.au/assets/2021/09/common-smart-inverter-profile-australia.pdf) is an electricity network communications standard.

It is based on the [IEEE 2030.5](https://standards.ieee.org/ieee/2030.5/5897/) standard and is used by Australian electricity utilities/DNSPs (Distributed Network Service Providers) to dyamically control site import and exports for dynamic/flexible connections. It is also referenced as SEP2 (Smart Energy Profile 2).

The project implements a CSIP-AUS compatible gateway client that interacts with the utility CSIP-AUS server. The initial implementation focuses on the [SA Power Networks requirements](https://www.talkingpower.com.au/71619/widgets/376925/documents/239205) and [Energy Queensland requirements](https://www.energex.com.au/__data/assets/pdf_file/0007/1072618/SEP2-Client-Handbook-13436740.pdf).

```mermaid
sequenceDiagram
    participant U as Utility<br>(CSIP-AUS server)
    participant SC as CSIP-AUS client
    participant C as Coordinator
    participant D as DER

    loop
    SC->>U: Discovery
    U->>SC: Devices, programs, DER controls
    SC->>U: Acknowledge DER controls
    end

    SC->>C: Control schedules<br> and limits

    loop
    D->>C: Metrics
    Note over C: Get current schedule<br>Calculate target power level<br>to meet limits
    C->>D: Inverter controls
       end

    loop
    SC->>U: Send DER status/capability/settings
    SC->>U: Send site and DER telemetry
    end

    box rgb(50,50,50) open-dynamic-export
    participant SC
    participant C
    end
```

## Testing and certification

The CSIP-AUS client was tested and certified by the [South Australia Power Network (SAPN)](https://www.talkingpower.com.au/techproviders) for single and multi-inverter configurations in October 2024.

Unfortunately due to different regional requirements, some DNSPs also require CSIP-AUS clients to be listed by the Clean Energy Council. Even though Clean Energy Council accepts SAPN testing certificates, the listing fee is $1,000 per device OEM which is cost prohibitive for open source projects.

| State | Utility                                             | Certification              | Tested             | Approved use                                                                                                                                                                                     |
| ----- | --------------------------------------------------- | -------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SA    | South Australia Power Network                       | Accepts SAPN certification | :white_check_mark: | :x: Requires CEC listing                                                                                                                                                                         |
| QLD   | Energex<br>Ergon Energy                             | Accepts SAPN certification | :white_check_mark: | :white_check_mark: Does not require CEC listing, [separate complaint providers list](https://www.energex.com.au/__data/assets/pdf_file/0005/1097744/Dynamic-Connections-Compliant-Providers.pdf) |
| VIC   | CitiPower<br>PowerCor<br>United<br>Jemena<br>Ausnet | ?                          | :x:                | :x: Requires CEC listing                                                                                                                                                                         |

## Device certificate

CSIP-AUS uses PKI certificates to authenticate the connection/site/device to the utility's server.

As a direct gateway client, the client requires a device certificate and manufacturer certificate to authenticate with the utility server. The device certificate is signed by the manufacturer certificate, and the manufacturer certificate is signed by the utility's root certificate.

### Energex/Ergon Energy

The client has been listed as a [compliant provider for Energex/Ergon Energy](https://www.energex.com.au/__data/assets/pdf_file/0005/1097744/Dynamic-Connections-Compliant-Providers.pdf).

A free device certificate for Energex/Ergon Energy (Queensland) can be obtained by contacting support@opendynamicexport.com

## Telemetry during outages

The gateway saves completed site and DER meter readings in separate `cache_mirrorReadings_*.json` files under `CONFIG_DIR` before posting them. Keep this directory writable and persistent across restarts. If a write fails, the gateway continues reporting from memory and retries the write at the next tick, even if no new samples arrive.

Each queue holds up to 1,000 individual readings. One reporting interval can produce several readings. When full, the queue drops the oldest readings first. The gateway records each reporting interval even while an earlier request is in flight. A single sender retries pending readings oldest first, using their original measurement periods. This follows the [CSIP-AUS v1.2 Explainer, section 8.3](https://bsgip.com/wp-content/uploads/2025/05/CSIP-AUS-v1.2-explainer-May-2025-release.pdf#page=37).

If the utility rejects an individual reading with HTTP 400 or 422, the gateway logs the rejection, discards that reading and continues. Other failures leave the reading queued for retry.

Collection starts before utility discovery. The gateway restores the last reporting interval and pending readings for the same utility host, NMI, device and usage point. Without a saved rate it uses five-minute intervals until the utility supplies a rate.

After a cache read error, the gateway holds new readings in memory and retries the read. After two consecutive failures it sends from memory without overwriting the unread file. Older readings can therefore arrive after newer ones. When storage recovers, the gateway puts the saved backlog ahead of any readings still waiting in memory.

A shutdown during a batch can cause some accepted readings to be sent again. Raw samples from an unfinished interval remain in memory.
