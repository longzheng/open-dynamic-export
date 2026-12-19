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

it('falls back to the configured GEN-10 default when an empty peer is listed first', async () => {
    vi.useFakeTimers();
    const start = Math.floor(Date.now() / 1000);
    let exportWatts = 3000;
    const power = (watts: number) =>
        `<csipaus:opModExpLimW><multiplier>0</multiplier><value>${watts}</value></csipaus:opModExpLimW>`;
    vi.spyOn(SEP2Client.prototype, 'get').mockImplementation(function (
        this: SEP2Client,
        href,
    ) {
        if (href === '/dcap')
            return parseStringPromise(getMockFile('getDcap.xml'));
        if (href === '/api/v2/edev')
            return parseStringPromise(`
                <EndDeviceList href="/api/v2/edev" all="1" results="1">
                    <EndDevice href="/device">
                        <lFDI>${this.lfdi}</lFDI><sFDI>${this.sfdi}</sFDI>
                        <changedTime>${start}</changedTime>
                        <FunctionSetAssignmentsListLink href="/fsa"/>
                    </EndDevice>
                </EndDeviceList>`);
        if (href === '/fsa')
            return parseStringPromise(getMockFile('getEdev__EQLDEV3_fsa.xml'));
        if (href.endsWith('/1/derp'))
            return parseStringPromise(`
                <DERProgramList href="${href}" all="2" results="2" pollRate="60">
                    <DERProgram href="/5">
                        <mRID>5</mRID><DefaultDERControlLink href="/5/default"/><primacy>1</primacy>
                    </DERProgram>
                    <DERProgram href="/1">
                        <mRID>1</mRID><DefaultDERControlLink href="/1/default"/><primacy>1</primacy>
                    </DERProgram>
                </DERProgramList>`);
        if (href.endsWith('/2/derp'))
            return parseStringPromise(`
                <DERProgramList href="${href}" all="1" results="1">
                    <DERProgram href="/6">
                        <mRID>6</mRID><DefaultDERControlLink href="/6/default"/>
                        <DERControlListLink href="/events"/><primacy>2</primacy>
                    </DERProgram>
                </DERProgramList>`);
        if (href === '/5/default')
            return parseStringPromise(`
                <DefaultDERControl href="${href}"><mRID>D5</mRID><DERControlBase/></DefaultDERControl>`);
        if (href === '/1/default' || href === '/6/default')
            return parseStringPromise(`
                <DefaultDERControl href="${href}" xmlns:csipaus="https://csipaus.org/ns">
                    <mRID>${href === '/1/default' ? 'D1' : 'D6'}</mRID>
                    <DERControlBase>${power(href === '/1/default' ? exportWatts : 2000)}</DERControlBase>
                    <setGradW>167</setGradW>
                </DefaultDERControl>`);
        if (href === '/events')
            return parseStringPromise(`
                <DERControlList href="${href}" all="1" results="1" xmlns:csipaus="https://csipaus.org/ns">
                    <DERControl href="/events/3" responseRequired="00">
                        <mRID>03</mRID><creationTime>${start}</creationTime>
                        <EventStatus>
                            <currentStatus>1</currentStatus>
                            <dateTime>${start}</dateTime>
                            <potentiallySuperseded>false</potentiallySuperseded>
                        </EventStatus>
                        <interval><duration>10</duration><start>${start}</start></interval>
                        <DERControlBase>${power(20000)}</DERControlBase>
                    </DERControl>
                </DERControlList>`);
        return new Promise(() => {});
    });
    const setpoint = new CsipAusSetpoint({
        csipAusConfig: { host: 'https://example.com', dcapUri: '/dcap' },
    });
    try {
        await vi.advanceTimersByTimeAsync(0);
        expect(setpoint.getInverterControlLimit().opModExpLimW).toBe(20000);
        expect(setpoint.getDiagnostics().programs).toMatchObject([
            { mRID: '5', selectedDefault: false },
            { mRID: '1', selectedDefault: true },
            { mRID: '6', selectedDefault: false },
        ]);
        expect(setpoint.getDefaultLimits()?.opModExpLimW).toBe(3000);
        expect(setpoint.getSetGradW()).toBe(167);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(setpoint.getInverterControlLimit().opModExpLimW).toBe(3000);
        exportWatts = 5000;
        await vi.advanceTimersByTimeAsync(50_000);
        expect(setpoint.getInverterControlLimit().opModExpLimW).toBe(5000);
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

function mockResponseCache(lfdi: string, retryAfterMs = 0) {
    const now = Date.now();
    readCache.mockImplementation(async (path: string) => {
        const scope = /cache_derControlResponses_(\w+)\.json$/.exec(path)?.[1];
        if (!scope) return null;
        return JSON.stringify({
            scope,
            finished: [],
            pending: [
                {
                    response: {
                        subject: 'old-control',
                        status: 3,
                        createdDateTime: new Date(now - 1000),
                        endDeviceLFDI: lfdi,
                    },
                    replyToHref: '/cached-response',
                    until: new Date(now + 60_000),
                    nextAttempt: new Date(now + retryAfterMs),
                },
            ],
        });
    });
}

it('waits for registration before replay and pauses delayed replay through 403 rediscovery', async () => {
    vi.useFakeTimers();
    const registrations = [
        Promise.withResolvers<unknown>(),
        Promise.withResolvers<unknown>(),
    ];
    let registrationReads = 0;
    const get = vi
        .spyOn(SEP2Client.prototype, 'get')
        .mockImplementation(function (this: SEP2Client, href) {
            if (href === '/dcap')
                return parseStringPromise(getMockFile('getDcap.xml'));
            if (href === '/api/v2/edev') {
                return parseStringPromise(`
                    <EndDeviceList href="/api/v2/edev" all="1" results="1">
                        <EndDevice href="/device">
                            <lFDI>${this.lfdi.toLowerCase()}</lFDI>
                            <sFDI>${this.sfdi}</sFDI>
                            <changedTime>1700000000</changedTime>
                            <enabled>true</enabled>
                            <RegistrationLink href="/registration"/>
                        </EndDevice>
                    </EndDeviceList>`);
            }
            if (href === '/registration')
                return registrations[registrationReads++]!.promise;
            return new Promise(() => {});
        });
    const post = vi
        .spyOn(SEP2Client.prototype, 'post')
        .mockResolvedValue({} as never);
    const setpoint = new CsipAusSetpoint({
        csipAusConfig: { host: 'https://example.com', dcapUri: '/dcap' },
    });
    const client = get.mock.contexts[0] as SEP2Client;
    mockResponseCache(client.lfdi, 10_000);
    try {
        const registration = (await parseStringPromise(
            getMockFile('getEdev__EQLDEV3_rg.xml'),
        )) as unknown;
        await vi.advanceTimersByTimeAsync(0);
        expect(registrationReads).toBe(1);
        expect(post).not.toHaveBeenCalled();
        registrations[0]!.resolve(registration);
        await vi.advanceTimersByTimeAsync(1000);
        client.emit('forbiddenError', { options: { method: 'GET' } } as never);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(registrationReads).toBe(2);
        expect(post).not.toHaveBeenCalled();
        registrations[1]!.resolve(registration);
        await vi.advanceTimersByTimeAsync(0);
        expect(post).toHaveBeenCalledTimes(1);
        expect(post.mock.calls[0]?.[0]).toBe('/cached-response');
    } finally {
        setpoint.destroy();
    }
});

it('waits for in-band creation and the connection point PUT when the server omits RegistrationLink', async () => {
    vi.useFakeTimers();
    const connectionPoint =
        Promise.withResolvers<Awaited<ReturnType<SEP2Client['put']>>>();
    const get = vi
        .spyOn(SEP2Client.prototype, 'get')
        .mockImplementation(function (this: SEP2Client, href) {
            if (href === '/dcap')
                return parseStringPromise(getMockFile('getDcap.xml'));
            if (href === '/api/v2/edev')
                return parseStringPromise(
                    '<EndDeviceList href="/api/v2/edev" all="0" results="0"/>',
                );
            if (href === '/created') {
                return parseStringPromise(`
                    <EndDevice href="/created">
                        <sFDI>${this.sfdi}</sFDI>
                        <changedTime>1700000000</changedTime>
                        <enabled>true</enabled>
                        <csipaus:ConnectionPointLink href="/connection"/>
                    </EndDevice>`);
            }
            return new Promise(() => {});
        });
    const post = vi
        .spyOn(SEP2Client.prototype, 'post')
        .mockResolvedValue({ headers: { location: '/created' } } as never);
    const put = vi
        .spyOn(SEP2Client.prototype, 'put')
        .mockReturnValue(connectionPoint.promise);
    const setpoint = new CsipAusSetpoint({
        csipAusConfig: {
            host: 'https://example.com',
            dcapUri: '/dcap',
            nmi: '1234567890',
        },
    });
    mockResponseCache((get.mock.contexts[0] as SEP2Client).lfdi);
    try {
        await vi.advanceTimersByTimeAsync(0);
        expect(put).toHaveBeenCalledTimes(1);
        expect(post.mock.calls.map(([href]) => href)).toEqual(['/api/v2/edev']);
        connectionPoint.resolve({} as never);
        await vi.advanceTimersByTimeAsync(0);
        expect(post.mock.calls.map(([href]) => href)).toEqual([
            '/api/v2/edev',
            '/cached-response',
        ]);
    } finally {
        setpoint.destroy();
    }
});
