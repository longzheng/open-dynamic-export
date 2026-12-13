import {
    InverterController,
    type InverterConfiguration,
} from '../../coordinator/helpers/inverterController.js';
import { parseStringPromise } from 'xml2js';
import { getMockFile } from '../../sep2/helpers/mocks.js';
import { afterEach, expect, it, vi } from 'vitest';
import { generateMockDERControl } from '../../../tests/sep2/DERControl.js';
import { generateMockDERProgram } from '../../../tests/sep2/DERProgram.js';
import { generateMockFunctionSetAssignments } from '../../../tests/sep2/FunctionSetAssignments.js';
import { mockCert, mockKey } from '../../../tests/sep2/cert.js';
import { SEP2Client } from '../../sep2/client.js';
import { CsipAusSetpoint } from './index.js';

const readCache = vi.hoisted(() => vi.fn().mockResolvedValue(null));
vi.mock(import('fs/promises'), async (importOriginal) => ({
    ...(await importOriginal()),
    readFile: readCache,
    writeFile: vi.fn().mockResolvedValue(undefined),
    rename: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../helpers/sep2Cert.js', () => ({
    getSep2Certificate: () => ({ cert: mockCert, key: mockKey }),
}));

afterEach(() => {
    readCache.mockResolvedValue(null);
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
    expect(setpoint.getDiagnostics().lastDeviceCapabilityPollAt).toEqual(
        new Date(),
    );
    forbidden();
    forbidden();
    expect(setpoint.getDiagnostics().rediscoveryPending).toBe(true);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(discoveryCount()).toBe(1);
    expect(setpoint.getStatus().connected).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(discoveryCount()).toBe(2);
    expect(setpoint.getStatus().connected).toBe(false);
    expect(setpoint.getDiagnostics().rediscoveryPending).toBe(false);
    forbidden();
    setpoint.destroy();
    setpoint.destroy();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(discoveryCount()).toBe(2);
});

it('waits for a saved default before dispatch and never replays cached events', async () => {
    vi.useFakeTimers();
    const disk = Promise.withResolvers<string>();
    readCache.mockImplementation((path: string) =>
        path.endsWith('cache_functionSetAssignmentsList.json')
            ? disk.promise
            : Promise.resolve(null),
    );
    const get = vi
        .spyOn(SEP2Client.prototype, 'get')
        .mockImplementation(() => new Promise(() => {}));
    const post = vi
        .spyOn(SEP2Client.prototype, 'post')
        .mockResolvedValue({} as never);
    const csipAus = new CsipAusSetpoint({
        csipAusConfig: {
            host: 'https://example.com',
            dcapUri: '/dcap',
            fixedDefault: { exportLimitWatts: 3000, importLimitWatts: 1000 },
        },
    });
    const client = get.mock.contexts[0] as SEP2Client;
    const onControl = vi
        .fn<(command: InverterConfiguration) => Promise<void>>()
        .mockResolvedValue(undefined);
    const controller = new InverterController({
        config: {
            inverterControl: { sampleSeconds: 10, intervalSeconds: 1 },
        } as never,
        setpoints: {
            csipAus,
            fixed: null,
            mqtt: null,
            twoWayTariff: null,
            negativeFeedIn: null,
        },
        publish: {
            onActiveInverterControlLimit: vi.fn(),
            onCsipAus: vi.fn(),
        } as never,
        onControl,
    });

    try {
        const sample = {
            date: new Date(),
            realPower: { type: 'noPhase', net: 0 },
        };
        controller.updateSiteSample(sample as never);
        controller.updateDerSample({
            ...sample,
            nameplate: { maxW: 10000 },
            invertersCount: 1,
        } as never);
        await vi.advanceTimersByTimeAsync(1500);
        expect(controller.getControlLimits).toBeNull();
        expect(onControl).not.toHaveBeenCalled();

        // Previous releases stored the whole graph including a 10 kW event.
        disk.resolve(
            JSON.stringify({
                lfdi: client.lfdi,
                data: [
                    {
                        functionSetAssignments:
                            generateMockFunctionSetAssignments({}),
                        derProgramList: [
                            {
                                program: {
                                    ...generateMockDERProgram({ primacy: 2 }),
                                    mRID: 'competing',
                                },
                                defaultDerControl: {
                                    mRID: 'competing-default',
                                    subscribable: false,
                                    derControlBase: { opModConnect: false },
                                },
                            },
                            {
                                program: {
                                    ...generateMockDERProgram({ primacy: 1 }),
                                    mRID: 'preferred',
                                },
                                defaultDerControl: {
                                    mRID: 'default',
                                    subscribable: false,
                                    setGradW: 27,
                                    derControlBase: {
                                        opModExpLimW: {
                                            value: 15,
                                            multiplier: 2,
                                        },
                                    },
                                },
                                derControls: [
                                    generateMockDERControl({
                                        interval: {
                                            start: new Date(Date.now() - 1000),
                                            duration: 60,
                                        },
                                    }),
                                    generateMockDERControl({
                                        interval: {
                                            start: new Date(Date.now() + 60000),
                                            duration: 60,
                                        },
                                    }),
                                ],
                            },
                        ],
                    },
                ],
            }),
        );
        await vi.advanceTimersByTimeAsync(500);
        expect(onControl).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                type: 'limit',
                targetSolarWatts: 1500,
            }),
        );
        expect(csipAus.getSetGradW()).toBe(27);
        expect(csipAus.getDiagnostics()).toMatchObject({
            controlsDataSource: 'cache',
            lastDerProgramPollAt: null,
            restoringDefault: false,
            programs: [
                {
                    mRID: 'preferred',
                    primacy: 1,
                    selectedDefault: true,
                    eventCount: 0,
                },
                {
                    mRID: 'competing',
                    primacy: 2,
                    selectedDefault: false,
                    eventCount: 0,
                },
            ],
        });
        expect(csipAus.getControlSchedules().opModExpLimW).toEqual([]);
        expect(post).not.toHaveBeenCalled();
    } finally {
        controller.destroy();
        csipAus.destroy();
    }
});

it.each([
    ['opModConnect', 'opModEnergize', 'disconnect'],
    ['opModEnergize', 'opModConnect', 'deenergize'],
] as const)(
    'enforces %s across an overlapping %s event without meter data',
    async (first, second, initial) => {
        vi.useFakeTimers();
        vi.spyOn(SEP2Client.prototype, 'get').mockImplementation(
            () => new Promise(() => {}),
        );
        vi.spyOn(SEP2Client.prototype, 'post').mockResolvedValue({} as never);
        const csipAus = new CsipAusSetpoint({
            csipAusConfig: { host: 'https://example.com', dcapUri: '/dcap' },
        });
        await vi.advanceTimersByTimeAsync(0);
        const event = (
            key: typeof first,
            offset: number,
            duration: number,
        ) => ({
            fsa: generateMockFunctionSetAssignments({}),
            program: generateMockDERProgram({}),
            control: generateMockDERControl({
                interval: { start: new Date(Date.now() + offset), duration },
                derControlBase: { [key]: false },
            }),
        });
        csipAus.updateSep2ControlsData({
            activeOrScheduledControls: [
                event(first, 0, 6),
                event(second, 2000, 2),
            ],
            fallbackControl: { type: 'none' },
        });
        const onControl = vi
            .fn<(command: InverterConfiguration) => Promise<void>>()
            .mockResolvedValue(undefined);
        const controller = new InverterController({
            config: {
                inverterControl: { sampleSeconds: 1, intervalSeconds: 1 },
            } as never,
            setpoints: {
                csipAus,
                fixed: null,
                mqtt: null,
                twoWayTariff: null,
                negativeFeedIn: null,
            },
            publish: {
                onActiveInverterControlLimit: vi.fn(),
                onCsipAus: vi.fn(),
            } as never,
            onControl,
        });
        try {
            await vi.advanceTimersByTimeAsync(7000);
            // Both commands are reasserted each second. Once they expire,
            // missing measurements must prevent a return to power regulation.
            expect(onControl.mock.calls.map(([command]) => command)).toEqual(
                [
                    initial,
                    initial,
                    'disconnect',
                    'disconnect',
                    initial,
                    initial,
                ].map((type) => ({ type })),
            );
            csipAus.updateSep2ControlsData({
                activeOrScheduledControls: [event(second, 0, 2)],
                fallbackControl: {
                    type: 'default',
                    data: {
                        defaultControl: {
                            mRID: 'default',
                            subscribable: false,
                            derControlBase: { [first]: false },
                        },
                    },
                },
            });
            await vi.advanceTimersByTimeAsync(1000);
            expect(onControl).toHaveBeenNthCalledWith(7, {
                type: 'disconnect',
            });
            await vi.advanceTimersByTimeAsync(1000);
            expect(onControl).toHaveBeenNthCalledWith(8, { type: initial });
        } finally {
            controller.destroy();
            csipAus.destroy();
        }
    },
);
