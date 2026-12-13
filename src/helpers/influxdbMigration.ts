import { isExportSeries, type Series } from './influxdbSeries.js';
import { flux, type QueryApi } from '@influxdata/influxdb-client';

const archivePrefix = 'Open Dynamic Export history for ';
const day = 86_400;
const hourMs = 3_600_000;
const controls = [
    'controlLimit',
    'controlScheduler',
    'activeControlLimit',
    'inverterControl',
    'amber',
];

type Bucket = {
    id: string;
    name: string;
    orgID: string;
    description?: string;
    retentionRules: { everySeconds: number }[];
};

type Task = { id: string; flux: string; status: string; name: string };
type Options = {
    url: string;
    token: string;
    org: string;
    bucket: string;
    history: string;
    queryApi: QueryApi;
    onArchiveReady: () => void;
};

function retention(days: number) {
    return {
        retentionRules: [
            {
                type: 'expire',
                everySeconds: days * day,
                shardGroupDurationSeconds: days === 1 ? 3600 : day,
            },
        ],
    };
}

// The task and backfill write identical timestamps, so retrying a batch
// replaces its five-minute windows instead of appending duplicate points.
function rollup(
    raw: string,
    history: string,
    start: string,
    stop: string,
    verify: boolean,
) {
    const write = (
        fn: string,
    ) => `|> aggregateWindow(every: 5m, fn: ${fn}, createEmpty: false, timeSrc: "_start")
    |> to(bucketID: "${history}")${verify ? ` |> count() |> yield(name: "${fn}")` : ''}`;
    // Only old installations used monitoringSample. Preserve that series
    // during backfill without changing the installed hourly task definition.
    const samples = verify
        ? 'r._measurement == "sample" or r._measurement == "monitoringSample"'
        : 'r._measurement == "sample"';
    return `
data = from(bucketID: "${raw}")
    |> range(start: ${start}, stop: ${stop})

data
    |> filter(fn: (r) => ${samples})
    ${write('mean')}

data
    |> filter(fn: (r) => ${controls.map((name) => `r._measurement == "${name}"`).join(' or ')})
    ${write('last')}`;
}

type Count = { _value: number; _measurement: string; _field: string };

function seriesKey(row: Count) {
    // Flux result/table identifiers differ between the write and readback.
    return JSON.stringify(
        Object.entries(row)
            .filter(
                ([key]) =>
                    !['result', 'table', '_start', '_stop', '_value'].includes(
                        key,
                    ),
            )
            .sort(([a], [b]) => a.localeCompare(b)),
    );
}

async function backfill(
    api: QueryApi,
    raw: string,
    history: string,
    hours: number,
) {
    const end = Math.floor(Date.now() / hourMs) * hourMs;
    // Start inside the destination retention period and process oldest first.
    for (let from = end - hours * hourMs; from < end;) {
        const to = Math.min(end, from + 24 * hourMs);
        const start = new Date(from).toISOString();
        const stop = new Date(to).toISOString();
        const written = await api.collectRows<Count>(
            rollup(raw, history, start, stop, true),
        );
        if (written.length) {
            const stored =
                await api.collectRows<Count>(`from(bucketID: "${history}")
                |> range(start: ${start}, stop: ${stop})
                |> count()`);
            const counts = new Map(
                stored.map((row) => [seriesKey(row), row._value]),
            );
            if (
                written.some((row) => counts.get(seriesKey(row)) !== row._value)
            ) {
                throw new Error(`Incomplete InfluxDB backfill at ${start}`);
            }
        }
        from = to;
    }
}

export async function migrateInfluxDB({
    url,
    token,
    org,
    bucket,
    history,
    queryApi,
    onArchiveReady,
}: Options) {
    if (bucket === history)
        throw new Error('InfluxDB history requires a separate bucket');

    async function request<T>(
        path: string,
        method = 'GET',
        body?: object,
        missing?: T,
    ): Promise<T> {
        const response = await fetch(`${url}/api/v2/${path}`, {
            method,
            headers: {
                Authorization: `Token ${token}`,
                'Content-Type': 'application/json',
            },
            body: body && JSON.stringify(body),
            signal: AbortSignal.timeout(15_000),
            redirect: 'error',
        });
        if (response.status === 404 && missing !== undefined) return missing;
        if (!response.ok)
            throw new Error(
                `InfluxDB ${method} ${path} failed (${response.status})`,
            );
        return response.json() as Promise<T>;
    }

    async function findBucket(name: string) {
        const { buckets } = await request<{ buckets: Bucket[] }>(
            `buckets?${new URLSearchParams({ org, name }).toString()}`,
            'GET',
            undefined,
            { buckets: [] },
        );
        return buckets.find((b) => b.name === name);
    }

    const raw = await findBucket(bucket);
    if (!raw || raw.name.startsWith('_'))
        throw new Error('Expected a dedicated InfluxDB data bucket');
    if (raw.description?.startsWith(archivePrefix)) {
        throw new Error(
            'Refusing to use a managed InfluxDB history bucket as the raw source',
        );
    }
    const description = `${archivePrefix}${raw.id}`;
    const existing = await findBucket(history);
    if (
        existing &&
        (existing.description !== description ||
            existing.retentionRules[0]?.everySeconds !== 30 * day)
    ) {
        throw new Error(
            'History bucket already exists with different ownership or retention',
        );
    }
    const needsRetention = raw.retentionRules[0]?.everySeconds !== day;
    // An owned archive remains readable even if task administration fails.
    // During a first migration the raw bucket still contains the full history.
    if (existing && !needsRetention) onArchiveReady();

    async function checkSeries() {
        // Default Flux grouping returns one table per measurement, field and tag set.
        const series =
            await queryApi.collectRows<Series>(flux`from(bucket: ${bucket})
            |> range(start: 0)
            |> first()
            |> drop(columns: ["_value"])`);
        if (!series.every(isExportSeries)) {
            throw new Error('Refusing to migrate a shared InfluxDB bucket');
        }
        return series.length;
    }
    const seriesCount = await checkSeries();

    const archive =
        existing ??
        (await request<Bucket>('buckets', 'POST', {
            orgID: raw.orgID,
            name: history,
            description,
            ...retention(30),
        }));
    const name = `ODE-history-${raw.id}-${archive.id}`;
    const schedule = `option task = {name: "${name}", every: 1h, offset: 2m}
end = date.truncate(t: now(), unit: 1h)`;
    // Only upgrade the exact previous task we installed. Leave user edits alone.
    const legacy = `import "date"
${schedule}
${rollup(raw.id, archive.id, 'date.sub(d: 2h, from: end)', 'end', false)}`;
    const script = `import "date"
import "influxdata/influxdb/tasks"
${schedule}
earliest = date.sub(d: 24h, from: end)
success = date.truncate(t: tasks.lastSuccess(orTime: earliest), unit: 1h)
overlap = date.sub(d: 1h, from: success)
start = if overlap < earliest then earliest else overlap
${rollup(raw.id, archive.id, 'start', 'end', false)}`;
    const { tasks } = await request<{ tasks: Task[] }>(
        `tasks?${new URLSearchParams({ orgID: raw.orgID, name }).toString()}`,
    );
    const task = tasks.find((t) => t.name === name);
    function verifyTask(value: Task) {
        if (value.status !== 'active' || value.flux.trim() !== script.trim()) {
            throw new Error('InfluxDB history task was modified or disabled');
        }
    }
    const upgrade =
        task?.status === 'active' && task.flux.trim() === legacy.trim();
    if (task && !upgrade) verifyTask(task);

    if (seriesCount) {
        // Reconcile available raw windows on restart, including late arrivals
        // and missed runs from installations with the old fixed lookback.
        await backfill(queryApi, raw.id, archive.id, needsRetention ? 719 : 24);
    }
    // A long backfill may have overlapped writes from another application.
    // Recheck before making any persistent changes to tasks or retention.
    if (!task || upgrade || needsRetention) await checkSeries();
    if (task && upgrade) {
        verifyTask(
            await request<Task>(`tasks/${task.id}`, 'PATCH', { flux: script }),
        );
    }
    if (!task) {
        const created = await request<Task>('tasks', 'POST', {
            orgID: raw.orgID,
            flux: script,
            status: 'active',
        });
        verifyTask(created);
    }
    if (needsRetention) {
        await request(`buckets/${raw.id}`, 'PATCH', retention(1));
    }
}
