import type { QueryApi } from '@influxdata/influxdb-client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { migrateInfluxDB } from './influxdbMigration.js';

function setup() {
    const raw = {
        name: 'data',
        id: 'abc',
        orgID: '123',
        retentionRules: [] as { everySeconds: number }[],
    };
    let archive: object | undefined;
    let task:
        | { id: string; flux: string; status: string; name: string }
        | undefined;
    const onArchiveReady = vi.fn();
    let tasksForbidden = false;
    const writes: string[] = [];
    const fetch = vi.fn(async (url: string, options: RequestInit) => {
        const { pathname, searchParams } = new URL(url);
        const body =
            typeof options.body === 'string'
                ? JSON.parse(options.body)
                : undefined;
        if (options.method === 'GET') {
            if (pathname === '/api/v2/tasks' && tasksForbidden)
                return new Response(null, { status: 403 });
            if (pathname === '/api/v2/tasks')
                return Response.json({ tasks: task ? [task] : [] });
            if (searchParams.get('name') === 'data')
                return Response.json({ buckets: [raw] });
            return archive
                ? Response.json({ buckets: [archive] })
                : new Response(null, { status: 404 });
        }
        writes.push(pathname);
        if (pathname === '/api/v2/buckets') {
            archive = { ...body, id: 'def' };
            return Response.json(archive);
        }
        if (pathname === '/api/v2/tasks') {
            task = { ...body, id: '123', name: 'ODE-history-abc-def' };
            return Response.json(task);
        }
        if (pathname === '/api/v2/buckets/abc') {
            raw.retentionRules = body.retentionRules;
            return Response.json(raw);
        }
        throw new Error('Unexpected request');
    });
    vi.stubGlobal('fetch', fetch);
    const series = {
        _measurement: 'sample',
        _field: 'realPower',
        type: 'site',
        phase: 'net',
        _value: 1,
    };
    const collectRows = vi.fn(async (_query: unknown): Promise<object[]> => [
        series,
    ]);
    const run = () =>
        migrateInfluxDB({
            url: 'http://localhost:8086',
            org: 'test',
            token: 'test',
            bucket: 'data',
            history: 'history',
            onArchiveReady,
            queryApi: { collectRows } as unknown as QueryApi,
        });
    return {
        run,
        writes,
        raw,
        collectRows,
        series,
        fetch,
        onArchiveReady,
        denyTasks: () => {
            tasksForbidden = true;
        },
        getTask: () => task,
    };
}

describe('InfluxDB history migration', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('backfills and checks all batches before enabling retention, then reuses the task', async () => {
        const { run, writes, raw, collectRows } = setup();
        await run();
        expect(writes).toEqual([
            '/api/v2/buckets',
            '/api/v2/tasks',
            '/api/v2/buckets/abc',
        ]);
        expect(raw.retentionRules[0]?.everySeconds).toBe(86400);
        expect(
            collectRows.mock.calls.filter(([query]) =>
                String(query).includes('to(bucketID: "def")'),
            ),
        ).toHaveLength(30);
        collectRows.mockClear();
        await run();
        expect(writes).toHaveLength(3);
        const repair = collectRows.mock.calls.filter(([query]) =>
            String(query).includes('to(bucketID: "def")'),
        );
        expect(repair).toHaveLength(1);
        const end = Math.floor(Date.now() / 3600000) * 3600000;
        expect(String(repair[0]?.[0])).toContain(
            new Date(end - 86400000).toISOString(),
        );
    });

    it('uses the last successful run and bounds recovery to raw retention', async () => {
        const { run, getTask } = setup();
        await run();
        const script = getTask()?.flux;
        expect(script).toContain('tasks.lastSuccess(orTime: earliest)');
        expect(script).toContain('date.sub(d: 24h, from: end)');
        expect(script).toContain('range(start: start, stop: end)');
    });

    it('leaves a manually modified task alone', async () => {
        const { run, getTask, writes, onArchiveReady } = setup();
        await run();
        const task = getTask();
        if (!task) throw new Error('Expected a task');
        task.flux += '\n// custom';
        await expect(run()).rejects.toThrow('modified');
        expect(onArchiveReady).toHaveBeenCalledOnce();
        expect(writes).toHaveLength(3);
    });

    it('accepts the different series shapes emitted by the app', async () => {
        const { run, collectRows, raw } = setup();
        collectRows.mockResolvedValueOnce([
            { _measurement: 'sample', _field: 'frequency', type: 'der' },
            {
                _measurement: 'sample',
                _field: 'voltage',
                type: 'site',
                phase: 'A',
            },
            {
                _measurement: 'sample',
                _field: 'realPower',
                type: 'load',
                phase: 'net',
            },
            { _measurement: 'latency', _field: 'controlLimitsLoop' },
            {
                _measurement: 'latency',
                _field: 'siteSamplePoller',
                meterPollerName: 'meter',
            },
            {
                _measurement: 'latency',
                _field: 'inverterDataPoller',
                inverterIndex: '0',
                inverterPollerName: 'poller',
            },
            {
                _measurement: 'latency',
                _field: 'sunSpecModelFactory',
                operation: 'read',
                connectionType: 'tcp',
                connectionAddress: 'localhost:502',
                unitId: '1',
                model: 'meter',
                addressStart: '0',
                addressLength: '2',
            },
            { _measurement: 'amber', _field: 'price' },
            { _measurement: 'inverterControl', _field: 'disconnect' },
            {
                _measurement: 'activeControlLimit',
                _field: 'opModExpLimW',
                name: 'batteryChargeBuffer',
            },
            {
                _measurement: 'controlScheduler',
                _field: 'opModConnect',
                control: 'default',
            },
            {
                _measurement: 'controlLimit',
                _field: 'opModEnergize',
                name: 'csipAus',
            },
        ]);
        await run();
        expect(raw.retentionRules[0]?.everySeconds).toBe(86400);
    });

    it('exposes an owned archive before task management even on a 403', async () => {
        const { run, denyTasks, onArchiveReady, writes } = setup();
        await run();
        denyTasks();
        await expect(run()).rejects.toThrow('403');
        expect(onArchiveReady).toHaveBeenCalledTimes(1);
        expect(writes).toHaveLength(3);
    });

    it.each([
        { _measurement: 'latency', _field: 'http_ms', service: 'checkout' },
        {
            _measurement: 'latency',
            _field: 'sunSpecInverterDataPoller',
            inverterIndex: '0',
            model: 'unknown',
        },
        {
            _measurement: 'latency',
            _field: 'SmaInverterDataPoller',
            inverterIndex: '0',
            model: 'gridMs',
            tenant: 'other',
        },
        {
            _measurement: 'latency',
            _field: 'sunSpecModelFactory',
            operation: 'read',
            model: 'meter',
            addressStart: '0',
            addressLength: '2',
            service: 'other',
        },
        {
            _measurement: 'monitoringSample',
            _field: 'realPower',
            type: 'foreign',
            phase: 'net',
        },
        {
            _measurement: 'latency',
            _field: 'applyControlLoop',
            service: 'checkout',
        },
        {
            _measurement: 'sample',
            _field: 'realPower',
            type: 'site',
            phase: 'net',
            tenant: 'other',
        },
        {
            _measurement: 'sample',
            _field: 'realPower',
            type: 'other',
            phase: 'net',
        },
        { _measurement: 'sample', _field: 'realPower', type: 'site' },
        {
            _measurement: 'controlLimit',
            _field: 'opModConnect',
            name: 'foreign',
        },
    ])(
        'rejects unrelated series even with a known measurement %o',
        async (row) => {
            const { run, writes, series, collectRows } = setup();
            collectRows.mockResolvedValueOnce([series, row]);
            await expect(run()).rejects.toThrow('shared');
            expect(writes).toEqual([]);
        },
    );

    it('migrates historical app series alongside current data', async () => {
        const { run, raw, series, collectRows } = setup();
        const historical = [
            series,
            {
                _measurement: 'latency',
                _field: 'sunSpecModelFactory',
                operation: 'read',
                model: 'meter',
                addressStart: '0',
                addressLength: '2',
            },
            {
                _measurement: 'latency',
                _field: 'sunSpecInverterDataPoller',
                inverterIndex: '0',
                model: 'controls',
            },
            {
                _measurement: 'latency',
                _field: 'SmaInverterDataPoller',
                inverterIndex: '1',
                model: 'gridMs',
            },
            {
                _measurement: 'monitoringSample',
                _field: 'reactivePower',
                type: 'der',
            },
            {
                _measurement: 'sample',
                _field: 'frequency',
                type: 'site',
                phase: 'none',
            },
            {
                _measurement: 'sample',
                _field: 'realPower',
                type: 'der',
                phase: 'none',
            },
            {
                _measurement: 'controlLimit',
                _field: 'opModExpLimW',
                name: 'sep2',
            },
            { _measurement: 'inverterControl', _field: 'currentPowerRatio' },
        ];
        collectRows.mockImplementation(async (query: unknown) =>
            String(query).includes('first()') ? historical : [series],
        );
        await run();
        expect(raw.retentionRules[0]?.everySeconds).toBe(86400);
        expect(String(collectRows.mock.calls[1]?.[0])).toContain(
            'r._measurement == "monitoringSample"',
        );
    });

    it('never treats an archive as a raw bucket', async () => {
        const { run, raw, fetch, writes, collectRows } = setup();
        fetch.mockResolvedValueOnce(
            Response.json({
                buckets: [
                    {
                        ...raw,
                        description: 'Open Dynamic Export history for deadbeef',
                        retentionRules: [{ everySeconds: 2592000 }],
                    },
                ],
            }),
        );
        await expect(run()).rejects.toThrow('managed');
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(collectRows).not.toHaveBeenCalled();
        expect(writes).toEqual([]);
    });

    it('stops before task creation and retention changes if ownership changes during backfill', async () => {
        const { run, raw, collectRows, writes, series, getTask } = setup();
        let checks = 0;
        collectRows.mockImplementation(async (query: unknown) => {
            if (String(query).includes('first()') && ++checks === 2)
                return [series, { _measurement: 'other' }];
            return [series];
        });
        await expect(run()).rejects.toThrow('shared');
        expect(raw.retentionRules).toEqual([]);
        expect(getTask()).toBeUndefined();
        expect(writes).toEqual(['/api/v2/buckets']);
    });

    it('rechecks ownership before upgrading a task even with 24h raw retention', async () => {
        const { run, collectRows, writes, series, getTask } = setup();
        await run();
        const task = getTask();
        if (!task) throw new Error('Expected a task');
        task.flux = task.flux
            .replace('import "influxdata/influxdb/tasks"\n', '')
            .replace(/earliest = [^]*?\ndata = from/, '\ndata = from')
            .replace(
                'range(start: start,',
                'range(start: date.sub(d: 2h, from: end),',
            );
        writes.length = 0;
        collectRows
            .mockResolvedValueOnce([series])
            .mockResolvedValueOnce([])
            .mockResolvedValueOnce([{ _measurement: 'other' }]);
        await expect(run()).rejects.toThrow('shared');
        expect(writes).toEqual([]);
    });

    it('refuses to expire measurements from other applications', async () => {
        const { run, collectRows, writes } = setup();
        collectRows.mockResolvedValueOnce([{ _value: 'unrelated' }]);
        await expect(run()).rejects.toThrow('shared');
        expect(writes).toEqual([]);
    });

    it('leaves retention alone if a series is missing and retries using the same archive', async () => {
        const { run, collectRows, writes, series } = setup();
        collectRows
            .mockResolvedValueOnce([series])
            .mockResolvedValueOnce([series])
            .mockResolvedValueOnce([{ ...series, type: 'der' }]);
        await expect(run()).rejects.toThrow('Incomplete');
        expect(writes).toEqual(['/api/v2/buckets']);
        await run();
        expect(writes).toEqual([
            '/api/v2/buckets',
            '/api/v2/tasks',
            '/api/v2/buckets/abc',
        ]);
    });

    it('does not overwrite an unrelated history bucket', async () => {
        const { run, writes, fetch, raw } = setup();
        fetch
            .mockResolvedValueOnce(Response.json({ buckets: [raw] }))
            .mockResolvedValueOnce(
                Response.json({
                    buckets: [{ name: 'history', description: 'other' }],
                }),
            );
        await expect(run()).rejects.toThrow('ownership');
        expect(writes).toEqual([]);
    });
});
