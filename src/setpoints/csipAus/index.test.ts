import { parseStringPromise } from 'xml2js';
import { getMockFile } from '../../sep2/helpers/mocks.js';
import { afterEach, expect, it, vi } from 'vitest';
import { generateMockDERControl } from '../../../tests/sep2/DERControl.js';
import { generateMockDERProgram } from '../../../tests/sep2/DERProgram.js';
import { generateMockFunctionSetAssignments } from '../../../tests/sep2/FunctionSetAssignments.js';
import { mockCert, mockKey } from '../../../tests/sep2/cert.js';
import { SEP2Client } from '../../sep2/client.js';
import { CsipAusSetpoint } from './index.js';

vi.mock('../../helpers/sep2Cert.js', () => ({
    getSep2Certificate: () => ({ cert: mockCert, key: mockKey }),
}));

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
});

it('exposes default limits while an import event is active', () => {
    vi.useFakeTimers();
    const start = new Date('2026-01-01T00:00:00Z');
    vi.setSystemTime(start);
    vi.spyOn(SEP2Client.prototype, 'get').mockImplementation(
        () => new Promise(() => {}),
    );
    vi.spyOn(SEP2Client.prototype, 'post').mockResolvedValue({} as never);

    const setpoint = new CsipAusSetpoint({
        csipAusConfig: {
            host: 'https://example.com',
            dcapUri: '/dcap',
            fixedDefault: { exportLimitWatts: 1500, importLimitWatts: 1000 },
        },
    });

    try {
        expect(setpoint.getDefaultLimits()).toEqual({
            source: 'fixedDefault',
            opModExpLimW: 1500,
            opModImpLimW: 1000,
        });

        setpoint.updateSep2ControlsData({
            activeOrScheduledControls: [
                {
                    fsa: generateMockFunctionSetAssignments({}),
                    program: generateMockDERProgram({}),
                    control: generateMockDERControl({
                        interval: { start, duration: 60 },
                        derControlBase: {
                            opModImpLimW: { value: 5, multiplier: 3 },
                        },
                    }),
                },
            ],
            fallbackControl: {
                type: 'default',
                data: {
                    defaultControl: {
                        mRID: 'default',
                        subscribable: false,
                        derControlBase: {
                            opModImpLimW: { value: 0, multiplier: 0 },
                            opModGenLimW: { value: 2, multiplier: 3 },
                            opModEnergize: false,
                        },
                    },
                },
            },
        });

        expect(setpoint.getInverterControlLimit().opModImpLimW).toBe(5000);
        expect(JSON.parse(JSON.stringify(setpoint.getDefaultLimits()))).toEqual(
            {
                source: 'defaultDerControl',
                opModImpLimW: 0,
                opModGenLimW: 2000,
                opModEnergize: false,
            },
        );
    } finally {
        setpoint.destroy();
    }
});

it('coalesces forbidden responses and cancels the next rediscovery on shutdown', async () => {
    vi.useFakeTimers();
    const capability = (await parseStringPromise(
        getMockFile('getDcap.xml'),
    )) as unknown;
    const get = vi
        .spyOn(SEP2Client.prototype, 'get')
        .mockResolvedValueOnce(capability)
        .mockImplementation(() => new Promise(() => {}));
    const setpoint = new CsipAusSetpoint({
        csipAusConfig: { host: 'https://example.com', dcapUri: '/dcap' },
    });
    const client = get.mock.contexts[0] as SEP2Client;
    const forbidden = () =>
        client.emit('forbiddenError', { options: { method: 'GET' } } as never);
    const discoveryCount = () =>
        get.mock.calls.filter(([href]) => href === '/dcap').length;
    await vi.advanceTimersByTimeAsync(0);
    expect(setpoint.getStatus().connected).toBe(true);
    forbidden();
    forbidden();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(discoveryCount()).toBe(1);
    expect(setpoint.getStatus().connected).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(discoveryCount()).toBe(2);
    expect(setpoint.getStatus().connected).toBe(false);
    forbidden();
    setpoint.destroy();
    setpoint.destroy();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(discoveryCount()).toBe(2);
});
