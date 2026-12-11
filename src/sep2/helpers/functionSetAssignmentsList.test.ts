import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mockCert, mockKey } from '../../../tests/sep2/cert.js';
import { SEP2Client } from '../client.js';
import { FunctionSetAssignmentsListHelper } from './functionSetAssignmentsList.js';

const { cacheGet } = vi.hoisted(() => ({ cacheGet: vi.fn() }));

vi.mock('../../helpers/fileCache.js', () => ({
    createFileCache: () => ({
        get: cacheGet,
        set: vi.fn().mockResolvedValue(undefined),
    }),
}));

const sep2Client = new SEP2Client({
    host: 'http://example.com',
    cert: mockCert,
    key: mockKey,
    pen: '12345',
});

beforeEach(() => {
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
