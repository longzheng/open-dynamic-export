import { DerControlResponseHelper } from '../../sep2/helpers/derControlResponse.js';
import { ScheduledTask } from '../../helpers/scheduledTask.js';
import type { Logger } from 'pino';
import type {
    InverterControlLimit,
    SupportedControlTypes,
} from '../../coordinator/helpers/inverterController.js';
import type { DerSample } from '../../coordinator/helpers/derSample.js';
import type { Config } from '../../helpers/configSchema.js';
import { env } from '../../helpers/env.js';
import { writeControlLimit } from '../../helpers/influxdb.js';
import { pinoLogger } from '../../helpers/logger.js';
import { numberWithPow10 } from '../../helpers/number.js';
import { sanitizeRequestError } from '../../helpers/sanitizeRequestError.js';
import { getSep2Certificate } from '../../helpers/sep2Cert.js';
import type { SiteSample } from '../../meters/siteSample.js';
import { SEP2Client } from '../../sep2/client.js';
import {
    ControlLimitRampHelper,
    rampTmsToSeconds,
    type ControlLimitRampTarget,
} from '../../sep2/helpers/controlLimitRamp.js';
import {
    ControlSchedulerHelper,
    type RandomizedControlSchedule,
} from '../../sep2/helpers/controlScheduler.js';
import {
    DerControlsHelper,
    type DerControlsHelperChangedData,
} from '../../sep2/helpers/derControls.js';
import { sortByProgramPrimacy } from '../../sep2/helpers/derControl.js';
import { DerHelper } from '../../sep2/helpers/der.js';
import { DerListHelper } from '../../sep2/helpers/derList.js';
import { DeviceCapabilityHelper } from '../../sep2/helpers/deviceCapability.js';
import { EndDeviceListHelper } from '../../sep2/helpers/endDeviceList.js';
import {
    FunctionSetAssignmentsListHelper,
    type FunctionSetAssignmentsListData,
} from '../../sep2/helpers/functionSetAssignmentsList.js';
import { MirrorUsagePointListHelper } from '../../sep2/helpers/mirrorUsagePointList.js';
import { RampRateHelper } from '../../sep2/helpers/rampRate.js';
import { RegistrationHelper } from '../../sep2/helpers/registration.js';
import { TimeHelper } from '../../sep2/helpers/time.js';
import { objectToXml } from '../../sep2/helpers/xml.js';
import type { ActivePower } from '../../sep2/models/activePower.js';
import { generateConnectionPointResponse } from '../../sep2/models/connectionPoint.js';
import {
    generateEndDeviceResponse,
    parseEndDeviceXml,
} from '../../sep2/models/endDevice.js';
import type { EndDeviceList } from '../../sep2/models/endDeviceList.js';
import type { SetpointType } from '../setpoint.js';
import { RediscoverBackoff } from './rediscoverBackoff.js';

export type CsipAusControlSchedules = Record<
    SupportedControlTypes,
    RandomizedControlSchedule[]
>;

export type CsipAusDefaultLimits = Partial<
    Pick<InverterControlLimit, SupportedControlTypes>
> & { source: 'defaultDerControl' | 'fixedDefault' };

function getLimitWatts(control: ActivePower | undefined): number | undefined {
    return control
        ? numberWithPow10(control.value, control.multiplier)
        : undefined;
}

// how long to wait after a 403 before re-running discovery, so a burst of 403s
// from several resources collapses into a single recovery
const rediscoverDebounceMs = 5_000;
// exponential backoff bounds, in case the server will not accept us back yet
const rediscoverMinDelayMs = 5_000;
const rediscoverMaxDelayMs = 300_000;
// how long a recovery must go without another 403 before the backoff resets.
// every resource is polled as soon as discovery reaches it, so a registration
// the server still rejects shows up well within this
const rediscoverHealthyAfterMs = 300_000;

// the helpers that talk to the server's resource graph. They are rebuilt when
// discovery re-runs, while everything holding control state (schedulers,
// DerControlsHelper and ramp helpers) lives for the whole setpoint, so controls
// and their superseded state survive a recovery
type Discovery = {
    abortController: AbortController;
    deviceCapabilityHelper: DeviceCapabilityHelper;
    timeHelper: TimeHelper;
    endDeviceListHelper: EndDeviceListHelper;
    registrationHelper: RegistrationHelper;
    derListHelper: DerListHelper;
    derHelper: DerHelper;
    functionSetAssignmentsListHelper: FunctionSetAssignmentsListHelper;
    mirrorUsagePointListHelper: MirrorUsagePointListHelper;
};

export class CsipAusSetpoint implements SetpointType {
    private schedulerByControlType: {
        [T in SupportedControlTypes]: ControlSchedulerHelper<T>;
    };
    private opModExpLimWRampRateHelper: ControlLimitRampHelper;
    private opModGenLimWRampRateHelper: ControlLimitRampHelper;
    private opModImpLimWRampRateHelper: ControlLimitRampHelper;
    private opModLoadLimWRampRateHelper: ControlLimitRampHelper;
    private logger: Logger;
    private csipAusConfig: NonNullable<Config['setpoints']['csipAus']>;
    private sep2Client: SEP2Client;
    private readonly responses: DerControlResponseHelper;
    private derControlsHelper: DerControlsHelper;
    private rampRateHelper: RampRateHelper;
    // A pending rediscovery leaves the current capability status intact
    // until the debounce/backoff expires.
    private discovery: Discovery;
    private connection:
        | 'discovering'
        | 'connected'
        | 'disconnected'
        | 'stopped' = 'discovering';
    private readonly rediscovery = new ScheduledTask();
    private lastDeviceCapabilityPollAt: Date | null = null;
    private lastDeviceCapabilityPollErrorAt: Date | null = null;
    private lastDerProgramPollAt: Date | null = null;
    private lastDerProgramPollErrorAt: Date | null = null;
    private controlsDataSource: 'cache' | 'server' | null = null;
    private fsaData: FunctionSetAssignmentsListData = [];
    private rediscoverBackoff = new RediscoverBackoff({
        minDelayMs: rediscoverMinDelayMs,
        maxDelayMs: rediscoverMaxDelayMs,
        healthyAfterMs: rediscoverHealthyAfterMs,
    });

    constructor({
        csipAusConfig,
    }: {
        csipAusConfig: NonNullable<Config['setpoints']['csipAus']>;
    }) {
        this.csipAusConfig = csipAusConfig;
        this.logger = pinoLogger.child({ module: 'CsipAusSetpoint' });

        const sep2Certificate = getSep2Certificate();

        this.sep2Client = new SEP2Client({
            host: this.csipAusConfig.host,
            cert: sep2Certificate.cert,
            key: sep2Certificate.key,
            pen: env.SEP2_PEN,
        });

        this.responses = new DerControlResponseHelper(
            this.sep2Client,
            this.csipAusConfig.nmi,
        );
        this.rampRateHelper = new RampRateHelper();

        this.schedulerByControlType = {
            opModExpLimW: new ControlSchedulerHelper({
                responses: this.responses,
                controlType: 'opModExpLimW',
            }),
            opModEnergize: new ControlSchedulerHelper({
                responses: this.responses,
                controlType: 'opModEnergize',
            }),
            opModConnect: new ControlSchedulerHelper({
                responses: this.responses,
                controlType: 'opModConnect',
            }),
            opModGenLimW: new ControlSchedulerHelper({
                responses: this.responses,
                controlType: 'opModGenLimW',
            }),
            opModImpLimW: new ControlSchedulerHelper({
                responses: this.responses,
                controlType: 'opModImpLimW',
            }),
            opModLoadLimW: new ControlSchedulerHelper({
                responses: this.responses,
                controlType: 'opModLoadLimW',
            }),
        };

        this.opModExpLimWRampRateHelper = new ControlLimitRampHelper({
            rampRateHelper: this.rampRateHelper,
        });

        this.opModGenLimWRampRateHelper = new ControlLimitRampHelper({
            rampRateHelper: this.rampRateHelper,
        });

        this.opModImpLimWRampRateHelper = new ControlLimitRampHelper({
            rampRateHelper: this.rampRateHelper,
        });

        this.opModLoadLimWRampRateHelper = new ControlLimitRampHelper({
            rampRateHelper: this.rampRateHelper,
        });

        this.derControlsHelper = new DerControlsHelper({
            responses: this.responses,
        }).on('data', (data) => {
            this.logger.debug(data, 'DER controls data changed');

            this.updateSep2ControlsData(data);

            this.rampRateHelper.setDefaultDERControlRampRate(
                data.fallbackControl.type === 'default'
                    ? (data.fallbackControl.data.defaultControl.setGradW ??
                          null)
                    : null,
            );
        });

        // a 403 means the server no longer associates our certificate with our
        // EndDevice registration, so every cached href we hold is dead. Re-run
        // discovery from the device capability document.
        this.sep2Client.on('forbiddenError', (error) => {
            this.scheduleRediscover({
                reason: `${error.options.method} ${error.options.url?.toString() ?? 'unknown url'} returned 403`,
            });
        });

        this.discovery = this.createDiscovery({ loadFsaCache: true });
        this.startDiscovery(this.discovery);
    }

    private createDiscovery({
        loadFsaCache,
    }: {
        loadFsaCache: boolean;
    }): Discovery {
        const client = this.sep2Client;

        return {
            abortController: new AbortController(),
            timeHelper: new TimeHelper({ client }),
            endDeviceListHelper: new EndDeviceListHelper({ client }),
            registrationHelper: new RegistrationHelper({ client }),
            derListHelper: new DerListHelper({ client }),
            derHelper: new DerHelper({
                client,
                rampRateHelper: this.rampRateHelper,
            }),
            functionSetAssignmentsListHelper:
                new FunctionSetAssignmentsListHelper({
                    client,
                    loadCache: loadFsaCache,
                    nmi: this.csipAusConfig.nmi,
                }),
            mirrorUsagePointListHelper: new MirrorUsagePointListHelper({
                client,
            }),
            deviceCapabilityHelper: new DeviceCapabilityHelper({
                client,
                href: this.csipAusConfig.dcapUri,
            }),
        };
    }

    // attach the listeners that walk the resource graph. They only ever touch
    // this run's helpers, and each checks the run's signal first so a late
    // event or reply from a stopped run cannot restart its destroyed helpers
    // or feed stale data into the shared control state
    private startDiscovery(run: Discovery) {
        const { signal } = run.abortController;
        // read through a function: TypeScript keeps a narrowed signal.aborted
        // across an await, but the run can be stopped while we wait
        const isStopped = () => signal.aborted;

        let deviceRevision = 0;
        let registrationHref: string | undefined;
        const confirmRegistration = () => {
            if (!isStopped() && this.rediscovery.phase === 'idle') {
                this.responses.setRegistered(true);
            }
        };
        run.registrationHelper.on('data', (_registration, href) => {
            if (href === registrationHref) confirmRegistration();
        });

        run.endDeviceListHelper.on('data', (endDeviceList) => {
            if (isStopped()) {
                return;
            }

            const revision = ++deviceRevision;
            registrationHref = undefined;
            void (async () => {
                this.logger.debug(
                    { endDeviceList },
                    'Received SEP2 end device list',
                );

                const endDevice = await this.getOrCreateEndDevice({
                    endDeviceList,
                    signal,
                });

                if (isStopped() || revision !== deviceRevision) {
                    return;
                }

                if (endDevice.enabled !== true) {
                    throw new Error('End device is not enabled');
                }

                // A newly created EndDevice is fetched from the POST Location.
                // Some servers return only the short identifier there.
                const matchesDevice = endDevice.lFDI
                    ? endDevice.lFDI.toUpperCase() === this.sep2Client.lfdi
                    : endDevice.sFDI === this.sep2Client.sfdi;
                if (!matchesDevice) {
                    throw new Error(
                        'End device does not match the client certificate',
                    );
                }

                run.mirrorUsagePointListHelper.updateEndDevice({
                    endDevice,
                });

                if (endDevice.derListLink) {
                    run.derListHelper.updateHref({
                        href: endDevice.derListLink.href,
                    });
                }

                if (endDevice.functionSetAssignmentsListLink) {
                    run.functionSetAssignmentsListHelper.updateHref({
                        href: endDevice.functionSetAssignmentsListLink.href,
                    });
                }

                if (endDevice.connectionPointLink?.href) {
                    await this.putConnectionPointId({
                        connectionPointHref: endDevice.connectionPointLink.href,
                        signal,
                    });

                    if (isStopped() || revision !== deviceRevision) {
                        return;
                    }
                }

                registrationHref = endDevice.registrationLink?.href;
                if (registrationHref) {
                    run.registrationHelper.updateHref({
                        href: registrationHref,
                    });
                } else {
                    confirmRegistration();
                }
            })().catch((error: unknown) => {
                // a request cancelled by stopping the run is expected
                if (isStopped()) {
                    return;
                }

                // never let a discovery failure become an unhandled rejection,
                // which would take down the process
                this.logger.error(
                    sanitizeRequestError(error),
                    'Failed to handle SEP2 end device list',
                );
            });
        });

        run.derListHelper.on('data', (derList) => {
            if (isStopped()) {
                return;
            }

            this.logger.debug({ derList }, 'Received SEP2 end device DER list');

            if (derList.ders.length !== 1) {
                this.logger.error(
                    { dersCount: derList.ders.length },
                    'DERS list length is not 1, ignoring DER list',
                );

                return;
            }

            const der = derList.ders.at(0)!;

            run.derHelper.configureDer({
                der,
                pollRate: derList.pollRate,
            });
        });

        run.functionSetAssignmentsListHelper.on('events', (data) => {
            if (!isStopped()) this.derControlsHelper.updateEvents(data);
        });

        run.functionSetAssignmentsListHelper.on(
            'data',
            (functionSetAssignmentsList) => {
                if (isStopped()) {
                    return;
                }

                this.logger.debug(
                    { functionSetAssignmentsList },
                    'Received SEP2 function set assignments list',
                );

                this.fsaData = functionSetAssignmentsList;
                this.controlsDataSource =
                    run.functionSetAssignmentsListHelper.defaultDataSource;
                this.derControlsHelper.updateFsaData(
                    functionSetAssignmentsList,
                );
            },
        );

        run.functionSetAssignmentsListHelper.on('derProgramPoll', (result) => {
            if (isStopped()) return;
            if (result === 'success') {
                this.lastDerProgramPollAt = new Date();
            } else {
                this.lastDerProgramPollErrorAt = new Date();
            }
        });

        this.logger.info('Discovering SEP2');

        run.deviceCapabilityHelper
            .on('data', (deviceCapability) => {
                if (isStopped()) {
                    return;
                }

                this.lastDeviceCapabilityPollAt = new Date();
                this.setConnection('connected');

                this.logger.debug(
                    { deviceCapability },
                    'Received SEP2 device capability',
                );

                run.timeHelper.updateHref({
                    href: deviceCapability.timeLink.href,
                });

                run.endDeviceListHelper.updateHref({
                    href: deviceCapability.endDeviceListLink.href,
                });

                run.mirrorUsagePointListHelper.updateHref({
                    href: deviceCapability.mirrorUsagePointListLink.href,
                });
            })
            .on('pollError', () => {
                if (isStopped()) {
                    return;
                }

                this.lastDeviceCapabilityPollErrorAt = new Date();
                this.setConnection('disconnected');
            });
    }

    private stopDiscovery(run: Discovery) {
        run.abortController.abort();

        run.deviceCapabilityHelper.destroy();
        run.timeHelper.destroy();
        run.endDeviceListHelper.destroy();
        run.registrationHelper.destroy();
        run.derListHelper.destroy();
        run.derHelper.destroy();
        run.functionSetAssignmentsListHelper.destroy();
        run.mirrorUsagePointListHelper.destroy();
    }

    private restartDiscovery() {
        this.setConnection('discovering');
        // A 403 during cold startup must not skip the outstanding default
        // lookup. After startup preserve in-memory controls across retries.
        const loadFsaCache = this.restoringDefault;
        this.stopDiscovery(this.discovery);
        this.discovery = this.createDiscovery({ loadFsaCache });
        this.startDiscovery(this.discovery);
    }

    private scheduleRediscover({ reason }: { reason: string }) {
        if (this.rediscovery.phase !== 'idle') {
            return;
        }

        const delayMs = Math.max(
            this.rediscoverBackoff.getDelayMs(),
            rediscoverDebounceMs,
        );

        this.logger.warn(
            { reason, delayMs },
            'SEP2 server returned 403 Forbidden, scheduling SEP2 re-discovery',
        );

        this.responses.setRegistered(false);
        this.rediscovery.schedule(() => {
            // back off in case the server is not ready to register us again
            this.rediscoverBackoff.onRediscover();

            this.logger.info('Re-running SEP2 discovery');

            this.restartDiscovery();
        }, delayMs);
    }

    getSchedulerByControlType() {
        return this.schedulerByControlType;
    }

    getControlSchedules(): CsipAusControlSchedules {
        return {
            opModExpLimW:
                this.schedulerByControlType.opModExpLimW.getControlSchedules(),
            opModGenLimW:
                this.schedulerByControlType.opModGenLimW.getControlSchedules(),
            opModImpLimW:
                this.schedulerByControlType.opModImpLimW.getControlSchedules(),
            opModLoadLimW:
                this.schedulerByControlType.opModLoadLimW.getControlSchedules(),
            opModEnergize:
                this.schedulerByControlType.opModEnergize.getControlSchedules(),
            opModConnect:
                this.schedulerByControlType.opModConnect.getControlSchedules(),
        };
    }

    getSetGradW(): number {
        return this.rampRateHelper.getDerSettingsSetGradW();
    }

    getDefaultLimits(): CsipAusDefaultLimits | null {
        const schedulers = this.schedulerByControlType;
        const exportFallback =
            schedulers.opModExpLimW.getFallbackControlBaseValue();

        if (exportFallback.type === 'none') {
            const fixedDefault = this.csipAusConfig.fixedDefault;
            return fixedDefault
                ? {
                      source: 'fixedDefault',
                      opModExpLimW: fixedDefault.exportLimitWatts,
                      opModImpLimW: fixedDefault.importLimitWatts,
                  }
                : null;
        }

        return {
            source: 'defaultDerControl',
            opModExpLimW: getLimitWatts(exportFallback.control),
            opModGenLimW: getLimitWatts(
                schedulers.opModGenLimW.getFallbackControlBaseValue().control,
            ),
            opModImpLimW: getLimitWatts(
                schedulers.opModImpLimW.getFallbackControlBaseValue().control,
            ),
            opModLoadLimW: getLimitWatts(
                schedulers.opModLoadLimW.getFallbackControlBaseValue().control,
            ),
            opModEnergize:
                schedulers.opModEnergize.getFallbackControlBaseValue().control,
            opModConnect:
                schedulers.opModConnect.getFallbackControlBaseValue().control,
        };
    }

    get restoringDefault() {
        return this.discovery.functionSetAssignmentsListHelper.restoringDefault;
    }

    getStatus() {
        return {
            connected: this.connection === 'connected',
            lfdi: this.sep2Client.lfdi,
            sfdi: this.sep2Client.sfdi,
        };
    }

    getDiagnostics() {
        const selectedDefaultControl =
            this.derControlsHelper.selectedDefaultControl;
        const programs = this.fsaData
            .flatMap(({ functionSetAssignments, derProgramList }) =>
                (derProgramList ?? []).map(
                    ({ program, defaultDerControl, derControls }) => ({
                        program,
                        fsaMRID: functionSetAssignments.mRID,
                        defaultDerControl,
                        selectedDefault:
                            selectedDefaultControl?.program === program &&
                            selectedDefaultControl.fsa ===
                                functionSetAssignments,
                        eventCount: derControls?.length ?? 0,
                    }),
                ),
            )
            .sort(sortByProgramPrimacy);

        return {
            rediscoveryPending: this.rediscovery.phase === 'waiting',
            lastDeviceCapabilityPollAt: this.lastDeviceCapabilityPollAt,
            lastDeviceCapabilityPollErrorAt:
                this.lastDeviceCapabilityPollErrorAt,
            lastDerProgramPollAt: this.lastDerProgramPollAt,
            lastDerProgramPollErrorAt: this.lastDerProgramPollErrorAt,
            controlsDataSource: this.controlsDataSource,
            programs: programs.map(({ program, ...details }) => ({
                mRID: program.mRID,
                description: program.description,
                primacy: program.primacy,
                ...details,
            })),
            restoringDefault: this.restoringDefault,
            fixedDefault: this.csipAusConfig.fixedDefault ?? null,
        };
    }

    updateSep2ControlsData(data: DerControlsHelperChangedData) {
        if (this.connection === 'stopped') return;
        for (const scheduler of Object.values(this.schedulerByControlType)) {
            scheduler.updateControlsData(data);
        }
    }

    onDerSample(derSample: DerSample) {
        if (this.connection === 'stopped') return;
        this.rampRateHelper.onDerSample(derSample);
        this.discovery.derHelper.onDerSample(derSample);
        this.discovery.mirrorUsagePointListHelper.addDerSample(derSample);
    }

    onSiteSample(siteSample: SiteSample) {
        if (this.connection === 'stopped') return;
        this.discovery.mirrorUsagePointListHelper.addSiteSample(siteSample);
    }

    getInverterControlLimit(): InverterControlLimit {
        const opModExpLimW =
            this.schedulerByControlType.opModExpLimW.getActiveScheduleDerControlBaseValue();

        this.opModExpLimWRampRateHelper.updateTarget(
            ((): ControlLimitRampTarget => {
                switch (opModExpLimW.type) {
                    case 'active':
                    case 'default': {
                        return {
                            type: opModExpLimW.type,
                            value: getLimitWatts(opModExpLimW.control),
                            rampTimeSeconds: rampTmsToSeconds(
                                opModExpLimW.rampTms,
                            ),
                        };
                    }
                    case 'none':
                        return {
                            type: 'none',
                            value: this.csipAusConfig.fixedDefault
                                ?.exportLimitWatts,
                        };
                }
            })(),
        );

        const opModGenLimW =
            this.schedulerByControlType.opModGenLimW.getActiveScheduleDerControlBaseValue();

        this.opModGenLimWRampRateHelper.updateTarget(
            ((): ControlLimitRampTarget => {
                switch (opModGenLimW.type) {
                    case 'active':
                    case 'default': {
                        return {
                            type: opModGenLimW.type,
                            value: getLimitWatts(opModGenLimW.control),
                            rampTimeSeconds: rampTmsToSeconds(
                                opModGenLimW.rampTms,
                            ),
                        };
                    }
                    case 'none':
                        return { type: 'none', value: undefined };
                }
            })(),
        );

        const opModImpLimW =
            this.schedulerByControlType.opModImpLimW.getActiveScheduleDerControlBaseValue();

        this.opModImpLimWRampRateHelper.updateTarget(
            ((): ControlLimitRampTarget => {
                switch (opModImpLimW.type) {
                    case 'active':
                    case 'default': {
                        return {
                            type: opModImpLimW.type,
                            value: getLimitWatts(opModImpLimW.control),
                            rampTimeSeconds: rampTmsToSeconds(
                                opModImpLimW.rampTms,
                            ),
                        };
                    }
                    case 'none':
                        return {
                            type: 'none',
                            value: this.csipAusConfig.fixedDefault
                                ?.importLimitWatts,
                        };
                }
            })(),
        );

        const opModLoadLimW =
            this.schedulerByControlType.opModLoadLimW.getActiveScheduleDerControlBaseValue();

        this.opModLoadLimWRampRateHelper.updateTarget(
            ((): ControlLimitRampTarget => {
                switch (opModLoadLimW.type) {
                    case 'active':
                    case 'default': {
                        return {
                            type: opModLoadLimW.type,
                            value: getLimitWatts(opModLoadLimW.control),
                            rampTimeSeconds: rampTmsToSeconds(
                                opModLoadLimW.rampTms,
                            ),
                        };
                    }
                    case 'none':
                        return { type: 'none', value: undefined };
                }
            })(),
        );

        const limit: InverterControlLimit = {
            source: 'csipAus',
            opModExpLimW: this.opModExpLimWRampRateHelper.getRampedValue(),
            opModGenLimW: this.opModGenLimWRampRateHelper.getRampedValue(),
            opModEnergize:
                this.schedulerByControlType.opModEnergize.getActiveScheduleDerControlBaseValue()
                    .control,
            opModConnect:
                this.schedulerByControlType.opModConnect.getActiveScheduleDerControlBaseValue()
                    .control,
            opModImpLimW: this.opModImpLimWRampRateHelper.getRampedValue(),
            opModLoadLimW: this.opModLoadLimWRampRateHelper.getRampedValue(),
        };

        writeControlLimit({ limit });

        return limit;
    }

    private async getOrCreateEndDevice({
        endDeviceList,
        signal,
    }: {
        endDeviceList: EndDeviceList;
        signal: AbortSignal;
    }) {
        // as a direct client, we expect only one end device that matches the LFDI of our certificate
        const endDevice = endDeviceList.endDevices.find(
            (endDevice) =>
                // LFDI should always be uppercase but in case the server returns lowercase
                endDevice.lFDI?.toUpperCase() === this.sep2Client.lfdi &&
                endDevice.enabled === true,
        );

        if (endDevice) {
            return endDevice;
        }

        const endDeviceListHref = endDeviceList.href;
        if (!endDeviceListHref) {
            throw new Error('Missing endDeviceList href');
        }

        return this.postEndDevice({
            endDeviceListHref,
            signal,
        });
    }

    private async postEndDevice({
        endDeviceListHref,
        signal,
    }: {
        endDeviceListHref: string;
        signal: AbortSignal;
    }) {
        const data = generateEndDeviceResponse({
            lFDI: this.sep2Client.lfdi,
            sFDI: this.sep2Client.sfdi,
            changedTime: new Date(),
            enabled: true,
        });
        const xml = objectToXml(data);

        // if stopping the run cancels this, the server may still have created
        // the EndDevice. The next discovery then finds it in the EndDeviceList.
        const response = await this.sep2Client.post(endDeviceListHref, xml, {
            signal,
        });

        const locationHeader = response.headers.location;

        if (!locationHeader) {
            throw new Error('Missing location header');
        }

        return parseEndDeviceXml(
            await this.sep2Client.get(locationHeader, {
                signal,
            }),
        );
    }

    private async putConnectionPointId({
        connectionPointHref,
        signal,
    }: {
        connectionPointHref: string;
        signal: AbortSignal;
    }) {
        const nmi = this.csipAusConfig.nmi;

        if (!nmi) {
            throw new Error(
                'Missing NMI for CSIP-AUS ConnectionPoint in-band registration',
            );
        }

        const data = generateConnectionPointResponse({
            connectionPointId: nmi,
        });
        const xml = objectToXml(data);

        await this.sep2Client.put(connectionPointHref, xml, { signal });
    }

    destroy(): void {
        if (this.connection === 'stopped') return;
        this.logger.info('Destroying CSIP-AUS setpoint');
        this.connection = 'stopped';
        this.rediscovery.stop();
        this.sep2Client.removeAllListeners();
        this.stopDiscovery(this.discovery);
        this.responses.destroy();
        this.derControlsHelper.destroy();
    }

    private setConnection(next: 'discovering' | 'connected' | 'disconnected') {
        if (this.connection === 'stopped') return;
        const wasConnected = this.connection === 'connected';
        this.connection = next;
        const connected = next === 'connected';
        if (wasConnected === connected) return;
        this.logger.info({ connected }, 'CSIP-AUS connected state changed');
    }
}
