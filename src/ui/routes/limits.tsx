import { chartMessage, deviceStatus, isUnconfigured } from '../queryState';
import { Card, CardBody, CardHeader } from '@heroui/card';
import { createFileRoute } from '@tanstack/react-router';
import { clsx } from 'clsx';
import { PowerLimitChart } from '../components/PowerLimitChart';
import { BooleanLimitChart } from '../components/BooleanLimitChart';
import { $api } from '@/client';

export const Route = createFileRoute('/limits')({
    component: Limits,
});

function Limits() {
    const query = $api.useQuery('get', '/api/csipAus/status', undefined, {
        refetchInterval: 10_000,
    });

    const status = query.data;
    const label = deviceStatus(query);
    const schedules = !isUnconfigured(status);

    return (
        <div className="grid gap-4">
            <Card>
                <CardHeader className="border-b border-gray-700/40">
                    <div className="flex flex-1 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                            <h1 className="text-xl font-semibold text-gray-100">
                                Device status
                            </h1>
                        </div>
                        <span
                            role="status"
                            className={clsx(
                                'inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold uppercase tracking-wide',
                                label === 'Connected'
                                    ? 'bg-green-500/15 text-green-300'
                                    : label === 'Disconnected'
                                      ? 'bg-red-500/15 text-red-300'
                                      : 'bg-gray-500/15 text-gray-300',
                            )}
                        >
                            {label}
                        </span>
                    </div>
                </CardHeader>
                <CardBody className="grid gap-4 sm:grid-cols-3">
                    <StatusField label="LFDI" value={status?.lfdi} mono />
                    <StatusField label="SFDI" value={status?.sfdi} mono />
                </CardBody>
            </Card>
            <ConnectionLimit schedules={schedules} />
            <EnergizeLimit schedules={schedules} />
            <ExportLimit schedules={schedules} />
            <GenerationLimit schedules={schedules} />
            <ImportLimit schedules={schedules} />
            <LoadLimit schedules={schedules} />
        </div>
    );
}

function StatusField({
    label,
    value,
    mono = false,
}: {
    label: string;
    value: string | null | undefined;
    mono?: boolean;
}) {
    return (
        <div className="space-y-1">
            <p className="text-tiny font-bold uppercase tracking-wide text-white/40">
                {label}
            </p>
            <p
                className={clsx(
                    'text-sm text-white',
                    mono ? 'break-all font-mono text-xs sm:text-sm' : null,
                )}
            >
                {value ?? '-'}
            </p>
        </div>
    );
}

function ConnectionLimit({ schedules }: { schedules: boolean }) {
    const history = $api.useQuery('get', '/api/data/connection', undefined, {
        refetchInterval: 10_000,
    });
    const schedule = $api.useQuery(
        'get',
        '/api/csipAus/connectionSchedule',
        undefined,
        { enabled: schedules, refetchInterval: 10_000 },
    );

    return (
        <BooleanLimitChart
            title="Connection limit"
            message={chartMessage(history, schedules ? schedule : undefined)}
            limitData={history.data ?? []}
            scheduleData={schedules ? (schedule.data ?? []) : []}
            scheduleKey="opModConnect"
        />
    );
}

function EnergizeLimit({ schedules }: { schedules: boolean }) {
    const history = $api.useQuery('get', '/api/data/energize', undefined, {
        refetchInterval: 10_000,
    });
    const schedule = $api.useQuery(
        'get',
        '/api/csipAus/energizeSchedule',
        undefined,
        { enabled: schedules, refetchInterval: 10_000 },
    );

    return (
        <BooleanLimitChart
            title="Energize limit"
            message={chartMessage(history, schedules ? schedule : undefined)}
            limitData={history.data ?? []}
            scheduleData={schedules ? (schedule.data ?? []) : []}
            scheduleKey="opModEnergize"
        />
    );
}

function ExportLimit({ schedules }: { schedules: boolean }) {
    const history = $api.useQuery('get', '/api/data/exportLimit', undefined, {
        refetchInterval: 10_000,
    });
    const schedule = $api.useQuery(
        'get',
        '/api/csipAus/exportLimitSchedule',
        undefined,
        { enabled: schedules, refetchInterval: 10_000 },
    );

    return (
        <PowerLimitChart
            title="Export limit"
            message={chartMessage(history, schedules ? schedule : undefined)}
            limitData={history.data ?? []}
            scheduleData={schedules ? (schedule.data ?? []) : []}
            scheduleKey="opModExpLimW"
        />
    );
}

function GenerationLimit({ schedules }: { schedules: boolean }) {
    const history = $api.useQuery(
        'get',
        '/api/data/generationLimit',
        undefined,
        {
            refetchInterval: 10_000,
        },
    );
    const schedule = $api.useQuery(
        'get',
        '/api/csipAus/generationLimitSchedule',
        undefined,
        { enabled: schedules, refetchInterval: 10_000 },
    );

    return (
        <PowerLimitChart
            title="Generation limit"
            message={chartMessage(history, schedules ? schedule : undefined)}
            limitData={history.data ?? []}
            scheduleData={schedules ? (schedule.data ?? []) : []}
            scheduleKey="opModGenLimW"
        />
    );
}

function ImportLimit({ schedules }: { schedules: boolean }) {
    const history = $api.useQuery('get', '/api/data/importLimit', undefined, {
        refetchInterval: 10_000,
    });
    const schedule = $api.useQuery(
        'get',
        '/api/csipAus/importLimitSchedule',
        undefined,
        { enabled: schedules, refetchInterval: 10_000 },
    );

    return (
        <PowerLimitChart
            title="Import limit"
            message={chartMessage(history, schedules ? schedule : undefined)}
            limitData={history.data ?? []}
            scheduleData={schedules ? (schedule.data ?? []) : []}
            scheduleKey="opModImpLimW"
        />
    );
}

function LoadLimit({ schedules }: { schedules: boolean }) {
    const history = $api.useQuery('get', '/api/data/loadLimit', undefined, {
        refetchInterval: 10_000,
    });
    const schedule = $api.useQuery(
        'get',
        '/api/csipAus/loadLimitSchedule',
        undefined,
        { enabled: schedules, refetchInterval: 10_000 },
    );

    return (
        <PowerLimitChart
            title="Load limit"
            message={chartMessage(history, schedules ? schedule : undefined)}
            limitData={history.data ?? []}
            scheduleData={schedules ? (schedule.data ?? []) : []}
            scheduleKey="opModLoadLimW"
        />
    );
}
