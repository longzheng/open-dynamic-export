import type { ResponseRequiredType } from '../../sep2/models/responseRequired.js';
import {
    defaultInverterControlValues,
    type InverterControlTypes,
    type SupportedControlTypes,
} from '../../coordinator/helpers/inverterController.js';
import {
    objectEntriesWithType,
    objectFromEntriesWithType,
} from '../../helpers/object.js';
import { coordinatorService } from './coordinatorService.js';

export type CsipAusStatus = {
    enabled: boolean;
    connected: boolean;
    lfdi: string | null;
    sfdi: string | null;
    rediscoveryPending: boolean;
    restoringDefault: boolean;
    lastDeviceCapabilityPollAt: Date | null;
    lastDeviceCapabilityPollErrorAt: Date | null;
    lastDerProgramPollAt: Date | null;
    lastDerProgramPollErrorAt: Date | null;
    controlsDataSource: 'cache' | 'server' | null;
    programs: DerProgramStatus[];
    fixedDefault: { exportLimitWatts: number; importLimitWatts: number } | null;
    limits: Record<SupportedControlTypes, LimitStatus>;
};

type DerProgramStatus = {
    mRID: string;
    description?: string;
    fsaMRID: string;
    primacy: number;
    eventCount: number;
    selectedDefault: boolean;
    defaultDerControl?: {
        mRID: string;
        description?: string;
        derControlBase: DERControlBase;
        setGradW?: number;
        setSoftGradW?: number;
    };
};

type LimitStatus = {
    /** Limit selected across all setpoints before constructing the inverter configuration. */
    current: { value: boolean | number; source: InverterControlTypes } | null;
    fallback: {
        /** Value used when no event or other setpoint supplies a limit. Null means unbounded. */
        value: boolean | number | null;
        source: 'defaultDerControl' | 'fixedDefault' | 'inverterDefault';
    };
};

export function getCsipAusStatus(): CsipAusStatus {
    const controlState = coordinatorService.getCsipAusControlState();
    const csipAusSetpoint = controlState?.setpoint;
    const status = csipAusSetpoint?.getStatus();
    const diagnostics = csipAusSetpoint?.getDiagnostics();
    const csipDefault = csipAusSetpoint?.getDefaultLimits();

    const limits = objectFromEntriesWithType(
        objectEntriesWithType(defaultInverterControlValues).map(
            ([type, appDefault]): [SupportedControlTypes, LimitStatus] => {
                const value = csipDefault?.[type];
                return [
                    type,
                    {
                        current: controlState?.activeLimits?.[type] ?? null,
                        fallback:
                            csipDefault && value !== undefined
                                ? { value, source: csipDefault.source }
                                : {
                                      value:
                                          typeof appDefault === 'boolean'
                                              ? appDefault
                                              : null,
                                      source: 'inverterDefault',
                                  },
                    },
                ];
            },
        ),
    );

    return {
        enabled: !!csipAusSetpoint,
        connected: status?.connected ?? false,
        lfdi: status?.lfdi ?? null,
        sfdi: status?.sfdi ?? null,
        rediscoveryPending: diagnostics?.rediscoveryPending ?? false,
        restoringDefault: diagnostics?.restoringDefault ?? false,
        lastDeviceCapabilityPollAt:
            diagnostics?.lastDeviceCapabilityPollAt ?? null,
        lastDeviceCapabilityPollErrorAt:
            diagnostics?.lastDeviceCapabilityPollErrorAt ?? null,
        lastDerProgramPollAt: diagnostics?.lastDerProgramPollAt ?? null,
        lastDerProgramPollErrorAt:
            diagnostics?.lastDerProgramPollErrorAt ?? null,
        controlsDataSource: diagnostics?.controlsDataSource ?? null,
        programs: diagnostics?.programs ?? [],
        fixedDefault: diagnostics?.fixedDefault ?? null,
        limits,
    };
}

export function getCsipLimitSchedule(
    type: SupportedControlTypes,
): RandomizedControlSchedule[] {
    const csipAusSetpoint = coordinatorService.getSetpoints().csipAus;

    if (!csipAusSetpoint) {
        throw new Error('CSIP-AUS setpoint is not running');
    }

    return csipAusSetpoint
        .getSchedulerByControlType()
        [type].getControlSchedules();
}

// workaround tsoa type issue with schema infer types
type RandomizedControlSchedule = ControlSchedule & {
    effectiveStartInclusive: Date;
    effectiveEndExclusive: Date;
};

type ControlSchedule = {
    startInclusive: Date;
    endExclusive: Date;
    randomizeStart: number | undefined;
    randomizeDuration: number | undefined;
    mRID: string;
    derControlBase: DERControlBase;
    responseRequired: ResponseRequiredType;
    replyToHref: string | undefined;
};

type DERControlBase = {
    opModImpLimW?: {
        value: number;
        multiplier: number;
    };
    opModExpLimW?: {
        value: number;
        multiplier: number;
    };
    opModGenLimW?: {
        value: number;
        multiplier: number;
    };
    opModLoadLimW?: {
        value: number;
        multiplier: number;
    };
    opModEnergize?: boolean;
    opModConnect?: boolean;
    rampTms?: number;
};
