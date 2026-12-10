import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../../helpers/configSchema.js';
import { MqttSiteSamplePoller } from '../../meters/mqtt/index.js';
import type { SiteSample } from '../../meters/siteSample.js';
import type { CsipAusControlSchedules } from '../../setpoints/csipAus/index.js';
import type {
    ActiveInverterControlLimit,
    InverterControlLimit,
} from './inverterController.js';
import { Publish } from './publish.js';

const { connectMock, publishMock } = vi.hoisted(() => ({
    connectMock: vi.fn(),
    publishMock: vi.fn(),
}));

vi.mock('mqtt', () => ({
    default: {
        connect: connectMock,
    },
}));

describe('Publish', () => {
    beforeEach(() => {
        connectMock.mockReset();
        publishMock.mockReset();
        connectMock.mockReturnValue({
            publish: publishMock,
        });
    });

    it('publishes CSIP-AUS data to the default MQTT topic', () => {
        const publisher = new Publish({
            config: {
                publish: {
                    mqtt: {
                        host: 'mqtt://localhost',
                        topic: 'limits',
                    },
                },
            } satisfies Pick<Config, 'publish'>,
        });

        publisher.onCsipAus(csipAusPayload);

        expect(publishMock).toHaveBeenCalledWith(
            'limits/csipAus',
            JSON.stringify(csipAusPayload),
        );
    });

    it('publishes CSIP-AUS data to the configured MQTT topic', () => {
        const publisher = new Publish({
            config: {
                publish: {
                    mqtt: {
                        host: 'mqtt://localhost',
                        topic: 'limits',
                        csipAus: 'csip',
                    },
                },
            } satisfies Pick<Config, 'publish'>,
        });

        const disconnected = {
            ...csipAusPayload,
            connected: false,
            defaultLimits: null,
        };
        publisher.onCsipAus(disconnected);

        expect(publishMock).toHaveBeenCalledWith(
            'csip',
            JSON.stringify(disconnected),
        );
    });

    it('publishes unchanged CSIP-AUS data repeatedly', () => {
        const publisher = new Publish({
            config: {
                publish: {
                    mqtt: {
                        host: 'mqtt://localhost',
                        topic: 'limits',
                    },
                },
            } satisfies Pick<Config, 'publish'>,
        });

        publisher.onCsipAus(csipAusPayload);
        publisher.onCsipAus(csipAusPayload);

        expect(publishMock).toHaveBeenCalledTimes(2);
        expect(publishMock).toHaveBeenNthCalledWith(
            1,
            'limits/csipAus',
            JSON.stringify(csipAusPayload),
        );
        expect(publishMock).toHaveBeenNthCalledWith(
            2,
            'limits/csipAus',
            JSON.stringify(csipAusPayload),
        );
    });

    it.each([
        { configuredTopic: undefined, expectedTopic: 'limits/siteSample' },
        { configuredTopic: 'metering/site', expectedTopic: 'metering/site' },
    ])(
        'publishes new meter readings to $expectedTopic',
        ({ configuredTopic, expectedTopic }) => {
            const publisher = new Publish({
                config: {
                    publish: {
                        mqtt: {
                            host: 'mqtt://localhost',
                            topic: 'limits',
                            ...(configuredTopic
                                ? { siteSample: configuredTopic }
                                : {}),
                        },
                    },
                },
            });
            const nextSiteSample = {
                ...siteSample,
                date: new Date('2026-01-01T00:00:01Z'),
            };

            publisher.onSiteSample(siteSample);
            publisher.onSiteSample({
                ...siteSample,
                date: new Date(siteSample.date),
            });
            publisher.onSiteSample(nextSiteSample);

            expect(publishMock.mock.calls).toEqual([
                [expectedTopic, JSON.stringify(siteSample)],
                [expectedTopic, JSON.stringify(nextSiteSample)],
            ]);
        },
    );

    it('preserves MQTT meter reading time across repeated polls', async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:05Z'));
        const publisher = new Publish({
            config: {
                publish: {
                    mqtt: { host: 'mqtt://localhost', topic: 'limits' },
                },
            },
        });
        const client = Object.assign(new EventEmitter(), { end: vi.fn() });
        connectMock.mockReturnValueOnce(client);
        const meter = new MqttSiteSamplePoller({
            mqttConfig: {
                type: 'mqtt',
                host: 'mqtt://localhost',
                topic: 'meter/input',
                pollingIntervalMs: 1000,
            },
        });
        meter.on('data', ({ siteSample, observedAt }) => {
            publisher.onSiteSample({ ...siteSample, date: observedAt });
        });

        try {
            client.emit(
                'message',
                'meter/input',
                Buffer.from(JSON.stringify(siteSample)),
            );
            await vi.advanceTimersByTimeAsync(3000);

            expect(publishMock).toHaveBeenCalledExactlyOnceWith(
                'limits/siteSample',
                expect.any(String),
            );
            const [, payload] = publishMock.mock.calls[0] as [string, string];
            expect(JSON.parse(payload)).toEqual({
                ...siteSample,
                date: siteSample.date.toISOString(),
            });
            expect(meter.getSiteSampleCache?.date.getTime()).toBeGreaterThan(
                siteSample.date.getTime(),
            );
        } finally {
            meter.destroy();
            vi.useRealTimers();
        }
    });

    it('publishes unchanged active inverter control limits repeatedly', () => {
        const publisher = new Publish({
            config: {
                publish: {
                    mqtt: {
                        host: 'mqtt://localhost',
                        topic: 'limits',
                    },
                },
            } satisfies Pick<Config, 'publish'>,
        });

        publisher.onActiveInverterControlLimit({
            limit: activeInverterControlLimit,
        });
        publisher.onActiveInverterControlLimit({
            limit: { ...activeInverterControlLimit },
        });

        expect(publishMock).toHaveBeenCalledTimes(2);
        expect(publishMock).toHaveBeenNthCalledWith(
            1,
            'limits',
            JSON.stringify(activeInverterControlLimit),
        );
        expect(publishMock).toHaveBeenNthCalledWith(
            2,
            'limits',
            JSON.stringify(activeInverterControlLimit),
        );
    });
});

const emptySchedules = {
    opModExpLimW: [],
    opModGenLimW: [],
    opModImpLimW: [],
    opModLoadLimW: [],
    opModEnergize: [],
    opModConnect: [],
} satisfies CsipAusControlSchedules;

const setGradW = 28;

const csipAusInverterControlLimit = {
    source: 'csipAus',
    opModEnergize: true,
    opModConnect: true,
    opModGenLimW: 6000,
    opModExpLimW: 5000,
    opModImpLimW: undefined,
    opModLoadLimW: undefined,
} satisfies InverterControlLimit;

const activeInverterControlLimit = {
    opModEnergize: undefined,
    opModConnect: undefined,
    opModGenLimW: undefined,
    opModExpLimW: { source: 'fixed', value: 5000 },
    opModImpLimW: undefined,
    opModLoadLimW: undefined,
} satisfies ActiveInverterControlLimit;

const csipAusPayload = {
    connected: true,
    limit: csipAusInverterControlLimit,
    defaultLimits: { source: 'defaultDerControl', opModImpLimW: 0 },
    setGradW,
    schedules: emptySchedules,
} satisfies Parameters<Publish['onCsipAus']>[0];

const siteSample = {
    date: new Date('2026-01-01T00:00:00Z'),
    realPower: { type: 'noPhase', net: -1500 },
    reactivePower: { type: 'noPhase', net: 0 },
    voltage: { type: 'perPhase', phaseA: 230, phaseB: null, phaseC: null },
    frequency: 50,
} satisfies SiteSample;
