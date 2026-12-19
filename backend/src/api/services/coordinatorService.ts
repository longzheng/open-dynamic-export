import type { DERTyp } from '../../connections/sunspec/models/nameplate.js';
import type {
    ActiveInverterControlLimit,
    InverterConfiguration,
    InverterControlLimit,
} from '../../coordinator/helpers/inverterController.js';
import type { Coordinator } from '../../coordinator/index.js';
import { createCoordinator } from '../../coordinator/index.js';
import {
    inverterAvailability,
    type InverterAvailability,
} from '../../helpers/inverterAvailability.js';
import type { Result } from '../../helpers/result.js';
import type { ConnectStatusValue } from '../../sep2/models/connectStatus.js';
import type { OperationalModeStatusValue } from '../../sep2/models/operationModeStatus.js';

type InvertersDataCache = Result<InverterData>[];

type CoordinatorResponse =
    | {
          running: true;
          inverterAvailability: InverterAvailability;
          invertersDataCache: InvertersDataCache | null;
          derSample: DerSample | null;
          siteSample: SiteSample | null;
          loadWatts: number | null;
          controlLimits: {
              controlLimitsBySetpoint: ControlLimitsBySetpoint;
              activeInverterControlLimit: ActiveInverterControlLimit;
          } | null;
          inverterConfiguration: InverterConfiguration | null;
      }
    | {
          running: false;
      };

type CoordinatorState =
    | { type: 'stopped' }
    | { type: 'running'; coordinator: Coordinator };

class CoordinatorService {
    private state: CoordinatorState = { type: 'stopped' };

    constructor() {
        this.start();
    }

    public status(): CoordinatorResponse {
        if (this.state.type === 'stopped') {
            return {
                running: false,
            };
        }

        const { coordinator } = this.state;
        const derSample = coordinator.invertersPoller.getDerSampleCache;
        const invertersDataCache =
            coordinator.invertersPoller.getInvertersDataCache;
        return {
            running: true,
            inverterAvailability: inverterAvailability(
                invertersDataCache,
                derSample !== null,
            ),
            derSample,
            siteSample: coordinator.siteSamplePoller.getSiteSampleCache,
            invertersDataCache,
            loadWatts: coordinator.inverterController.getLoadWatts,
            controlLimits: coordinator.inverterController.getControlLimits,
            inverterConfiguration:
                coordinator.inverterController
                    .getLastAppliedInverterConfiguration,
        };
    }

    public start() {
        if (this.state.type === 'running') {
            throw new Error('Coordinator is already running');
        }

        this.state = { type: 'running', coordinator: createCoordinator() };
    }

    public stop() {
        if (this.state.type === 'stopped') {
            throw new Error("Coordinator isn't running");
        }

        this.state.coordinator.destroy();
        this.state = { type: 'stopped' };
    }

    public getSetpoints() {
        if (this.state.type === 'stopped') {
            throw new Error('Coordinator is not running');
        }

        return this.state.coordinator.setpoints;
    }

    public getCsipAusControlState() {
        if (this.state.type === 'stopped') return undefined;

        const { setpoints, inverterController } = this.state.coordinator;
        return {
            setpoint: setpoints.csipAus,
            activeLimits:
                inverterController.getControlLimits?.activeInverterControlLimit,
        };
    }
}

export const coordinatorService = new CoordinatorService();

// workaround tsoa type issue with schema infer types
type DerSample = {
    date: Date;
    realPower:
        | {
              type: 'perPhaseNet';
              phaseA: number | null;
              phaseB: number | null;
              phaseC: number | null;
              net: number;
          }
        | {
              type: 'noPhase';
              net: number;
          };
    reactivePower:
        | {
              type: 'perPhaseNet';
              phaseA: number | null;
              phaseB: number | null;
              phaseC: number | null;
              net: number;
          }
        | {
              type: 'noPhase';
              net: number;
          };
    voltage: {
        type: 'perPhase';
        phaseA: number | null;
        phaseB: number | null;
        phaseC: number | null;
    } | null;
    frequency: number | null;
    nameplate: {
        type: number;
        maxW: number;
        maxVA: number;
        maxVar: number;
    };
    settings: {
        setMaxW: number;
        setMaxVA: number | null;
        setMaxVar: number | null;
    };
    status: {
        operationalModeStatus: number;
        genConnectStatus: number;
    };
};

type SiteSample = {
    date: Date;
    realPower:
        | {
              type: 'perPhaseNet';
              phaseA: number | null;
              phaseB: number | null;
              phaseC: number | null;
              net: number;
          }
        | {
              type: 'noPhase';
              net: number;
          };
    reactivePower:
        | {
              type: 'perPhaseNet';
              phaseA: number | null;
              phaseB: number | null;
              phaseC: number | null;
              net: number;
          }
        | {
              type: 'noPhase';
              net: number;
          };
    voltage: {
        type: 'perPhase';
        phaseA: number | null;
        phaseB: number | null;
        phaseC: number | null;
    };
    frequency: number | null;
};

type Setpoint = 'csipAus' | 'fixed' | 'negativeFeedIn' | 'mqtt';

type ControlLimitsBySetpoint = Record<Setpoint, InverterControlLimit | null>;

type InverterData = {
    date: Date;
    inverter: {
        realPower: number;
        reactivePower: number;
        voltagePhaseA: number | null;
        voltagePhaseB: number | null;
        voltagePhaseC: number | null;
        frequency: number;
    };
    nameplate: {
        type: DERTyp;
        maxW: number;
        maxVA: number;
        maxVar: number;
    };
    settings: {
        maxW: number;
        maxVA: number | null;
        maxVar: number | null;
    };
    status: {
        operationalModeStatus: OperationalModeStatusValue;
        genConnectStatus: ConnectStatusValue;
    };
};
