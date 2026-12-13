# Runtime state machines

Start with the owner of the transition. Paths below are relative to [src](src). The API, MQTT messages and configuration schemas are boundary formats. Internal states only appear there when the existing contract exposes them.

## Execution and cancellation

[ScheduledTask](src/helpers/scheduledTask.ts) owns one timer. Each independent loop has its own instance.

| Event              | From                   | To      | Effect                                                        |
| ------------------ | ---------------------- | ------- | ------------------------------------------------------------- |
| `begin()`          | idle, waiting, running | running | Cancel the tick and invalidate any earlier run                |
| `schedule(fn, ms)` | idle, waiting, running | waiting | Replace the pending tick and invalidate the run               |
| Timer fires        | waiting                | idle    | Call the owner, which may begin work or schedule another tick |
| `stop()`           | any live phase         | stopped | Clear the tick, mark stopped, then abort                      |
| Any event          | stopped                | stopped | Ignore it                                                     |

A run guard identifies one attempt. Check it after an await or synchronous event that can refresh or destroy the owner. Superseding a run suppresses its result. It does not undo an I/O operation already issued. The abort signal belongs to the lifetime of the task. A coordinator restart constructs new tasks.

- [Inverter](src/inverter/inverterDataPollerBase.ts) and [meter](src/meters/siteSamplePollerBase.ts) polls subtract elapsed time from the interval. [Retry](src/helpers/withRetry.ts) checks cancellation before another attempt. Meter failure retains the last sample. Inverters publish a success or failure result.
- [Control](src/coordinator/helpers/inverterController.ts) recomputes limits every second and applies commands on a separate configured interval. Both subtract elapsed time. [SEP2 polls](src/sep2/helpers/pollableResource.ts) instead wait after completion, retaining the last poll rate on error.
- DER status re-arms before sending. Mirror reporting targets the next UTC interval. Amber waits five minutes after each attempt. Keep those policies in their owners.

## Coordinator and user-visible data

| Owner                                                                                                            | States and events                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [CoordinatorService](src/server/services/coordinatorService.ts)                                                  | Construction starts the coordinator. Only stopped can start and only running can stop. Duplicate commands throw. A failed start leaves the service stopped. The running state owns the coordinator.                                                    |
| [Aggregation](src/coordinator/helpers/inverterSample.ts) and [availability](src/helpers/inverterAvailability.ts) | Wait for one result per inverter. Each subsequent result derives complete, partial or offline from successes. Only successful readings contribute to totals. The dashboard uses the same rule once a DER sample exists.                                |
| [InverterController](src/coordinator/helpers/inverterController.ts)                                              | Wait for restored limits. Disconnect takes priority over deenergize. Both work without samples. Power regulation requires recent site and DER data. A resolved callback advances the ramp baseline.                                                    |
| [MQTT subscription](src/connections/mqttSubscription.ts)                                                         | Waiting → received on valid JSON and schema. Reconnect resubscribes. Invalid messages leave the previous value unchanged. Stop ignores late callbacks. Site readings retain observation time separately from the periodic sample time.                 |
| [Publish](src/coordinator/helpers/publish.ts)                                                                    | Disabled or publishing at construction. Only a publishing instance owns the client and last meter payload. Identical meter messages are suppressed. Shutdown enters stopped.                                                                           |
| [Amber](src/setpoints/negativeFeedIn/amber/index.ts)                                                             | Discovering → selected on one active site, or start selected with a configured ID. Retry failures in the current phase. Keep valid forecast intervals. Only a positive feed-in cost requests zero export. Missing prices supply no Amber constraint.   |
| [Query views](src/ui/queryState.ts)                                                                              | Loading → ready or unavailable. A failed or paused refresh with cached data is stale. A successful refresh restores ready. Empty history is distinct from a failed request. A disconnected response with both IDs null means CSIP-AUS is unconfigured. |
| [Charts](src/ui/components/useChartRef.ts)                                                                       | Mount creates a chart when a canvas exists. Updates reuse it. Unmount destroys it and clears the reference.                                                                                                                                            |

## CSIP-AUS and SEP2

| Owner                                                                                        | States and events                                                                                                                                                                                                                                                       |
| -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Discovery](src/setpoints/csipAus/index.ts)                                                  | Discovering → connected on device capability data, disconnected on poll error. A 403 queues one restart. Restart aborts the old graph, preserves controls and retries any pending initial disk lookup. Stop cancels the queue and removes listeners.                    |
| [Backoff](src/setpoints/csipAus/rediscoverBackoff.ts)                                        | Healthy → recovering on restart. Repeated losses double the delay up to the cap. Check the healthy interval at loss of scope, before waiting.                                                                                                                           |
| [ResourceLink](src/sep2/helpers/resourceLink.ts)                                             | Unbound → bound on first href. Same href retains the poller. A changed href retires the old binding before creating a replacement. Stopped is terminal. Used for time, registration, end devices, DERs, programs, assignments and mirror usage points.                  |
| [Assignments](src/sep2/helpers/functionSetAssignmentsList.ts)                                | Restoring → cached or unavailable. A complete live snapshot outranks disk. A new or relocated program link stays pending until its children resolve. Removal stops the child. Stopped ignores late deliveries.                                                          |
| [Event ingestion](src/sep2/helpers/derControls.ts)                                           | Scheduled and active events are retained. Explicit cancellation or supersession removes them. Omission alone does not cancel an unexpired event. [Responses](src/sep2/helpers/derControlResponse.ts) deduplicate attempted acknowledgements by client, mRID and status. |
| [Control scheduler](src/sep2/helpers/controlScheduler.ts)                                    | Each control type independently selects fallback or active over a start-inclusive, end-exclusive interval. Same mRID preserves the active schedule. Leaving at or after the end completes it. Early exit aborts it. Entering a different event sends started.           |
| [Ramp target](src/sep2/helpers/controlLimitRamp.ts) and [rate](src/sep2/helpers/rampRate.ts) | Existing none, default and active targets use the previous sample and a deadline or rate. Unset, unlimited and limited rates differ. An unchanged target must not reset the deadline.                                                                                   |
| [Control responses](src/sep2/helpers/derControlResponse.ts)                                  | Schedulers share a queue per server, device and NMI. Save before POST and backoff. Stop keeps accepted writes and cancels delivery. Restart respects the saved retry time and deadline. Success, expiry and final failure enter bounded history by mRID and status.     |
| [DER reports](src/sep2/helpers/derReport.ts)                                                 | Each of capability, settings and status tracks unsent → sending → sent. A current failure returns to unsent for retry. Older completions cannot clear newer data.                                                                                                       |
| [Mirror usage points](src/sep2/helpers/mirrorUsagePointBase.ts)                              | None → initializing when both device and list are known → ready on creation. Failure returns to none. Failed readings are buffered for retry. Stop prevents late initialization or a new tick.                                                                          |

### Cold startup and utility outages

- Wait for the initial default lookup or a complete live result before computing the first command. A missing or invalid file leaves the existing fixed-default and unmanaged policies in effect.
- [Default snapshots](src/sep2/helpers/functionSetAssignmentsList.ts) contain program primacy and defaults. A matching legacy LFDI can restore defaults on upgrade. New snapshots also check the utility host and configured NMI. The schema discards old events before the scheduler sees them.
- Pending programs and a linked default returning no content leave the last default intact. Fresh events still reach [the scheduler](src/sep2/helpers/derControls.ts). A complete list can replace or explicitly withdraw defaults. [File writes](src/helpers/fileCache.ts) run in order and replace the file by rename.
- A running gateway retains scheduled events through communication loss and 403 recovery. A cold start must fetch events again before scheduling or acknowledging them.

## Existing state and derived decisions

- [Modbus](src/connections/modbus/connection/base.ts) already shares the connecting promise between disconnected and connected. The connection pool is keyed by endpoint. Closing a shared connection permits a later reconnect.
- [SunSpec discovery](src/connections/sunspec/connection/base.ts) already tracks notCached, caching and cached. [Powerwall authentication](src/connections/powerwall2/client.ts) tracks none, fetching and cached, with one refresh on an unauthorized request.
- Device model caches, including the five-second SunSpec status cache, store observations. SMA waits for its first control model. Meter location, fixed limits, tariff windows, battery adjustment and limit selection derive decisions from inputs. Preserve their existing guards and avoid a second mutable copy of the decision.
- MQTT transport reconnects, HTTP retry scheduling, query fetching and route navigation are owned by their libraries. The app owns the data and lifecycle transitions above.

## Verification

Run `pnpm test --run scheduledTask resourceLink pollableResource functionSetAssignmentsList fileCache coordinatorService controlScheduler derReport csipAus lifecycle queryState inverterAvailability mqttSubscription` for focused coverage. Run `pnpm run lint`, `pnpm run build`, `pnpm exec tsc -p tsconfig.ui.json` and `pnpm test --run` for the full checks. Use fake clocks and deferred promises to exercise duplicate events, exact time boundaries, failure recovery and completion after shutdown.
