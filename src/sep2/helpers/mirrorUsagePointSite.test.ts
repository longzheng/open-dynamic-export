import {
    mkdtemp,
    readdir,
    readFile as readSnapshot,
    rm,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from '../../helpers/env.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockCert, mockKey } from '../../../tests/sep2/cert.js';
import { SEP2Client } from '../client.js';
import { MirrorUsagePointSiteHelper } from './mirrorUsagePointSite.js';

const rename = vi.hoisted(() => vi.fn());
const readFile = vi.hoisted(() => vi.fn());
vi.mock(import('fs/promises'), async (original) => {
    const fs = await original();
    return {
        ...fs,
        rename: rename.mockImplementation(fs.rename),
        readFile: readFile.mockImplementation(fs.readFile),
    };
});

it('claims initialization once and ignores a creation response after shutdown', async () => {
    vi.useFakeTimers();
    try {
        const client = new SEP2Client({
            host: 'https://example.com',
            cert: mockCert,
            key: mockKey,
            pen: '12345',
        });
        const post = vi
            .spyOn(client, 'post')
            .mockResolvedValue({ headers: { location: '/mup/1' } } as never);
        const get = vi.spyOn(client, 'get').mockResolvedValue({});
        const helper = new MirrorUsagePointSiteHelper({ client });
        const report = vi.spyOn(helper, 'mirrorMeterReadingsPost');
        const list = {
            mirrorUsagePointListHref: '/mup',
            mirrorUsagePoints: [],
        };
        await helper.updateMirrorUsagePointList(list);
        const initializing = helper.setEndDevice({
            endDevice: {
                lFDI: client.lfdi,
                sFDI: client.sfdi,
                changedTime: new Date(),
                enabled: true,
                subscribable: false,
            },
        });
        const duplicate = helper.updateMirrorUsagePointList(list);
        expect(post).toHaveBeenCalledOnce();
        helper.destroy();
        await Promise.all([initializing, duplicate]);
        await helper.updateMirrorUsagePointList(list);
        expect(post).toHaveBeenCalledOnce();
        expect(get).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(600_000);
        expect(report).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    } finally {
        vi.useRealTimers();
    }
});

async function setupReporter(
    host = 'https://example.com',
    nmi?: string,
    offline = false,
) {
    const client = new SEP2Client({
        host,
        cert: mockCert,
        key: mockKey,
        pen: '12345',
    });
    const send = vi.fn(async (_xml: string) => {});
    const register = vi.fn(async () => {});
    vi.spyOn(client, 'post').mockImplementation(async (href, xml) => {
        if (href === '/mup') await register();
        else await send(xml);
        return { headers: { location: '/mup/1' } } as never;
    });
    vi.spyOn(client, 'get').mockResolvedValue({
        MirrorUsagePoint: {
            $: { href: '/mup/1' },
            mRID: ['point'],
            deviceLFDI: [client.lfdi],
            roleFlags: ['03'],
            serviceCategoryKind: ['0'],
            status: ['1'],
            postRate: ['60'],
        },
    });
    const helper = new MirrorUsagePointSiteHelper({ client, nmi });
    async function discover() {
        await helper.updateMirrorUsagePointList({
            mirrorUsagePointListHref: '/mup',
            mirrorUsagePoints: [],
        });
        await helper.setEndDevice({
            endDevice: {
                lFDI: client.lfdi,
                sFDI: client.sfdi,
                changedTime: new Date(),
                enabled: true,
                subscribable: false,
            },
        });
    }
    if (!offline) await discover();
    function sample(net: number) {
        helper.addSample({
            date: new Date(Date.now() - 1000),
            realPower: { type: 'noPhase', net },
            reactivePower: { type: 'noPhase', net: 0 },
            voltage: {
                type: 'perPhase',
                phaseA: null,
                phaseB: null,
                phaseC: null,
            },
            frequency: null,
        });
    }
    return { helper, send, register, sample, discover };
}

describe('MirrorMeterReading persistence', () => {
    const original = env.CONFIG_DIR;
    beforeEach(async () => {
        const dir = await mkdtemp(join(tmpdir(), 'ode-readings-'));
        env.CONFIG_DIR = dir;
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:01:00Z'));
        return async () => {
            vi.useRealTimers();
            env.CONFIG_DIR = original;
            await rm(dir, { recursive: true, force: true });
        };
    });

    it('replays only the unsent suffix before new data, retaining the original interval and server scope', async () => {
        const first = await setupReporter();
        first.sample(123);
        first.send
            .mockResolvedValueOnce(undefined)
            .mockRejectedValueOnce(new Error('offline'));
        first.register.mockRejectedValueOnce(new Error('offline'));
        await first.helper.mirrorMeterReadingsPost();
        expect(first.send).toHaveBeenCalledTimes(2);
        expect(first.register).toHaveBeenCalledTimes(2);
        first.helper.destroy();

        const other = await setupReporter('https://other.example.com');
        await other.helper.mirrorMeterReadingsPost();
        expect(other.send).not.toHaveBeenCalled();
        other.helper.destroy();

        const moved = await setupReporter(undefined, '1234567890');
        await moved.helper.mirrorMeterReadingsPost();
        expect(moved.send).not.toHaveBeenCalled();
        moved.helper.destroy();

        vi.setSystemTime(new Date('2026-01-01T00:02:00Z'));
        const second = await setupReporter();
        second.sample(456);
        await second.helper.mirrorMeterReadingsPost();
        expect(second.send).toHaveBeenCalledTimes(11);
        expect(second.send.mock.calls[0]).toEqual(first.send.mock.calls[1]);
        expect(second.send.mock.calls[5]?.[0]).toContain('<value>456</value>');
        second.helper.destroy();

        const third = await setupReporter();
        await third.helper.mirrorMeterReadingsPost();
        expect(third.send).not.toHaveBeenCalled();
        third.helper.destroy();
    });

    it('keeps buffering at the advertised rate in memory when storage and registration fail', async () => {
        const originalDir = env.CONFIG_DIR;
        env.CONFIG_DIR = join(originalDir, 'missing');
        const reporter = await setupReporter();
        env.CONFIG_DIR = originalDir;
        reporter.send.mockRejectedValueOnce(new Error('offline'));
        reporter.register.mockRejectedValueOnce(new Error('offline'));
        reporter.sample(123);
        await reporter.helper.mirrorMeterReadingsPost();
        vi.setSystemTime(new Date('2026-01-01T00:02:00Z'));
        reporter.sample(456);
        await reporter.helper.mirrorMeterReadingsPost();
        expect(reporter.send).toHaveBeenCalledTimes(13);
        expect(reporter.send.mock.calls[1]).toEqual(
            reporter.send.mock.calls[0],
        );
        expect(reporter.send.mock.calls[7]?.[0]).toContain(
            '<value>456</value>',
        );
        reporter.helper.destroy();
    });

    it.each([400, 422])(
        'discards only the reading rejected with HTTP %i',
        async (statusCode) => {
            const reporter = await setupReporter();
            reporter.sample(123);
            reporter.send.mockRejectedValueOnce({ response: { statusCode } });
            await reporter.helper.mirrorMeterReadingsPost();
            expect(reporter.send).toHaveBeenCalledTimes(6);
            expect(reporter.register).toHaveBeenCalledOnce();
            reporter.helper.destroy();

            const next = await setupReporter();
            await next.helper.mirrorMeterReadingsPost();
            expect(next.send).not.toHaveBeenCalled();
            next.helper.destroy();
        },
    );

    it.each([403, 404, 429, 503])(
        'retries the oldest reading after HTTP %i',
        async (statusCode) => {
            const reporter = await setupReporter();
            reporter.sample(123);
            reporter.send.mockRejectedValueOnce({ response: { statusCode } });
            await reporter.helper.mirrorMeterReadingsPost();
            expect(reporter.send).toHaveBeenCalledOnce();
            await reporter.helper.mirrorMeterReadingsPost();
            expect(reporter.send).toHaveBeenCalledTimes(7);
            expect(reporter.send.mock.calls[1]).toEqual(
                reporter.send.mock.calls[0],
            );
            reporter.helper.destroy();
        },
    );

    it('preserves the unread snapshot and prepends it to readings collected during a read failure', async () => {
        const first = await setupReporter();
        first.sample(123);
        first.send.mockRejectedValueOnce(new Error('offline'));
        await first.helper.mirrorMeterReadingsPost();
        first.helper.destroy();
        const path = join(env.CONFIG_DIR, (await readdir(env.CONFIG_DIR))[0]!);
        const originalSnapshot = await readSnapshot(path, 'utf8');

        readFile.mockRejectedValueOnce(
            Object.assign(new Error('read failed'), { code: 'EIO' }),
        );
        const second = await setupReporter();
        vi.setSystemTime(Date.now() + 60_000);
        second.sample(456);
        await second.helper.mirrorMeterReadingsPost();
        expect(await readSnapshot(path, 'utf8')).toBe(originalSnapshot);
        expect(second.send).not.toHaveBeenCalled();

        vi.setSystemTime(Date.now() + 60_000);
        await second.helper.mirrorMeterReadingsPost();
        expect(second.send).toHaveBeenCalledTimes(12);
        expect(second.send.mock.calls[0]).toEqual(first.send.mock.calls[0]);
        expect(second.send.mock.calls[6]?.[0]).toContain('<value>456</value>');
        expect(JSON.parse(await readSnapshot(path, 'utf8'))).toMatchObject({
            readings: [],
        });
        second.helper.destroy();
    });

    it('retries a failed snapshot without new samples or successful posts', async () => {
        const first = await setupReporter();
        first.send.mockRejectedValue(new Error('offline'));
        const path = join(env.CONFIG_DIR, (await readdir(env.CONFIG_DIR))[0]!);
        const before = await readSnapshot(path, 'utf8');
        rename.mockRejectedValueOnce(new Error('busy'));
        first.sample(123);
        await first.helper.mirrorMeterReadingsPost();
        expect(await readSnapshot(path, 'utf8')).toBe(before);
        vi.setSystemTime(Date.now() + 60_000);
        await first.helper.mirrorMeterReadingsPost();
        first.helper.destroy();
        const next = await setupReporter();
        await next.helper.mirrorMeterReadingsPost();
        expect(next.send).toHaveBeenCalledTimes(6);
        expect(next.send.mock.calls[0]).toEqual(first.send.mock.calls[0]);
        next.helper.destroy();
    });

    it('retries a failed acknowledgement snapshot even with an empty queue', async () => {
        const reporter = await setupReporter();
        reporter.sample(123);
        reporter.send.mockImplementationOnce(async () => {
            rename.mockRejectedValueOnce(new Error('busy'));
        });
        await reporter.helper.mirrorMeterReadingsPost();
        vi.setSystemTime(Date.now() + 60_000);
        await reporter.helper.mirrorMeterReadingsPost();
        reporter.helper.destroy();
        const next = await setupReporter();
        await next.helper.mirrorMeterReadingsPost();
        expect(next.send).not.toHaveBeenCalled();
        next.helper.destroy();
    });

    it('sends from memory after repeated read errors and later recovers the original backlog', async () => {
        const first = await setupReporter();
        first.sample(123);
        first.send.mockRejectedValueOnce(new Error('offline'));
        await first.helper.mirrorMeterReadingsPost();
        first.helper.destroy();
        const path = join(env.CONFIG_DIR, (await readdir(env.CONFIG_DIR))[0]!);
        const snapshot = await readSnapshot(path, 'utf8');
        const denied = Object.assign(new Error('permission denied'), {
            code: 'EACCES',
        });
        readFile.mockRejectedValueOnce(denied).mockRejectedValueOnce(denied);
        const next = await setupReporter();
        for (const net of [400, 800]) {
            vi.setSystemTime(Date.now() + 60_000);
            next.sample(net);
            await next.helper.mirrorMeterReadingsPost();
        }
        expect(next.send).toHaveBeenCalledTimes(12);
        expect(await readSnapshot(path, 'utf8')).toBe(snapshot);
        vi.setSystemTime(Date.now() + 60_000);
        await next.helper.mirrorMeterReadingsPost();
        expect(next.send).toHaveBeenCalledTimes(18);
        expect(next.send.mock.calls[12]).toEqual(first.send.mock.calls[0]);
        next.helper.destroy();
    });

    it('uses five-minute ticks on a first offline start and switches to the advertised rate', async () => {
        vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
        const reporter = await setupReporter(undefined, undefined, true);
        const report = vi.spyOn(reporter.helper, 'mirrorMeterReadingsPost');
        await vi.advanceTimersByTimeAsync(299_000);
        reporter.sample(100);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(report).toHaveBeenCalledOnce();
        await report.mock.results[0]?.value;
        expect(reporter.send).not.toHaveBeenCalled();
        await reporter.discover();
        await vi.advanceTimersByTimeAsync(59_000);
        reporter.sample(200);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(report).toHaveBeenCalledTimes(2);
        await report.mock.results[1]?.value;
        expect(reporter.send).toHaveBeenCalledTimes(12);
        expect(reporter.send.mock.calls[0]?.[0]).toContain(
            '<duration>300</duration>',
        );
        expect(reporter.send.mock.calls[6]?.[0]).toContain(
            '<duration>60</duration>',
        );
        reporter.helper.destroy();
    });

    it('uses the cached rate before discovery and survives a second offline restart', async () => {
        const first = await setupReporter();
        first.helper.destroy();
        const offline = await setupReporter(undefined, undefined, true);
        const report = vi.spyOn(offline.helper, 'mirrorMeterReadingsPost');
        // Wait for the initial snapshot read before advancing the simulated clock.
        await readFile.mock.results.at(-1)?.value;
        for (const net of [100, 300, 500]) {
            await vi.advanceTimersByTimeAsync(59_000);
            offline.sample(net);
            await vi.advanceTimersByTimeAsync(1_000);
            await report.mock.results.at(-1)?.value;
        }
        expect(report).toHaveBeenCalledTimes(3);
        expect(offline.register).not.toHaveBeenCalled();
        offline.helper.destroy();
        const next = await setupReporter();
        await next.helper.mirrorMeterReadingsPost();
        expect(next.send).toHaveBeenCalledTimes(18);
        for (const [index, net] of [100, 300, 500].entries()) {
            expect(next.send.mock.calls[index * 6]?.[0]).toContain(
                '<value>' + net + '</value>',
            );
            expect(next.send.mock.calls[index * 6]?.[0]).toContain(
                '<duration>60</duration>',
            );
        }
        next.helper.destroy();
    });

    it('persists separate UTC intervals while one sender is blocked', async () => {
        const reporter = await setupReporter();
        const report = vi.spyOn(reporter.helper, 'mirrorMeterReadingsPost');
        const started = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        reporter.send.mockImplementationOnce(async () => {
            started.resolve();
            await release.promise;
        });
        reporter.sample(123);
        const drain = reporter.helper.mirrorMeterReadingsPost();
        await started.promise;
        for (const [index, net] of [400, 800].entries()) {
            await vi.advanceTimersByTimeAsync(59_000);
            reporter.sample(net);
            await vi.advanceTimersByTimeAsync(1_000);
            expect(report).toHaveBeenCalledTimes(index + 2);
            await report.mock.results.at(-1)?.value;
        }

        expect(reporter.send).toHaveBeenCalledOnce();
        const path = join(env.CONFIG_DIR, (await readdir(env.CONFIG_DIR))[0]!);
        expect(JSON.parse(await readSnapshot(path, 'utf8'))).toHaveProperty(
            'readings.length',
            18,
        );
        release.resolve();
        await drain;
        expect(reporter.send).toHaveBeenCalledTimes(18);
        expect(reporter.send.mock.calls[6]?.[0]).toContain(
            '<value>400</value>',
        );
        expect(reporter.send.mock.calls[12]?.[0]).toContain(
            '<value>800</value>',
        );
        for (const [xml] of reporter.send.mock.calls) {
            expect(xml).toContain('<duration>60</duration>');
        }
        expect(JSON.parse(await readSnapshot(path, 'utf8'))).toMatchObject({
            readings: [],
        });
        reporter.helper.destroy();
    });

    it('recovers the in-flight and unattempted readings after shutdown without fresh samples', async () => {
        const first = await setupReporter();
        first.sample(123);
        first.send.mockImplementationOnce(async () => {
            first.helper.destroy();
            throw new Error('aborted');
        });
        await first.helper.mirrorMeterReadingsPost();
        expect(first.send).toHaveBeenCalledOnce();
        const next = await setupReporter();
        await next.helper.mirrorMeterReadingsPost();
        expect(next.send).toHaveBeenCalledTimes(6);
        expect(next.send.mock.calls[0]).toEqual(first.send.mock.calls[0]);
        next.helper.destroy();
    });
});
