import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DataController } from '../server/controllers/dataController.js';
import type { initializeHistory as initialize } from './influxdb.js';
import { migrateInfluxDB } from './influxdbMigration.js';

vi.mock('./logger.js', () => ({
    pinoLogger: { info: vi.fn(), error: vi.fn() },
}));
vi.mock('./influxdbMigration.js', () => ({ migrateInfluxDB: vi.fn() }));

const collectRows = vi.hoisted(() => vi.fn());
vi.mock('./env.js', () => ({
    env: {
        INFLUXDB_HOST: 'localhost',
        INFLUXDB_PORT: 8086,
        INFLUXDB_ORG: 'test',
        INFLUXDB_BUCKET: 'raw-custom',
        INFLUXDB_ADMIN_TOKEN: 'test',
    },
}));
vi.mock('@influxdata/influxdb-client', async (importOriginal) => ({
    ...(await importOriginal<object>()),
    InfluxDB: class {
        getQueryApi() {
            return { collectRows };
        }
        getWriteApi() {
            return {};
        }
    },
}));

describe('InfluxDB chart history', () => {
    let controller: DataController;
    let initializeHistory: typeof initialize;
    beforeEach(async () => {
        vi.resetModules();
        const { DataController } =
            await import('../server/controllers/dataController.js');
        controller = new DataController();
        ({ initializeHistory } = await import('./influxdb.js'));
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-04-15T04:17:00Z'));
        vi.mocked(migrateInfluxDB).mockReset().mockResolvedValue(undefined);
        collectRows.mockReset().mockResolvedValue([]);
    });
    afterEach(() => {
        vi.useRealTimers();
    });

    it('defaults to 24 hours of raw readings from the configured bucket', async () => {
        await controller.siteRealPower();
        expect(collectRows).toHaveBeenCalledTimes(1);
        const query = String(collectRows.mock.calls[0]?.[0]);
        expect(query).toContain('from(bucket: "raw-custom")');
        expect(query).toContain('start: 2026-04-14T04:17:00.000Z');
        expect(query).toContain('r.type == "site"');
        expect(query).toContain('duration(v: "1m"), fn: last');
    });

    it('keeps one-minute resolution for all six 24h control charts', async () => {
        await controller.connection();
        await controller.energize();
        await controller.exportLimit('24h');
        await controller.generationLimit();
        await controller.importLimit();
        await controller.loadLimit();
        expect(collectRows).toHaveBeenCalledTimes(6);
        for (const [query] of collectRows.mock.calls) {
            expect(String(query)).toContain('from(bucket: "raw-custom")');
            expect(String(query)).toContain('duration(v: "1m"), fn: last');
        }
    });

    it('automatically migrates the configured bucket and joins older and recent windows', async () => {
        await initializeHistory();
        expect(migrateInfluxDB).toHaveBeenCalledWith(
            expect.objectContaining({
                bucket: 'raw-custom',
                history: 'raw-custom_5m',
                org: 'test',
            }),
        );
        collectRows
            .mockResolvedValueOnce([{ _value: 12 }])
            .mockResolvedValueOnce([{ _value: 0 }]);
        expect(await controller.derRealPower('7d')).toEqual([
            { _value: 12 },
            { _value: 0 },
        ]);
        const [older, recent] = collectRows.mock.calls.map(([q]) => String(q));
        expect(older).toContain('from(bucket: "raw-custom_5m")');
        expect(older).toContain(
            'start: 2026-04-08T04:17:00.000Z, stop: 2026-04-14T05:00:00.000Z',
        );
        expect(recent).toContain(
            'start: 2026-04-14T05:00:00.000Z, stop: 2026-04-15T04:17:00.000Z',
        );
        for (const query of [older, recent]) {
            expect(query).toContain('duration(v: "15m"), fn: mean');
        }
    });

    it('keeps the last control value for numeric and boolean fields', async () => {
        await initializeHistory();
        await controller.connection('30d');
        await controller.exportLimit('30d');
        expect(collectRows).toHaveBeenCalledTimes(4);
        for (const [query] of collectRows.mock.calls) {
            expect(String(query)).toContain('duration(v: "1h"), fn: last');
        }
    });

    it('keeps verified summaries available when task maintenance fails', async () => {
        vi.mocked(migrateInfluxDB).mockImplementationOnce(
            async ({ onArchiveReady }) => {
                onArchiveReady();
                throw new Error('task permission denied');
            },
        );
        await initializeHistory();
        await controller.siteRealPower('7d');
        expect(collectRows).toHaveBeenCalledTimes(2);
        expect(String(collectRows.mock.calls[0]?.[0])).toContain(
            'from(bucket: "raw-custom_5m")',
        );
        await controller.connection('24h');
        expect(String(collectRows.mock.calls[2]?.[0])).toContain(
            'from(bucket: "raw-custom")',
        );
    });

    it('reads raw history if migration fails and switches to summaries after retry', async () => {
        vi.mocked(migrateInfluxDB).mockRejectedValueOnce(
            new Error('unavailable'),
        );
        await initializeHistory();
        await controller.loadRealPower('30d');
        expect(collectRows).toHaveBeenCalledTimes(1);
        const query = String(collectRows.mock.calls[0]?.[0]);
        expect(query).toContain('from(bucket: "raw-custom")');
        expect(query).toContain('start: 2026-03-16T04:17:00.000Z');
        expect(query).toContain('duration(v: "1h"), fn: mean');
        await vi.advanceTimersByTimeAsync(300_000);
        expect(migrateInfluxDB).toHaveBeenCalledTimes(2);
        collectRows.mockClear();
        await controller.loadRealPower('30d');
        expect(collectRows).toHaveBeenCalledTimes(2);
        expect(String(collectRows.mock.calls[0]?.[0])).toContain(
            'from(bucket: "raw-custom_5m")',
        );
    });
});
