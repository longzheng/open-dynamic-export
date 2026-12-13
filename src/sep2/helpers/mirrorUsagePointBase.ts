import { ScheduledTask } from '../../helpers/scheduledTask.js';
import type { Logger } from 'pino';
import {
    getMillisecondsToNextUtcIntervalTick,
    getUtcTickStart,
} from '../../helpers/time.js';
import type { SEP2Client } from '../client.js';
import { defaultPollPushRates } from '../client.js';
import { createHash } from 'node:crypto';
import * as v from 'valibot';
import { createFileCache } from '../../helpers/fileCache.js';
import {
    generateMirrorMeterReadingResponse,
    mirrorMeterReadingSchema,
    type MirrorMeterReading,
} from '../models/mirrorMeterReading.js';
import type { MirrorUsagePoint } from '../models/mirrorUsagePoint.js';
import {
    generateMirrorUsagePointResponse,
    parseMirrorUsagePointXml,
} from '../models/mirrorUsagePoint.js';
import type { EndDevice } from '../models/endDevice.js';
import type { RoleFlagsType } from '../models/roleFlagsType.js';
import { ServiceKind } from '../models/serviceKind.js';
import { numberWithPow10 } from '../../helpers/number.js';
import type { SampleBase } from '../../coordinator/helpers/sampleBase.js';
import { objectEntriesWithType } from '../../helpers/object.js';
import { CappedArrayStack } from '../../helpers/cappedArrayStack.js';
import { UsagePointBaseStatus } from '../models/usagePointBaseStatus.js';
import { sanitizeRequestError } from '../../helpers/sanitizeRequestError.js';
import { objectToXml } from './xml.js';

// A rejected payload will not improve on retry. Keep other errors (including
// authorization, missing usage points and rate limits) eligible for recovery.
const rejectedReading = v.object({
    response: v.object({ statusCode: v.picklist([400, 422]) }),
});

const MIN_INT16 = -32768;
const MAX_INT16 = 32767;
const DEFAULT_POWER_OF_TEN_MULTIPLIER = 0;

export type MirrorMeterReadingDefinitions = Required<
    Pick<MirrorMeterReading, 'description'> & {
        ReadingType: Required<
            Pick<
                NonNullable<MirrorMeterReading['ReadingType']>,
                | 'commodity'
                | 'kind'
                | 'dataQualifier'
                | 'flowDirection'
                | 'phase'
                | 'uom'
            >
        >;
    }
>;

function createReadingCache(
    host: string,
    deviceLFDI: string,
    mrid: string,
    nmi?: string,
) {
    const scope = createHash('sha256')
        .update(JSON.stringify([host, deviceLFDI, mrid, nmi]))
        .digest('hex');
    return createFileCache({
        filename: `mirrorReadings_${scope}`,
        schema: v.union([
            v.object({
                postRateSeconds: v.pipe(v.number(), v.integer(), v.minValue(1)),
                readings: v.array(mirrorMeterReadingSchema),
            }),
            // Queue snapshots written before the post rate was stored.
            v.array(mirrorMeterReadingSchema),
        ]),
    });
}

export abstract class MirrorUsagePointHelperBase<
    Sample extends SampleBase,
    Reading,
    MirrorMeterReadingKeys extends string,
> {
    protected client: SEP2Client;
    protected mirrorUsagePointListHref: string | null = null;
    protected state:
        | {
              type: 'ready';
              mirrorUsagePoint: MirrorUsagePoint;
          }
        | { type: 'stopped' }
        | { type: 'none' }
        | { type: 'initializing' } = { type: 'none' };
    private endDevice: EndDevice | null = null;
    protected samples: Sample[] = [];
    protected abstract description: string;
    private readonly reporting = new ScheduledTask();
    protected abstract logger: Logger;
    private mirrorMeterReadingsBuffer: CappedArrayStack<MirrorMeterReading> =
        new CappedArrayStack({ limit: 1000 });
    private readonly cache: ReturnType<typeof createReadingCache>;
    private restored = false;
    private readFailures = 0;
    private restoring: Promise<void> | undefined;
    private dirty = false;
    private saving?: Promise<void>;
    private posting = false;
    private hasLiveRate = false;
    private postRateSeconds: number = defaultPollPushRates.mirrorUsagePointPush;
    private abortController: AbortController;

    constructor(
        { client, nmi }: { client: SEP2Client; nmi?: string },
        protected readonly roleFlags: RoleFlagsType,
    ) {
        this.client = client;
        this.abortController = this.reporting.controller;
        // The direct client knows its certificate identity before discovery.
        this.cache = createReadingCache(
            client.host,
            client.lfdi,
            client.generateUsagePointMrid(client.lfdi, roleFlags),
            nmi,
        );
        this.queueMirrorMeterReadingPost();
        this.restoring = this.restoreReadings();
    }

    public async setEndDevice({ endDevice }: { endDevice: EndDevice }) {
        if (endDevice.lFDI?.toUpperCase() !== this.client.lfdi) {
            throw new Error(
                'MirrorUsagePoint EndDevice LFDI must match the client certificate',
            );
        }

        this.endDevice = endDevice;

        await this.initMirrorUsagePoint();
    }

    public async updateMirrorUsagePointList({
        mirrorUsagePoints,
        mirrorUsagePointListHref,
    }: {
        mirrorUsagePoints: MirrorUsagePoint[];
        mirrorUsagePointListHref: string;
    }) {
        this.mirrorUsagePointListHref = mirrorUsagePointListHref;

        await this.initMirrorUsagePoint();

        await this.updateMirrorUsagePointPostRate({ mirrorUsagePoints });
    }

    private async updateMirrorUsagePointPostRate({
        mirrorUsagePoints,
    }: {
        mirrorUsagePoints: MirrorUsagePoint[];
    }) {
        if (this.state.type !== 'ready') {
            return;
        }

        const mirrorUsagePoint = this.state.mirrorUsagePoint;

        const serverMirrorUsagePoint = mirrorUsagePoints.find(
            (mup) => mup.mRID === mirrorUsagePoint.mRID,
        );

        if (
            serverMirrorUsagePoint &&
            mirrorUsagePoint.postRate !== serverMirrorUsagePoint.postRate
        ) {
            this.logger.debug(
                {
                    previousPostRate: mirrorUsagePoint.postRate,
                    newPostRate: serverMirrorUsagePoint.postRate,
                },
                'Updating MirrorUsagePoint postRate',
            );
            mirrorUsagePoint.postRate = serverMirrorUsagePoint.postRate;
            await this.setLiveRate(mirrorUsagePoint.postRate);
        }
    }

    private async setLiveRate(rate: number | null | undefined) {
        await this.restoring;
        if (this.abortController.signal.aborted) return;
        this.hasLiveRate = true;
        const seconds = rate ?? defaultPollPushRates.mirrorUsagePointPush;
        if (seconds === this.postRateSeconds) return;
        this.postRateSeconds = seconds;
        this.dirty = true;
        this.queueMirrorMeterReadingPost();
        await this.saveReadings();
    }

    private async initMirrorUsagePoint() {
        if (this.state.type !== 'none') {
            return;
        }

        if (!this.endDevice || !this.mirrorUsagePointListHref) {
            this.logger.debug(
                `Not ready to initialize MirrorUsagePoint, missing ${[!this.endDevice ? 'endDevice' : null, !this.mirrorUsagePointListHref ? 'mirrorUsagePointListHref' : null].filter(Boolean).join(', ')}`,
            );
            return;
        }

        const deviceLFDI = this.endDevice.lFDI;

        if (!deviceLFDI) {
            throw new Error('EndDevice is missing LFDI');
        }

        const mirrorUsagePoint: MirrorUsagePoint = {
            mRID: this.client.generateUsagePointMrid(
                deviceLFDI,
                this.roleFlags,
            ),
            description: this.description,
            roleFlags: this.roleFlags,
            serviceCategoryKind: ServiceKind.Electricity,
            status: UsagePointBaseStatus.On,
            deviceLFDI,
            mirrorMeterReading: this.getMirrorMeterReadingsWithReadingType(),
        };

        this.logger.debug({ mirrorUsagePoint }, 'Creating MirrorUsagePoint');

        // set up MirrorUsagePoint with MirrorMeterReading definitions
        // MirrorUsagePoint must require at least one MirrorMeterReading definition
        // we define the MirrorMeterReading.ReadingType definition upfront because they won't change
        // we also want to set this up early so we know the correct postRate (set by the server)
        // ignore errors creating MirrorUsagePoint as it'll try again when we post MirrorMeterReadings
        try {
            // List and device updates may race. Claim initialization before awaiting I/O.
            this.state = { type: 'initializing' };
            const createdMirrorUsagePoint = await this.postMirrorUsagePoint({
                mirrorUsagePoint,
            });

            if (this.abortController.signal.aborted) return;
            this.state = {
                type: 'ready',
                mirrorUsagePoint: createdMirrorUsagePoint,
            };

            await this.setLiveRate(createdMirrorUsagePoint.postRate);
        } catch (error) {
            if (this.abortController.signal.aborted) return;
            this.logger.debug(
                sanitizeRequestError(error),
                'Failed to create MirrorUsagePoint',
            );
            this.state = { type: 'none' };
            this.queueMirrorMeterReadingPost();
        }
    }

    public addSample(sample: Sample) {
        if (this.state.type !== 'stopped') this.samples.push(sample);
    }

    public destroy() {
        this.state = { type: 'stopped' };
        this.reporting.stop();
    }

    protected abstract getReadingFromSamples(samples: Sample[]): Reading;

    protected abstract getReadingMrid(key: MirrorMeterReadingKeys): string;

    protected abstract getReadingDefinitions(): Record<
        MirrorMeterReadingKeys,
        MirrorMeterReadingDefinitions
    >;

    protected abstract getReadingValues({
        reading,
    }: {
        reading: Reading;
    }): Record<MirrorMeterReadingKeys, number | null>;

    private getCurrentIntervalRange() {
        const intervalSeconds = this.postRateSeconds;
        const start = getUtcTickStart({
            intervalSeconds,
        });

        return {
            intervalSeconds,
            start,
            end: new Date(start.getTime() + intervalSeconds * 1_000),
        };
    }

    private async restoreReadings() {
        try {
            const snapshot = await this.cache.get();
            if (this.abortController.signal.aborted) return;
            if (snapshot) {
                const saved = Array.isArray(snapshot)
                    ? snapshot
                    : snapshot.readings;
                const collected = this.mirrorMeterReadingsBuffer.get();
                this.mirrorMeterReadingsBuffer.clear();
                this.mirrorMeterReadingsBuffer.push(...saved, ...collected);
                if (
                    !Array.isArray(snapshot) &&
                    snapshot.postRateSeconds !== this.postRateSeconds
                ) {
                    if (this.hasLiveRate) {
                        // A late disk recovery must not supersede discovery.
                        this.dirty = true;
                    } else {
                        this.postRateSeconds = snapshot.postRateSeconds;
                        this.queueMirrorMeterReadingPost();
                    }
                }
            }
            this.restored = true;
            this.readFailures = 0;
        } catch (error) {
            this.readFailures++;
            this.logger.warn(
                { error },
                'Failed to restore MirrorMeterReadings, retrying next interval',
            );
        }
    }

    public async mirrorMeterReadingsPost() {
        if (this.state.type === 'stopped') return;
        this.queueMirrorMeterReadingPost();
        const readings = this.collectReadings();
        if (readings.length) {
            this.mirrorMeterReadingsBuffer.push(...readings);
            this.dirty = true;
        }

        // Never replace the live queue under an active sender. After a second
        // read failure, send from memory while leaving the disk file untouched.
        if (!this.restored) {
            if (this.posting) return;
            this.restoring ??= this.restoreReadings();
            await this.restoring;
            this.restoring = undefined;
            if (this.readFailures === 1) return;
        }
        await this.saveReadings();
        if (this.posting || this.abortController.signal.aborted) return;
        this.posting = true;
        try {
            await this.initMirrorUsagePoint();
            if (this.state.type === 'ready') await this.flushReadings();
        } finally {
            this.posting = false;
        }
    }

    private collectReadings(): MirrorMeterReading[] {
        const interval = this.getCurrentIntervalRange();
        const samples = this.getSamplesForCompletedIntervalsAndClear({
            currentIntervalStart: interval.start,
        });

        // we only want to post if we have samples
        // without samples, the reading values min/max will be infinity
        // we won't know what reading types we have
        if (!samples.length) return [];
        const readingTimePeriod = getReadingTimePeriod({
            samples,
            currentIntervalStart: interval.start,
            intervalSeconds: interval.intervalSeconds,
        });

        const reading = this.getReadingFromSamples(samples);
        const mirrorMeterReadings = this.getReadingValues({
            reading,
        });

        const mirrorMeterReadingDefinitions = this.getReadingDefinitions();

        return objectEntriesWithType(mirrorMeterReadings)
            .map(([key, value]): MirrorMeterReading | null => {
                // don't post null reading values
                if (value === null) {
                    return null;
                }

                const readingDefinition = mirrorMeterReadingDefinitions[key];
                const scaledReadingValue = scaleReadingValueToInt16({
                    value,
                });

                return {
                    mRID: this.getReadingMrid(key),
                    description: readingDefinition.description,
                    lastUpdateTime: interval.start,
                    nextUpdateTime: interval.end,
                    Reading: {
                        value: scaledReadingValue.value,

                        timePeriod: readingTimePeriod,
                    },
                    ReadingType: {
                        ...readingDefinition.ReadingType,
                        powerOfTenMultiplier:
                            scaledReadingValue.powerOfTenMultiplier,
                    },
                };
            })
            .filter((reading) => reading !== null);
    }

    private async flushReadings() {
        const pending = this.mirrorMeterReadingsBuffer.get();

        let changed = false;
        while (pending.length) {
            // A tick can append readings during a POST. Wait for their snapshot
            // before sending them, without starting another sender.
            await this.saving;
            if (this.abortController.signal.aborted) return;
            const reading = pending[0]!;
            try {
                await this.postMirrorMeterReading({
                    mirrorMeterReading: reading,
                });
            } catch (error) {
                if (this.state.type === 'stopped') return;
                if (!v.is(rejectedReading, error)) {
                    this.logger.debug(
                        sanitizeRequestError(error),
                        'Failed to post MirrorMeterReading',
                    );
                    // Energex may delete a usage point. Recreate it once per failed batch.
                    this.state = { type: 'none' };
                    break;
                }
                this.logger.warn(
                    {
                        mRID: reading.mRID,
                        statusCode: error.response.statusCode,
                    },
                    'Discarding rejected MirrorMeterReading',
                );
            }

            // Overflow during a slow POST may already have evicted this item.
            if (pending[0] === reading) {
                pending.shift();
                changed = true;
                this.dirty = true;
            }
        }

        if (this.state.type === 'stopped') return;
        if (changed) await this.saveReadings();
        if (this.state.type === 'none') await this.initMirrorUsagePoint();
    }

    private saveReadings() {
        if (
            !this.restored ||
            !this.dirty ||
            this.abortController.signal.aborted
        ) {
            return this.saving;
        }
        // Clear before the await so later mutations remain dirty. A failed
        // snapshot must be retried even if no new samples arrive.
        this.dirty = false;
        this.saving = this.cache
            .set({
                postRateSeconds: this.postRateSeconds,
                readings: this.mirrorMeterReadingsBuffer.get(),
            })
            .catch((error: unknown) => {
                this.dirty = true;
                this.logger.warn(
                    { error },
                    'Failed to save MirrorMeterReadings, continuing in memory',
                );
            });
        return this.saving;
    }

    private queueMirrorMeterReadingPost() {
        this.reporting.schedule(() => {
            void this.mirrorMeterReadingsPost();
        }, getMillisecondsToNextUtcIntervalTick(this.postRateSeconds));
    }

    private getMirrorMeterReadingsWithReadingType(): Omit<
        MirrorMeterReading,
        'Reading'
    >[] {
        return objectEntriesWithType(this.getReadingDefinitions()).map(
            ([key, readingDefinition]): Omit<MirrorMeterReading, 'Reading'> => {
                return {
                    mRID: this.getReadingMrid(key),
                    description: readingDefinition.description,
                    ReadingType: {
                        ...readingDefinition.ReadingType,
                        powerOfTenMultiplier: DEFAULT_POWER_OF_TEN_MULTIPLIER,
                    },
                };
            },
        );
    }

    protected getSamplesForCompletedIntervalsAndClear({
        currentIntervalStart,
    }: {
        currentIntervalStart: Date;
    }): Sample[] {
        const completedSamples = this.samples.filter(
            (sample) => sample.date.getTime() < currentIntervalStart.getTime(),
        );
        this.samples = this.samples.filter(
            (sample) => sample.date.getTime() >= currentIntervalStart.getTime(),
        );

        return completedSamples;
    }

    private async postMirrorUsagePoint({
        mirrorUsagePoint,
    }: {
        mirrorUsagePoint: MirrorUsagePoint;
    }) {
        if (!this.mirrorUsagePointListHref) {
            throw new Error('Missing mirrorUsagePointHref');
        }

        const data = generateMirrorUsagePointResponse(mirrorUsagePoint);
        const xml = objectToXml(data);

        const response = await this.client.post(
            this.mirrorUsagePointListHref,
            xml,
            {
                signal: this.abortController.signal,
            },
        );

        this.abortController.signal.throwIfAborted();
        const locationHeader = response.headers.location;

        if (!locationHeader) {
            throw new Error('Missing location header');
        }

        return parseMirrorUsagePointXml(
            await this.client.get(locationHeader, {
                signal: this.abortController.signal,
            }),
        );
    }

    private async postMirrorMeterReading({
        mirrorMeterReading,
    }: {
        mirrorMeterReading: MirrorMeterReading;
    }) {
        if (this.state.type !== 'ready' || !this.state.mirrorUsagePoint.href) {
            throw new Error('Missing mirrorUsagePoint or its href');
        }

        const data = generateMirrorMeterReadingResponse(mirrorMeterReading);
        const xml = objectToXml(data);

        const response = await this.client.post(
            this.state.mirrorUsagePoint.href,
            xml,
            {
                retry: 'idempotent',
                signal: this.abortController.signal,
            },
        );

        return response;
    }
}

// the samples being posted belong to intervals that have already completed, so
// the reported time period is the span ending at the current tick, not the tick
// itself. labelling readings with the current interval places every value one
// interval into the future. a post that catches up on more than one interval
// (for example after a failed post) covers the whole span.
export function getReadingTimePeriod({
    samples,
    currentIntervalStart,
    intervalSeconds,
}: {
    samples: SampleBase[];
    currentIntervalStart: Date;
    intervalSeconds: number;
}) {
    const oldestSample = samples.reduce((oldest, sample) =>
        sample.date < oldest.date ? sample : oldest,
    );

    const start = getUtcTickStart({
        intervalSeconds,
        date: oldestSample.date,
    });

    return {
        start,
        duration: Math.round(
            (currentIntervalStart.getTime() - start.getTime()) / 1_000,
        ),
    };
}

export function scaleReadingValueToInt16({
    value,
    powerOfTenMultiplier = DEFAULT_POWER_OF_TEN_MULTIPLIER,
}: {
    value: number;
    powerOfTenMultiplier?: number;
}) {
    if (!Number.isFinite(value)) {
        throw new Error('Reading value must be a finite number');
    }

    if (!Number.isFinite(powerOfTenMultiplier)) {
        throw new Error('powerOfTenMultiplier must be a finite number');
    }

    let scaledPowerOfTenMultiplier = powerOfTenMultiplier;
    let scaledValue = scaleReadingValue({
        value,
        powerOfTenMultiplier: scaledPowerOfTenMultiplier,
    });

    while (scaledValue < MIN_INT16 || scaledValue > MAX_INT16) {
        scaledPowerOfTenMultiplier++;
        scaledValue = scaleReadingValue({
            value,
            powerOfTenMultiplier: scaledPowerOfTenMultiplier,
        });
    }

    return {
        value: scaledValue,
        powerOfTenMultiplier: scaledPowerOfTenMultiplier,
    };
}

function scaleReadingValue({
    value,
    powerOfTenMultiplier,
}: {
    value: number;
    powerOfTenMultiplier: number;
}) {
    // The Reading value must be an integer Int16. Shift the physical value by
    // the ReadingType multiplier and round to the nearest representable value.
    return Math.round(numberWithPow10(value, -powerOfTenMultiplier));
}
