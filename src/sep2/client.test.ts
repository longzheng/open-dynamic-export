import {
    beforeAll,
    it,
    expect,
    describe,
    afterAll,
    vi,
    beforeEach,
    afterEach,
} from 'vitest';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { mockCert, mockKey } from '../../tests/sep2/cert.js';
import { RoleFlagsType } from './models/roleFlagsType.js';
import { SEP2Client } from './client.js';

let sep2Client: SEP2Client;

const server = setupServer();

beforeAll(() => {
    server.listen();

    sep2Client = new SEP2Client({
        host: 'http://example.com',
        cert: mockCert,
        key: mockKey,
        pen: '12345',
    });
});

afterAll(() => {
    server.close();
});

const lfdi = 'B9A8A75E324D2312AD09F8DAF9C1295A3CE4142E';

describe('generateUsagePointMrid', () => {
    it('should generate usage point MRID for site', () => {
        const result = sep2Client.generateUsagePointMrid(
            lfdi,
            RoleFlagsType.isMirror | RoleFlagsType.isPremisesAggregationPoint,
        );

        expect(result).toBe('B9A8A75E324D2312AD09F80300012345');
    });

    it('should generate usage point MRID for DER', () => {
        const result = sep2Client.generateUsagePointMrid(
            lfdi,
            RoleFlagsType.isMirror |
                RoleFlagsType.isDER |
                RoleFlagsType.isSubmeter,
        );

        expect(result).toBe('B9A8A75E324D2312AD09F84900012345');
    });
});

describe('generateMeterReadingMrid', () => {
    it('should generate meter reading MRID with PEN', () => {
        const result = sep2Client.generateMeterReadingMrid({
            roleFlags:
                RoleFlagsType.isMirror |
                RoleFlagsType.isDER |
                RoleFlagsType.isSubmeter,
            description: 'Average Real Power (W)',
        });

        expect(result).toContain('00012345');
    });

    it('should generate meter reading MRID based on roleFlags', () => {
        const result = sep2Client.generateMeterReadingMrid({
            roleFlags:
                RoleFlagsType.isMirror |
                RoleFlagsType.isDER |
                RoleFlagsType.isSubmeter,
            description: 'Average Real Power (W)',
        });
        const result2 = sep2Client.generateMeterReadingMrid({
            roleFlags:
                RoleFlagsType.isMirror |
                RoleFlagsType.isPremisesAggregationPoint,
            description: 'Average Real Power (W)',
        });

        expect(result).toBe('FC5ACDBAD6E6F0362CC0C14900012345');
        expect(result).not.toBe(result2);
    });

    it('should generate meter reading MRID based on description hash', () => {
        const result = sep2Client.generateMeterReadingMrid({
            roleFlags:
                RoleFlagsType.isMirror |
                RoleFlagsType.isPremisesAggregationPoint,
            description: 'Average Real Power (W)',
        });
        const result2 = sep2Client.generateMeterReadingMrid({
            roleFlags:
                RoleFlagsType.isMirror |
                RoleFlagsType.isPremisesAggregationPoint,
            description: 'Minimum Real Power (W)',
        });

        expect(result).toBe('FC5ACDBAD6E6F0362CC0C10300012345');
        expect(result).not.toBe(result2);
    });
});

describe('request retries', () => {
    let failThreeRequestCount = 0;

    beforeEach(() => {
        failThreeRequestCount = 0;

        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('should retry on failure', async () => {
        server.use(
            http.get(
                'http://example.com/failonce',
                () => {
                    failThreeRequestCount++;

                    return new HttpResponse(null, { status: 503 });
                },
                {
                    once: true,
                },
            ),
            http.get('http://example.com/failonce', () => {
                failThreeRequestCount++;

                return HttpResponse.xml();
            }),
        );

        // don't run promise with await because we want to test the delay inside the promise
        let result;
        void sep2Client.get('/failonce').then((res) => (result = res));

        // no retry yet
        await vi.advanceTimersByTimeAsync(50);
        expect(failThreeRequestCount).toBe(1);

        // after one retry
        await vi.advanceTimersByTimeAsync(500);
        expect(failThreeRequestCount).toBe(2);

        expect(result).toEqual(null);
    });

    it('should use exponential delay', async () => {
        failThreeRequestCount = 0;

        server.use(
            http.get(
                'http://example.com/failthree',
                () => {
                    failThreeRequestCount++;

                    return new HttpResponse(null, { status: 503 });
                },
                {
                    once: true,
                },
            ),
            http.get(
                'http://example.com/failthree',
                () => {
                    failThreeRequestCount++;

                    return new HttpResponse(null, { status: 503 });
                },
                {
                    once: true,
                },
            ),
            http.get(
                'http://example.com/failthree',
                () => {
                    failThreeRequestCount++;

                    return new HttpResponse(null, { status: 503 });
                },
                {
                    once: true,
                },
            ),
            http.get('http://example.com/failthree', () => {
                failThreeRequestCount++;

                return HttpResponse.xml();
            }),
        );

        // don't run promise with await because we want to test the delay inside the promise
        let result;
        void sep2Client.get('/failthree').then((res) => (result = res));

        // no retry yet
        await vi.advanceTimersByTimeAsync(0);
        expect(failThreeRequestCount).toBe(1);

        // linear retry
        await vi.advanceTimersByTimeAsync(100);
        expect(failThreeRequestCount).toBe(1);

        // exponential
        await vi.advanceTimersByTimeAsync(300);
        expect(failThreeRequestCount).toBe(2);

        await vi.advanceTimersByTimeAsync(500);
        expect(failThreeRequestCount).toBe(3);

        await vi.advanceTimersByTimeAsync(1000);
        expect(failThreeRequestCount).toBe(4);

        expect(result).toEqual(null);
    });

    it('honors Retry-After when retrying a PUT', async () => {
        let attempts = 0;
        server.use(
            http.put('http://example.com/retry-put', () => {
                attempts++;
                return attempts === 1
                    ? new HttpResponse(null, {
                          status: 429,
                          headers: { 'Retry-After': '1' },
                      })
                    : new HttpResponse(null, { status: 204 });
            }),
        );

        const request = sep2Client.put('/retry-put', '<x/>');
        await vi.advanceTimersByTimeAsync(950);
        expect(attempts).toBe(1);

        await vi.advanceTimersByTimeAsync(300);
        expect(attempts).toBe(2);
        await expect(request).resolves.toMatchObject({ statusCode: 204 });
    });

    it('retries a failed POST response only when opted in', async () => {
        let attempts = 0;
        server.use(
            http.post('http://example.com/retry-post', () => {
                attempts++;
                return new HttpResponse(null, {
                    status: attempts < 3 ? 503 : 201,
                });
            }),
        );

        await expect(sep2Client.post('/retry-post', '<x/>')).rejects.toThrow();
        expect(attempts).toBe(1);

        const request = sep2Client.post('/retry-post', '<x/>', {
            retry: 'idempotent',
        });
        await vi.advanceTimersByTimeAsync(250);
        expect(attempts).toBe(3);
        await expect(request).resolves.toMatchObject({ statusCode: 201 });
    });

    it('retries control responses with backoff and preserves the original body', async () => {
        const bodies: string[] = [];
        server.use(
            http.post('http://example.com/control', async ({ request }) => {
                bodies.push(await request.text());
                return new HttpResponse(null, {
                    status: bodies.length === 1 ? 503 : 201,
                });
            }),
        );
        const result = sep2Client.post('/control', '<response/>', {
            retry: { until: new Date(Date.now() + 300_000) },
        });
        await vi.advanceTimersByTimeAsync(9_999);
        expect(bodies).toEqual(['<response/>']);
        await vi.advanceTimersByTimeAsync(2_001);
        await expect(result).resolves.toMatchObject({ statusCode: 201 });
        expect(bodies).toEqual(['<response/>', '<response/>']);
    });

    it('does not add jitter to a server delay close to the deadline', async () => {
        const random = vi.spyOn(Math, 'random').mockReturnValue(0.9);
        const attempts: number[] = [];
        server.use(
            http.post('http://example.com/limited', () => {
                attempts.push(Date.now());
                return attempts.length === 1
                    ? new HttpResponse(null, {
                          status: 429,
                          headers: { 'Retry-After': '270' },
                      })
                    : new HttpResponse(null, { status: 201 });
            }),
        );
        try {
            const request = sep2Client.post('/limited', '<response/>', {
                retry: { until: new Date(Date.now() + 300_000) },
            });
            const success = expect(request).resolves.toMatchObject({
                statusCode: 201,
            });
            await vi.advanceTimersByTimeAsync(270_000);
            await success;
            expect(attempts[1]! - attempts[0]!).toBe(270_000);
        } finally {
            random.mockRestore();
        }
    });

    it('checks expiry again when a scheduled retry wakes after a clock jump', async () => {
        const attempt = vi.fn(() => new HttpResponse(null, { status: 503 }));
        server.use(http.post('http://example.com/clock-jump', attempt));
        const request = sep2Client.post('/clock-jump', '<response/>', {
            retry: { until: new Date(Date.now() + 16_000), eventStarted: true },
        });
        const expired = expect(request).rejects.toThrow('retry window expired');
        await vi.advanceTimersByTimeAsync(100);
        expect(attempt).toHaveBeenCalledTimes(1);
        vi.setSystemTime(Date.now() + 30_000);
        await vi.advanceTimersByTimeAsync(12_000);
        await expired;
        expect(attempt).toHaveBeenCalledTimes(1);
    });

    it('leaves forbidden control responses to discovery without retrying the old address', async () => {
        const forbidden = vi.fn();
        sep2Client.once('forbiddenError', forbidden);
        server.use(
            http.post(
                'http://example.com/old-response',
                () => new HttpResponse(null, { status: 403 }),
            ),
        );
        await expect(
            sep2Client.post('/old-response', '<response/>', {
                retry: {
                    until: new Date(Date.now() + 300_000),
                    eventStarted: true,
                },
            }),
        ).rejects.toThrow();
        expect(forbidden).toHaveBeenCalledTimes(1);
    });

    it('does not schedule a POST retry after the control event ends', async () => {
        let attempts = 0;
        server.use(
            http.post('http://example.com/short-event', () => {
                attempts++;
                return new HttpResponse(null, { status: 503 });
            }),
        );

        await expect(
            sep2Client.post('/short-event', '<x/>', {
                retry: { until: new Date(Date.now() + 100) },
            }),
        ).rejects.toThrow();
        expect(attempts).toBe(1);
    });
});

describe('forbiddenError', () => {
    it('should emit forbiddenError and still reject on 403', async () => {
        server.use(
            http.put('http://example.com/forbidden', () =>
                HttpResponse.xml(
                    '<Error xmlns="urn:ieee:std:2030.5:ns"><reasonCode>0</reasonCode><message>not scoped to access this resource</message></Error>',
                    { status: 403 },
                ),
            ),
        );

        const forbiddenError = vi.fn();
        sep2Client.on('forbiddenError', forbiddenError);

        await expect(sep2Client.put('/forbidden', '<x/>')).rejects.toThrow();

        expect(forbiddenError).toHaveBeenCalledTimes(1);
        expect(forbiddenError.mock.calls[0]![0].response.statusCode).toBe(403);

        sep2Client.off('forbiddenError', forbiddenError);
    });

    it('should not emit forbiddenError for other error statuses', async () => {
        server.use(
            http.get('http://example.com/missing', () =>
                HttpResponse.xml('', { status: 404 }),
            ),
        );

        const forbiddenError = vi.fn();
        sep2Client.on('forbiddenError', forbiddenError);

        await expect(sep2Client.get('/missing')).rejects.toThrow();

        expect(forbiddenError).not.toHaveBeenCalled();

        sep2Client.off('forbiddenError', forbiddenError);
    });
});
