# CSIP-AUS

CSIP-AUS (Common Smart Inverter Profile Australia) uses IEEE 2030.5, also known as SEP2, to exchange controls and telemetry with an electricity distributor. Open Dynamic Export runs as a local gateway between the distributor and your inverters.

## Testing and eligibility

**As of December 2026, prospects for direct support of self-hosted Open Dynamic Export (ODE) by distribution network service providers (DNSPs) are limited.** If you are planning a new dynamic connection, confirm that your distributor accepts the exact software client and inverter models you intend to use before buying equipment. There is no confirmed date for wider acceptance of standalone ODE.

### Queensland connections

ODE completed SA Power Networks testing for single and multiple inverters in October 2024. Energex and Ergon Energy previously accepted ODE for generation under transitional arrangements. [Queensland extended the transition to 1 November 2026](https://www.csipaus.org/certification).

- **Existing sites** that signed up with ODE before the cutoff were advised they would continue receiving dynamic operating envelopes through their existing connection.
- **New applications** and earlier applications without a nominated SEP2 provider can no longer select standalone ODE. Check the [Energex and Ergon Energy provider list](https://www.ergon.com.au/__data/assets/pdf_file/0005/1097744/Dynamic-Connections-Compliant-Providers.pdf) and confirm availability with your installer.

### What CACTUS testing covers

Third-party integrators have run CSIP-AUS v1.2 tests against their own ODE-based systems using CACTUS, the Australian National University (ANU) test platform. Their feedback has helped improve how ODE handles communication outages, reconnection and changes in power limits.

The [ANU testing and certification service](https://www.csipaus.org/certification) is free. Certification under SA TS 5573:2025 requires witnessed testing. Individual test runs do not establish certification for standalone ODE or every inverter it can control. Ask an integrator which product, inverter models and control profiles their approval covers.

### Why direct support is limited

**Clean Energy Council (CEC) listing.** The [CEC lists software clients with specific inverters](https://cleanenergycouncil.org.au/industry-programs/products-program/inverters/csip-aus-inverters). Since 1 July 2026, updating existing approved inverter listings costs A$250 per application, down from A$1,000. Each application covers one inverter manufacturer and one software client manufacturer. Multiple models can share the fee if ANU submits their reports on the same day. Reports submitted on different days require separate applications.

ODE works across brands and can pass limits to other controllers over MQTT. A single listing cannot cover all those combinations. Even with free testing, a volunteer project would need access to representative equipment, coordination with manufacturers and funding for repeated applications.

**Production certificates.** [National Energy Public Key Infrastructure (NEPKI)](https://nepki.com.au/node/13) issues production credentials to approved participants. Onboarding requires an organisation to take responsibility for the client, sign agreements and manage certificates. ODE is an individually maintained open-source project with no confirmed route to onboard in its own right. An integrator can seek approval for its own product, but that approval would not extend to independent installations.

**Distributor onboarding.** A distributor may also require the provider to register with its utility server before installers can select it. Local monitoring, fixed limits, Amber and MQTT remain available without a DNSP connection. Receiving a distributor’s schedules over CSIP-AUS still requires authorised access, even if you only want to monitor limits.

## Device certificate

The steps below are for installations with an approved provider or a test environment. Generating a key or signing a certificate locally does not grant access to a distributor’s server.

1. Obtain the device certificate chain and matching private key through your provider’s provisioning process. Place them in `CONFIG_DIR` as `cert.pem` and `key.pem`, or set `SEP2_CERT_FILE` and `SEP2_KEY_FILE` to their filenames in `.env`.
2. Configure the [CSIP-AUS setpoint](/configuration/setpoints#csip-aus-dynamic-connection) with the assigned host, discovery path and any required registration details. Keep the configuration directory writable so the client can cache defaults.
3. From a Node.js checkout with dependencies installed, run `pnpm run cert:lfdi` to display the Long Form Device Identifier (LFDI). A running client also exposes `lfdi` and `sfdi` at `/api/csipAus/status`.

### Certificate tools for providers

The generation scripts use fixed paths under `./config` relative to the repository root. The running gateway needs only its device credentials. Keep manufacturer signing keys off the gateway.

- `pnpm run cert:device-request` creates `config/key.pem` and the signing request `config/cert_req.csr`. Submit only the request to the issuer.
- On an authorised signing system, `pnpm run cert:device-generate` uses the request, `config/mica_certificate.pem`, `config/mica_key.pem` and `SEP2_PEN` to produce `config/cert.pem` with the manufacturer chain appended.

## Schedules and telemetry

```mermaid
sequenceDiagram
    participant U as Utility
    participant G as Gateway
    participant C as Controller
    participant I as Inverters
    G->>U: Discover resources and register if required
    loop Poll utility
        G->>U: Request programs and controls
        U-->>G: Defaults and scheduled events
        G->>C: Current limits
    end
    loop Control cycle
        I-->>C: Generation and status
        C->>C: Combine site readings and setpoints
        C->>I: Apply commands when enabled
    end
    G->>U: Report capabilities, settings, status and telemetry
```

Programs with lower numeric primacy take priority. The gateway evaluates scheduled events separately for each control mode. Scheduled limits can ramp according to `rampTms` or `setGradW`, so the current value can differ from the target. Other [setpoints](/configuration/setpoints) can further restrict the result.

The gateway selects one `DefaultDERControl` without combining fields from different programs. When programs offering defaults tie for highest priority, it picks the first default in server order with a recognised control or ramp setting. Explicit `0` and `false` values count as configured. If all tied defaults are empty, it keeps the first one.

The CSIP-AUS specification does not clearly define whether a configured default takes precedence over an empty one at equal primacy. ODE added this tie-break solely for [CACTUS GEN-10 testing](https://github.com/bsgip/cactus-test-definitions/blob/v1.20.0/cactus_test_definitions/client/procedures/GEN-10.yaml#L35-L137). The gateway applies it whenever any server returns such a tie.

## Outages and restarts

- **While running**, the gateway keeps downloaded schedules through a communication outage. Events still expire at their scheduled time.
- **After a restart**, the gateway can restore matching cached defaults. It must fetch scheduled events again before using them.
- **Without a utility default**, the optional `fixedDefault` supplies export and import fallback values. With neither default, a power limit can be unbounded unless another setpoint supplies it.

Check **Limits** and `GET /api/csipAus/status` when troubleshooting. Compare the last successful and failed DeviceCapability and DER program polls, `controlsDataSource` (cache, server or null), program primacy and `selectedDefault`. For each mode, `current` shows the winning setpoint and `fallback` shows the default source and value. A null fallback power value means no cap. The `connected` flag tracks DeviceCapability polling and cannot confirm that an inverter applied a command.
