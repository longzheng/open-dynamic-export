import { useState } from 'react';
import { HistorySelector, type HistoryRange } from '../components/HistoryRange';
import { chartMessage, deviceStatus, isUnconfigured } from '../queryState';
import { Card, CardBody, CardHeader } from '@heroui/card';
import { createFileRoute } from '@tanstack/react-router';
import { clsx } from 'clsx';
import {
    PowerLimitChart,
    type PowerLimitChartProps,
} from '../components/PowerLimitChart';
import {
    BooleanLimitChart,
    type BooleanLimitChartProps,
} from '../components/BooleanLimitChart';
import { $api } from '@/client';
import type { components } from '@/gen/api';

export const Route = createFileRoute('/limits')({
    component: Limits,
});

type Status = components['schemas']['CsipAusStatus'];
type LimitStatus = components['schemas']['LimitStatus'];
type ControlType = keyof Status['limits'];
const limitTitles = {
    opModConnect: 'Connection limit',
    opModEnergize: 'Energize limit',
    opModExpLimW: 'Export limit',
    opModGenLimW: 'Generation limit',
    opModImpLimW: 'Import limit',
    opModLoadLimW: 'Load limit',
} satisfies Record<ControlType, string>;

const refetchInterval = 10_000;

function Limits() {
    const [range, setRange] = useState<HistoryRange>('24h');
    const query = $api.useQuery('get', '/api/csipAus/status', undefined, {
        refetchInterval,
    });

    const status = query.data;
    const liveState = status?.limits;
    const showSchedules = !isUnconfigured(status);

    return (
        <div className="grid gap-4">
            <CsipAusStatus status={status} label={deviceStatus(query)} />
            <HistorySelector range={range} onChange={setRange} />
            <BooleanLimit
                control="opModConnect"
                range={range}
                historyPath="/api/data/connection"
                schedulePath="/api/csipAus/connectionSchedule"
                state={liveState?.opModConnect}
                showSchedule={showSchedules}
            />
            <BooleanLimit
                control="opModEnergize"
                range={range}
                historyPath="/api/data/energize"
                schedulePath="/api/csipAus/energizeSchedule"
                state={liveState?.opModEnergize}
                showSchedule={showSchedules}
            />
            <PowerLimit
                control="opModExpLimW"
                range={range}
                historyPath="/api/data/exportLimit"
                schedulePath="/api/csipAus/exportLimitSchedule"
                state={liveState?.opModExpLimW}
                showSchedule={showSchedules}
            />
            <PowerLimit
                control="opModGenLimW"
                range={range}
                historyPath="/api/data/generationLimit"
                schedulePath="/api/csipAus/generationLimitSchedule"
                state={liveState?.opModGenLimW}
                showSchedule={showSchedules}
            />
            <PowerLimit
                control="opModImpLimW"
                range={range}
                historyPath="/api/data/importLimit"
                schedulePath="/api/csipAus/importLimitSchedule"
                state={liveState?.opModImpLimW}
                showSchedule={showSchedules}
            />
            <PowerLimit
                control="opModLoadLimW"
                range={range}
                historyPath="/api/data/loadLimit"
                schedulePath="/api/csipAus/loadLimitSchedule"
                state={liveState?.opModLoadLimW}
                showSchedule={showSchedules}
            />
        </div>
    );
}

function CsipAusStatus({
    status,
    label,
}: {
    status?: Status;
    label: ReturnType<typeof deviceStatus>;
}) {
    return (
        <Card>
            <CardHeader className="flex flex-wrap justify-between gap-2 border-b border-gray-700/40">
                <h1 className="text-xl font-semibold text-gray-100">
                    CSIP-AUS status
                </h1>
                <span
                    role="status"
                    className={clsx(
                        'rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-wide',
                        label === 'Connected'
                            ? 'bg-green-500/15 text-green-300'
                            : label === 'Disconnected'
                              ? 'bg-red-500/15 text-red-300'
                              : 'bg-gray-500/15 text-gray-300',
                    )}
                >
                    {label}
                </span>
            </CardHeader>
            {status?.enabled && (
                <CardBody className="gap-5">
                    <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                        <StatusField label="LFDI" value={status.lfdi} mono />
                        <StatusField label="SFDI" value={status.sfdi} mono />
                        <StatusField
                            label="Default controls data source"
                            value={
                                status.controlsDataSource === 'cache'
                                    ? 'Disk cache'
                                    : status.controlsDataSource === 'server'
                                      ? 'SEP2 server'
                                      : 'Awaiting data'
                            }
                        />
                        <StatusField
                            label="Last successful capability poll"
                            value={formatPollTime(
                                status.lastDeviceCapabilityPollAt,
                            )}
                        />
                        <StatusField
                            label="Last successful DER program poll"
                            value={formatPollTime(status.lastDerProgramPollAt)}
                        />
                        <StatusField
                            label="Last capability poll failure"
                            value={formatPollTime(
                                status.lastDeviceCapabilityPollErrorAt,
                            )}
                        />
                        <StatusField
                            label="Last DER program poll failure"
                            value={formatPollTime(
                                status.lastDerProgramPollErrorAt,
                            )}
                        />
                    </dl>
                    {status.restoringDefault && (
                        <p className="text-sm text-amber-300">
                            Waiting for the default control lookup before
                            dispatching limits
                        </p>
                    )}
                    {status.rediscoveryPending && (
                        <p className="text-sm text-amber-300">
                            SEP2 rediscovery scheduled
                        </p>
                    )}
                    <DerPrograms programs={status.programs} />
                </CardBody>
            )}
        </Card>
    );
}

function formatPollTime(timestamp: string | null) {
    return timestamp
        ? new Date(timestamp).toLocaleString(undefined, {
              dateStyle: 'medium',
              timeStyle: 'long',
          })
        : 'None this run';
}

function StatusField({
    label,
    value,
    mono = false,
}: {
    label: string;
    value: string | null;
    mono?: boolean;
}) {
    return (
        <div className="space-y-1">
            <dt className="text-tiny font-bold uppercase tracking-wide text-white/60">
                {label}
            </dt>
            <dd className={clsx('text-sm', mono && 'break-all font-mono')}>
                {value ?? 'Unavailable'}
            </dd>
        </div>
    );
}

function DerPrograms({ programs }: { programs: Status['programs'] }) {
    return (
        <section className="space-y-2">
            <h2 className="text-lg font-semibold">DER programs</h2>
            {programs.length === 0 ? (
                <p className="text-sm text-white/70">
                    No DER programs available.
                </p>
            ) : (
                <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                        <thead className="border-b border-gray-700/40 text-white/70">
                            <tr>
                                <th scope="col" className="pb-2 pr-4">
                                    Program
                                </th>
                                <th scope="col" className="pb-2 pr-4">
                                    Primacy (lowest first)
                                </th>
                                <th scope="col" className="pb-2 pr-4">
                                    Events received
                                </th>
                                <th scope="col" className="pb-2">
                                    Default DER control
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {programs.map((program) => (
                                <tr
                                    key={JSON.stringify([
                                        program.fsaMRID,
                                        program.mRID,
                                    ])}
                                    className="border-b border-gray-700/40 align-top"
                                >
                                    <td className="py-3 pr-4">
                                        {program.description && (
                                            <div>{program.description}</div>
                                        )}
                                        <div className="break-all font-mono text-xs">
                                            {program.mRID}
                                        </div>
                                        <div className="break-all text-xs text-white/70">
                                            FSA {program.fsaMRID}
                                        </div>
                                    </td>
                                    <td className="py-3 pr-4">
                                        {program.primacy}
                                    </td>
                                    <td className="py-3 pr-4">
                                        {program.eventCount}
                                    </td>
                                    <td className="py-3">
                                        {program.selectedDefault && (
                                            <div className="font-medium text-green-300">
                                                Selected default
                                            </div>
                                        )}
                                        <DefaultDerControl
                                            control={program.defaultDerControl}
                                        />
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    );
}

function DefaultDerControl({
    control,
}: {
    control: Status['programs'][number]['defaultDerControl'];
}) {
    if (!control) {
        return <span className="text-white/70">None</span>;
    }

    const { derControlBase, setGradW, setSoftGradW } = control;
    return (
        <div className="space-y-1">
            <div className="break-all font-mono text-xs text-white/70">
                {control.mRID}
            </div>
            <ul>
                {(Object.keys(limitTitles) as ControlType[]).map((type) => {
                    const value = derControlBase[type];
                    if (value === undefined) {
                        return null;
                    }

                    return (
                        <li key={type}>
                            {limitTitles[type]} ·{' '}
                            {formatLimitValue(
                                type,
                                typeof value === 'object'
                                    ? value.value * 10 ** value.multiplier
                                    : value,
                            )}
                        </li>
                    );
                })}
                {derControlBase.rampTms !== undefined && (
                    <li>Ramp time · {derControlBase.rampTms / 100} s</li>
                )}
                {setGradW !== undefined && (
                    <li>Default ramp rate · {setGradW / 100} %/s</li>
                )}
                {setSoftGradW !== undefined && (
                    <li>Soft-start ramp rate · {setSoftGradW / 100} %/s</li>
                )}
            </ul>
        </div>
    );
}

const limitSources = {
    csipAus: 'CSIP-AUS',
    fixed: 'Fixed limit',
    mqtt: 'MQTT',
    twoWayTariff: 'Two-way tariff',
    negativeFeedIn: 'Negative feed-in',
    batteryChargeBuffer: 'Battery charge buffer',
    defaultDerControl: 'Default DER control',
    fixedDefault: 'CSIP-AUS fixed default',
    inverterDefault: 'Inverter controller default',
};

function formatLimitValue(type: ControlType, value: boolean | number | null) {
    if (value === null) return 'No limit';
    if (typeof value === 'number') return `${value.toLocaleString()} W`;
    if (type === 'opModConnect') return value ? 'Connected' : 'Disconnected';
    return value ? 'Energized' : 'De-energized';
}

function LimitSummary({
    type,
    state,
}: {
    type: ControlType;
    state?: LimitStatus;
}) {
    if (!state) {
        return null;
    }

    return (
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-white/70">
            <span>
                {state.current
                    ? `Selected · ${formatLimitValue(type, state.current.value)} (${limitSources[state.current.source]})`
                    : 'No active limit'}
            </span>
            <span>
                Fallback · {formatLimitValue(type, state.fallback.value)} (
                {limitSources[state.fallback.source]})
            </span>
        </div>
    );
}

type LimitProps = {
    range: HistoryRange;
    state?: LimitStatus;
    showSchedule: boolean;
};

function BooleanLimit({
    control,
    range,
    historyPath,
    schedulePath,
    state,
    showSchedule,
}: LimitProps & {
    control: BooleanLimitChartProps['scheduleKey'];
    historyPath: '/api/data/connection' | '/api/data/energize';
    schedulePath:
        | '/api/csipAus/connectionSchedule'
        | '/api/csipAus/energizeSchedule';
}) {
    const history = $api.useQuery(
        'get',
        historyPath,
        { params: { query: { range } } },
        {
            refetchInterval: range === '24h' ? refetchInterval : 300_000,
        },
    );
    const schedule = $api.useQuery('get', schedulePath, undefined, {
        refetchInterval,
        enabled: showSchedule,
    });

    return (
        <BooleanLimitChart
            title={limitTitles[control]}
            summary={<LimitSummary type={control} state={state} />}
            message={chartMessage(history, showSchedule ? schedule : undefined)}
            range={range}
            limitData={history.data ?? []}
            scheduleData={showSchedule ? (schedule.data ?? []) : []}
            scheduleKey={control}
        />
    );
}

function PowerLimit({
    control,
    range,
    historyPath,
    schedulePath,
    state,
    showSchedule,
}: LimitProps & {
    control: PowerLimitChartProps['scheduleKey'];
    historyPath:
        | '/api/data/exportLimit'
        | '/api/data/generationLimit'
        | '/api/data/importLimit'
        | '/api/data/loadLimit';
    schedulePath:
        | '/api/csipAus/exportLimitSchedule'
        | '/api/csipAus/generationLimitSchedule'
        | '/api/csipAus/importLimitSchedule'
        | '/api/csipAus/loadLimitSchedule';
}) {
    const history = $api.useQuery(
        'get',
        historyPath,
        { params: { query: { range } } },
        {
            refetchInterval: range === '24h' ? refetchInterval : 300_000,
        },
    );
    const schedule = $api.useQuery('get', schedulePath, undefined, {
        refetchInterval,
        enabled: showSchedule,
    });

    return (
        <PowerLimitChart
            title={limitTitles[control]}
            summary={<LimitSummary type={control} state={state} />}
            message={chartMessage(history, showSchedule ? schedule : undefined)}
            range={range}
            limitData={history.data ?? []}
            scheduleData={showSchedule ? (schedule.data ?? []) : []}
            scheduleKey={control}
        />
    );
}
