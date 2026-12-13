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

const readFile = vi.hoisted(() => vi.fn());
vi.mock(import('fs/promises'), async (original) => {
    const fs = await original();
    return { ...fs, readFile: readFile.mockImplementation(fs.readFile) };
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

async function setupReporter(host = 'https://example.com', nmi?: string) {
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
    return { helper, send, register, sample };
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

        const second = await setupReporter();
        readFile.mockRejectedValueOnce(
            Object.assign(new Error('read failed'), { code: 'EIO' }),
        );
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
        expect(await readSnapshot(path, 'utf8')).toBe('[]');
        second.helper.destroy();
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
        expect(JSON.parse(await readSnapshot(path, 'utf8'))).toHaveLength(18);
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
        expect(await readSnapshot(path, 'utf8')).toBe('[]');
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
