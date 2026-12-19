import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { PollRate } from '../models/pollRate.js';
import { SEP2Client } from '../client.js';
import { mockCert, mockKey } from '../../../tests/sep2/cert.js';
import { PollableResource } from './pollableResource.js';

type MockResponse = {
    hello: string;
    pollRate: PollRate;
};

const sep2Client = new SEP2Client({
    host: 'http://example.com',
    cert: mockCert,
    key: mockKey,
    pen: '12345',
});

describe('PollableResource', () => {
    beforeEach(() => {
        // tell vitest we use mocked time
        vi.useFakeTimers();
    });

    afterEach(() => {
        // restoring date after each test run
        vi.useRealTimers();
    });

    it('should emit data event with response', async () => {
        const mockResponse: MockResponse = {
            hello: 'world',
            pollRate: 10,
        };

        class MockPollableResource extends PollableResource<MockResponse> {
            // oxlint-disable-next-line @typescript-eslint/require-await
            async get(): Promise<MockResponse> {
                return mockResponse;
            }
        }

        const pollableResource = new MockPollableResource({
            client: sep2Client,
            url: 'http://example.com',
            defaultPollRateSeconds: 5,
        });

        const dataHandler = vi.fn();
        pollableResource.on('data', dataHandler);

        // Initial poll
        await vi.advanceTimersByTimeAsync(0);
        expect(dataHandler).toHaveBeenCalledTimes(1);
        expect(dataHandler).toHaveBeenCalledWith(mockResponse);

        // Subsequent poll after 10 seconds
        await vi.advanceTimersByTimeAsync(10 * 1000);
        expect(dataHandler).toHaveBeenCalledTimes(2);
        expect(dataHandler).toHaveBeenCalledWith(mockResponse);
    });

    it('should fallback to default poll rate if response does not contain poll rate', async () => {
        const mockResponse: MockResponse = {
            hello: 'world',
            pollRate: null,
        };

        class MockPollableResource extends PollableResource<MockResponse> {
            // oxlint-disable-next-line @typescript-eslint/require-await
            async get(): Promise<MockResponse> {
                return mockResponse;
            }
        }

        const pollableResource = new MockPollableResource({
            client: sep2Client,
            url: 'http://example.com',
            defaultPollRateSeconds: 5,
        });

        const dataHandler = vi.fn();
        pollableResource.on('data', dataHandler);

        // Initial poll
        await vi.advanceTimersByTimeAsync(0);
        expect(dataHandler).toHaveBeenCalledTimes(1);
        expect(dataHandler).toHaveBeenCalledWith(mockResponse);

        // Subsequent poll after 5 seconds
        await vi.advanceTimersByTimeAsync(5 * 1000);
        expect(dataHandler).toHaveBeenCalledTimes(2);
        expect(dataHandler).toHaveBeenCalledWith(mockResponse);
    });

    it('should adapt to changing poll rates', async () => {
        const mockResponse: MockResponse = {
            hello: 'world',
            pollRate: 10,
        };

        class MockPollableResource extends PollableResource<MockResponse> {
            // oxlint-disable-next-line @typescript-eslint/require-await
            async get(): Promise<MockResponse> {
                return mockResponse;
            }
        }

        const pollableResource = new MockPollableResource({
            client: sep2Client,
            url: 'http://example.com',
            defaultPollRateSeconds: 5,
        });

        const dataHandler = vi.fn();
        pollableResource.on('data', dataHandler);

        // Initial poll
        await vi.advanceTimersByTimeAsync(0);
        expect(dataHandler).toHaveBeenCalledTimes(1);
        expect(dataHandler).toHaveBeenCalledWith(mockResponse);

        // Change the response to have a different poll rate
        // this will take effect on the next poll
        vi.spyOn(pollableResource, 'get').mockResolvedValue({
            hello: 'world',
            pollRate: 2,
        });

        // Subsequent poll after 10 seconds
        await vi.advanceTimersByTimeAsync(10 * 1000);
        expect(dataHandler).toHaveBeenCalledTimes(2);
        expect(dataHandler).toHaveBeenCalledWith(mockResponse);

        // Subsequent poll after 2 seconds
        await vi.advanceTimersByTimeAsync(2 * 1000);
        expect(dataHandler).toHaveBeenCalledTimes(3);
        expect(dataHandler).toHaveBeenCalledWith(mockResponse);
    });

    it('should emit pollError event when poll fails', async () => {
        const mockResponse: MockResponse = {
            hello: 'world',
            pollRate: 10,
        };
        const mockError = new Error('boom');
        const getSpy = vi
            .fn<() => Promise<MockResponse>>()
            .mockRejectedValueOnce(mockError)
            .mockResolvedValueOnce(mockResponse);

        class MockPollableResource extends PollableResource<MockResponse> {
            async get(): Promise<MockResponse> {
                return getSpy();
            }
        }

        const pollableResource = new MockPollableResource({
            client: sep2Client,
            url: 'http://example.com',
            defaultPollRateSeconds: 5,
        });

        const dataHandler = vi.fn();
        const errorHandler = vi.fn();
        pollableResource.on('data', dataHandler);
        pollableResource.on('pollError', errorHandler);

        await vi.advanceTimersByTimeAsync(0);
        expect(errorHandler).toHaveBeenCalledTimes(1);
        expect(errorHandler).toHaveBeenCalledWith(mockError);
        expect(dataHandler).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(5 * 1000);
        expect(dataHandler).toHaveBeenCalledTimes(1);
        expect(dataHandler).toHaveBeenCalledWith(mockResponse);
    });

    it('should keep the last poll rate after a failed poll', async () => {
        const mockResponse: MockResponse = {
            hello: 'world',
            pollRate: 60,
        };
        const getSpy = vi
            .fn<() => Promise<MockResponse>>()
            .mockResolvedValueOnce(mockResponse)
            .mockRejectedValueOnce(new Error('Server unavailable'))
            .mockResolvedValue(mockResponse);

        class MockPollableResource extends PollableResource<MockResponse> {
            async get(): Promise<MockResponse> {
                return getSpy();
            }
        }

        const pollableResource = new MockPollableResource({
            client: sep2Client,
            url: 'http://example.com',
            defaultPollRateSeconds: 300,
        });

        await vi.advanceTimersByTimeAsync(60_000);
        expect(getSpy).toHaveBeenCalledTimes(2);

        await vi.advanceTimersByTimeAsync(59_999);
        expect(getSpy).toHaveBeenCalledTimes(2);

        await vi.advanceTimersByTimeAsync(1);
        expect(getSpy).toHaveBeenCalledTimes(3);
        pollableResource.destroy();
    });

    it('should cancel poll timer when destroy is called during a running poll', async () => {
        const mockResponse: MockResponse = {
            hello: 'world',
            pollRate: 10,
        };

        class MockPollableResource extends PollableResource<MockResponse> {
            async get(): Promise<MockResponse> {
                // delay to simulate a slow get
                await new Promise((resolve) => setTimeout(resolve, 10_000));

                return mockResponse;
            }
        }

        const pollableResource = new MockPollableResource({
            client: sep2Client,
            url: 'http://example.com',
            defaultPollRateSeconds: 5,
        });

        const dataHandler = vi.fn();
        pollableResource.on('data', dataHandler);

        // Immediately destroy while get is pending
        pollableResource.destroy();

        await vi.advanceTimersByTimeAsync(0);
        expect(dataHandler).toHaveBeenCalledTimes(0);

        // Advance time to ensure no further polls
        await vi.advanceTimersByTimeAsync(30_000);
        expect(dataHandler).toHaveBeenCalledTimes(0);
    });

    it('ignores an old completion after refresh and stops inside a data listener', async () => {
        const old = Promise.withResolvers<MockResponse>();
        const get = vi
            .fn<() => Promise<MockResponse>>()
            .mockReturnValueOnce(old.promise)
            .mockResolvedValue({ hello: 'fresh', pollRate: 1 });
        class Resource extends PollableResource<MockResponse> {
            get() {
                return get();
            }
        }
        const resource = new Resource({
            client: sep2Client,
            url: '/test',
            defaultPollRateSeconds: 5,
        });
        const data = vi.fn();
        resource.on('data', data);
        await resource.poll();
        old.resolve({ hello: 'old', pollRate: 30 });
        await vi.advanceTimersByTimeAsync(0);
        expect(data).toHaveBeenCalledOnce();
        expect(data).toHaveBeenCalledWith({ hello: 'fresh', pollRate: 1 });
        resource.once('data', () => resource.destroy());
        await vi.advanceTimersByTimeAsync(1_000);
        expect(vi.getTimerCount()).toBe(0);
        await resource.poll();
        await vi.advanceTimersByTimeAsync(30_000);
        expect(get).toHaveBeenCalledTimes(3);
    });
});
