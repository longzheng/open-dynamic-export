import { parseStringPromise } from 'xml2js';
import { getMockFile } from './mocks.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockCert, mockKey } from '../../../tests/sep2/cert.js';
import { SEP2Client } from '../client.js';
import { FunctionSetAssignmentsListHelper } from './functionSetAssignmentsList.js';

const { cacheGet, cacheSet } = vi.hoisted(() => ({
    cacheGet: vi.fn(),
    cacheSet: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../helpers/fileCache.js', () => ({
    createFileCache: () => ({
        get: cacheGet,
        set: cacheSet,
    }),
}));

const sep2Client = new SEP2Client({
    host: 'http://example.com',
    cert: mockCert,
    key: mockKey,
    pen: '12345',
});

beforeEach(() => {
    cacheSet.mockClear();
    cacheGet.mockReset();
    cacheGet.mockResolvedValue({ lfdi: sep2Client.lfdi, data: [] });
});

describe('FunctionSetAssignmentsListHelper', () => {
    it('should emit the cached data by default', async () => {
        const onData = vi.fn();

        new FunctionSetAssignmentsListHelper({ client: sep2Client }).on(
            'data',
            onData,
        );

        await vi.waitFor(() => {
            expect(onData).toHaveBeenCalledWith([]);
        });
    });

    it('should not load the cache when asked not to', async () => {
        const onData = vi.fn();

        new FunctionSetAssignmentsListHelper({
            client: sep2Client,
            loadCache: false,
        }).on('data', onData);

        // long enough for a cached emit to have happened
        await new Promise((resolve) => setTimeout(resolve, 20));

        expect(cacheGet).not.toHaveBeenCalled();
        expect(onData).not.toHaveBeenCalled();
    });
});

it('suppresses a cached event when the discovery run has already stopped', async () => {
    vi.useFakeTimers();
    try {
        const onData = vi.fn();
        const helper = new FunctionSetAssignmentsListHelper({
            client: sep2Client,
        }).on('data', onData);
        helper.destroy();
        await vi.advanceTimersByTimeAsync(1);
        expect(onData).not.toHaveBeenCalled();
    } finally {
        vi.useRealTimers();
    }
});

it('treats a corrupt cache as a miss', async () => {
    vi.useFakeTimers();
    try {
        cacheGet.mockRejectedValueOnce(new SyntaxError('invalid JSON'));
        const onData = vi.fn();
        const helper = new FunctionSetAssignmentsListHelper({
            client: sep2Client,
        }).on('data', onData);
        await vi.advanceTimersByTimeAsync(0);
        expect(onData).not.toHaveBeenCalled();
        helper.destroy();
    } finally {
        vi.useRealTimers();
    }
});

describe('default control discovery', () => {
    const xml = (name: string): Promise<unknown> =>
        parseStringPromise(getMockFile(name + '.xml'));
    const empty = (name: string) => ({
        [name]: { $: { all: '0', results: '0' } },
    });
    const saved = {
        lfdi: sep2Client.lfdi,
        data: [
            {
                functionSetAssignments: { mRID: 'saved', subscribable: false },
                derProgramList: [
                    {
                        program: {
                            mRID: 'previous',
                            primacy: 1,
                            subscribable: false,
                        },
                        defaultDerControl: {
                            mRID: 'default',
                            subscribable: false,
                            derControlBase: {
                                opModExpLimW: { value: 500, multiplier: 0 },
                            },
                        },
                    },
                ],
            },
        ],
    };
    const onData = vi.fn();
    const onEvents = vi.fn();
    let helper: FunctionSetAssignmentsListHelper;

    beforeEach(() => {
        vi.useFakeTimers();
        onData.mockClear();
        onEvents.mockClear();
        cacheGet.mockResolvedValue(saved);
    });

    afterEach(() => {
        helper.destroy();
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    function start() {
        helper = new FunctionSetAssignmentsListHelper({ client: sep2Client })
            .on('data', onData)
            .on('events', onEvents)
            .updateHref({ href: '/fsa' });
    }

    it.each(['disk first', 'metadata first'])(
        'keeps the saved default until all programs arrive (%s)',
        async (order) => {
            const disk = Promise.withResolvers<typeof saved>();
            const last = Promise.withResolvers<unknown>();
            cacheGet.mockReturnValueOnce(disk.promise);
            vi.spyOn(sep2Client, 'get').mockImplementation((href) => {
                if (href === '/fsa') return xml('getEdev__EQLDEV3_fsa');
                if (href.endsWith('/1/derp')) return last.promise;
                if (href.endsWith('/2/derp'))
                    return xml('getEdev__EQLDEV3_fsa_2_derp');
                if (href.endsWith('/dderc'))
                    return xml('getDerp_TESTPROG3_dderc');
                return xml('getDerp_TESTPROG3_derc');
            });

            start();
            expect(helper.restoringDefault).toBe(true);
            if (order === 'metadata first') {
                await vi.advanceTimersByTimeAsync(0);
                expect(helper.restoringDefault).toBe(true);
                expect(onData).not.toHaveBeenCalled();
            }
            disk.resolve(saved);
            await vi.advanceTimersByTimeAsync(0);
            expect(helper.restoringDefault).toBe(false);
            expect(onData).toHaveBeenCalledExactlyOnceWith(saved.data);
            expect(onEvents).toHaveBeenCalledOnce();
            expect(cacheSet).not.toHaveBeenCalled();

            last.resolve(empty('DERProgramList'));
            await vi.advanceTimersByTimeAsync(0);
            expect(onData).toHaveBeenCalledTimes(2);
            expect(cacheSet).toHaveBeenCalledOnce();
            const program = 'data.0.derProgramList.0';
            expect(cacheSet.mock.lastCall?.[0]).toHaveProperty(
                program + '.defaultDerControl.derControlBase.opModExpLimW',
                { multiplier: 2, value: 15 },
            );
            expect(cacheSet.mock.lastCall?.[0]).not.toHaveProperty(
                program + '.derControls',
            );
            expect(onData.mock.lastCall).toHaveProperty(
                '0.0.derProgramList.0.derControls.0',
            );
        },
    );

    it('ignores late disk data after confirmed removal, even with no programs left', async () => {
        const disk = Promise.withResolvers<typeof saved>();
        cacheGet.mockReturnValueOnce(disk.promise);
        vi.spyOn(sep2Client, 'get').mockResolvedValue(
            empty('FunctionSetAssignmentsList'),
        );
        start();
        await vi.advanceTimersByTimeAsync(0);
        expect(helper.restoringDefault).toBe(false);
        disk.resolve(saved);
        await vi.advanceTimersByTimeAsync(0);
        expect(onData).toHaveBeenCalledExactlyOnceWith([]);
        expect(cacheSet).toHaveBeenCalledWith(
            expect.objectContaining({ data: [] }),
        );
    });

    it('keeps a default on an empty linked response and accepts explicit link removal', async () => {
        let linked = true;
        vi.spyOn(sep2Client, 'get').mockImplementation((href) => {
            if (href === '/fsa') return xml('getEdev__EQLDEV3_fsa');
            if (href.endsWith('/1/derp'))
                return Promise.resolve(empty('DERProgramList'));
            if (href.endsWith('/2/derp'))
                return xml(
                    linked
                        ? 'getEdev__EQLDEV3_fsa_2_derp'
                        : 'getEdev__EQLDEV3_fsa_1_derp',
                );
            if (href.endsWith('/dderc')) return Promise.resolve(null);
            return Promise.resolve(empty('DERControlList'));
        });
        start();
        await vi.advanceTimersByTimeAsync(0);
        expect(onData).toHaveBeenCalledExactlyOnceWith(saved.data);
        expect(cacheSet).not.toHaveBeenCalled();
        linked = false;
        await vi.advanceTimersByTimeAsync(301_000);
        expect(cacheSet).toHaveBeenCalledOnce();
        expect(JSON.stringify(cacheSet.mock.lastCall)).not.toContain(
            'defaultDerControl',
        );
    });

    it('does not start competing child requests or commit a retired program link', async () => {
        const pending = Promise.withResolvers<unknown>();
        const requests = vi.fn(() => pending.promise);
        let relocated = false;
        vi.spyOn(sep2Client, 'get').mockImplementation((href) => {
            if (href === '/fsa') {
                const list = getMockFile('getEdev__EQLDEV3_fsa.xml');
                return parseStringPromise(
                    relocated ? list.replace('/2/derp', '/new') : list,
                );
            }
            if (href.endsWith('/2/derp'))
                return xml('getEdev__EQLDEV3_fsa_2_derp');
            if (href.endsWith('/dderc')) return requests();
            return Promise.resolve(empty('DERProgramList'));
        });
        start();
        await vi.advanceTimersByTimeAsync(302_000);
        expect(requests).toHaveBeenCalledOnce();
        expect(cacheSet).not.toHaveBeenCalled();
        relocated = true;
        await vi.advanceTimersByTimeAsync(298_000);
        expect(cacheSet).toHaveBeenCalledOnce();
        pending.resolve(await xml('getDerp_TESTPROG3_dderc'));
        await vi.advanceTimersByTimeAsync(0);
        expect(cacheSet).toHaveBeenCalledOnce();
    });

    it.each([{ lfdi: 'other' }, { scope: 'different network or site' }])(
        'rejects a mismatched snapshot %o',
        async (mismatch) => {
            cacheGet.mockResolvedValue({ ...saved, ...mismatch });
            vi.spyOn(sep2Client, 'get').mockImplementation(
                () => new Promise(() => {}),
            );
            start();
            await vi.advanceTimersByTimeAsync(0);
            expect(helper.restoringDefault).toBe(false);
            expect(onData).not.toHaveBeenCalled();
        },
    );
});
