import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
} from 'vitest';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import loginBasicJson from '../../../tests/tesla/powerwall2/mocks/loginBasic.json' with { type: 'json' };
import metersAggregatesJson from '../../../tests/tesla/powerwall2/mocks/metersAggregates.json' with { type: 'json' };
import metersSiteSinglePhaseJson from '../../../tests/tesla/powerwall2/mocks/metersSiteSinglePhase.json' with { type: 'json' };
import metersSiteThreePhaseJson from '../../../tests/tesla/powerwall2/mocks/metersSiteThreePhase.json' with { type: 'json' };
import { Powerwall2Client } from './client.js';

describe('Powerwall2Client', () => {
    const mockIp = '192.168.1.123';

    const mockRestHandlers = [
        http.post(`https://${mockIp}/api/login/Basic`, () => {
            return HttpResponse.json(loginBasicJson);
        }),

        http.get(`https://${mockIp}/api/meters/aggregates`, () => {
            return HttpResponse.json(metersAggregatesJson);
        }),

        http.get(`https://${mockIp}/api/system_status/soe`, () => {
            return HttpResponse.json({ percentage: 80.87499075192977 });
        }),

        http.get(`https://${mockIp}/api/meters/site`, () => {
            return HttpResponse.json(metersSiteThreePhaseJson);
        }),
    ];

    const mockServer = setupServer(...mockRestHandlers);

    // Start server before all tests
    beforeAll(() => mockServer.listen({ onUnhandledRequest: 'error' }));

    let power2Client: Powerwall2Client;

    beforeEach(() => {
        power2Client = new Powerwall2Client({
            ip: mockIp,
            password: 'testpassword',
            timeoutSeconds: 5,
        });
    });

    afterEach(() => mockServer.resetHandlers());

    //  Close server after all tests
    afterAll(() => mockServer.close());

    it('can get meter aggregates', async () => {
        const result = await power2Client.getMeterAggregates({
            signal: AbortSignal.timeout(1000),
        });

        expect(result.site.frequency).toBe(50);
    });

    it('can get state of energy', async () => {
        const result = await power2Client.getSoe({
            signal: AbortSignal.timeout(1000),
        });

        expect(result.percentage).toBe(80.87499075192977);
    });

    it('refreshes the token after a non-JSON authorization error', async () => {
        const signal = new AbortController().signal;
        await power2Client.getSoe({ signal });

        let refreshes = 0;
        const cookies: (string | null)[] = [];
        mockServer.use(
            http.post(`https://${mockIp}/api/login/Basic`, () => {
                refreshes++;
                return HttpResponse.json({ token: 'refreshed' });
            }),
            http.get(
                `https://${mockIp}/api/system_status/soe`,
                ({ request }) => {
                    const cookie = request.headers.get('cookie');
                    cookies.push(cookie);
                    return cookie === 'AuthCookie=refreshed'
                        ? HttpResponse.json({ percentage: 80 })
                        : HttpResponse.text('Unauthorized', { status: 401 });
                },
            ),
        );

        await expect(power2Client.getSoe({ signal })).resolves.toEqual({
            percentage: 80,
        });
        expect(refreshes).toBe(1);
        expect(cookies).toEqual([
            `AuthCookie=${loginBasicJson.token}`,
            'AuthCookie=refreshed',
        ]);
    });

    it('can get meter site for three phase', async () => {
        const result = await power2Client.getMetersSite({
            signal: AbortSignal.timeout(1000),
        });

        expect(result[0]?.Cached_readings.reactive_power_a).toBe(-770);
        expect(result[0]?.Cached_readings.reactive_power_b).toBe(-440);
    });

    it('can get meter site for single phase', async () => {
        mockServer.use(
            http.get(`https://${mockIp}/api/meters/site`, () => {
                return HttpResponse.json(metersSiteSinglePhaseJson);
            }),
        );

        const result = await power2Client.getMetersSite({
            signal: AbortSignal.timeout(1000),
        });

        expect(result[0]?.Cached_readings.reactive_power_a).toBe(-600);
        expect(result[0]?.Cached_readings.reactive_power_b).toBe(undefined);
    });
});
