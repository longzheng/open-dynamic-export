import {
    InfluxDB,
    Point,
    flux,
    fluxDuration,
    fluxExpression,
    type ParameterizedQuery,
} from '@influxdata/influxdb-client';
import type {
    ControlType,
    RandomizedControlSchedule,
} from '../sep2/helpers/controlScheduler.js';
import type { SiteSample } from '../meters/siteSample.js';
import type { DerSample } from '../coordinator/helpers/derSample.js';
import type {
    ActiveInverterControlLimit,
    InverterControlLimit,
} from '../coordinator/helpers/inverterController.js';
import type { FallbackControl } from '../sep2/helpers/fallbackControl.js';
import { numberWithPow10 } from './number.js';
import { objectEntriesWithType } from './object.js';
import { env } from './env.js';
import { pinoLogger } from './logger.js';
import { migrateInfluxDB } from './influxdbMigration.js';

const influxDB = (() => {
    const org = env.INFLUXDB_ORG;
    const bucket = env.INFLUXDB_BUCKET;
    const host = env.INFLUXDB_HOST;
    const port = env.INFLUXDB_PORT;
    const token = env.INFLUXDB_ADMIN_TOKEN;

    if (!org || !bucket || !host || !port || !token) {
        return null;
    }

    const url = `http://${host}:${port}`;
    const db = new InfluxDB({
        url,
        token,
        writeOptions: {
            flushInterval: 5_000,
        },
    });

    const queryApi = db.getQueryApi(org);

    const writeApi = db.getWriteApi(org, bucket);

    return {
        bucket,
        org,
        url,
        token,
        queryApi,
        writeApi,
    };
})();

let historyBucket: string | undefined;

export async function initializeHistory() {
    if (!influxDB) return;
    const history = `${influxDB.bucket}_5m`;
    const { url, token, org } = influxDB;
    const queryApi = new InfluxDB({ url, token, timeout: 120_000 }).getQueryApi(
        org,
    );
    try {
        await migrateInfluxDB({
            ...influxDB,
            history,
            queryApi,
            onArchiveReady: () => {
                historyBucket = history;
            },
        });
        historyBucket = history;
        pinoLogger.info({ history }, 'InfluxDB history ready');
    } catch (error) {
        pinoLogger.error(
            { err: error, historyBucket },
            'InfluxDB history maintenance failed. Retrying in five minutes.',
        );
        setTimeout(() => void initializeHistory(), 300_000).unref();
    }
}

export function writeSiteSamplePoints(siteSample: SiteSample) {
    if (!influxDB) {
        return;
    }

    switch (siteSample.realPower.type) {
        case 'noPhase': {
            influxDB.writeApi.writePoint(
                new Point('sample')
                    .timestamp(siteSample.date)
                    .tag('type', 'site')
                    .tag('phase', 'net')
                    .floatField('realPower', siteSample.realPower.net),
            );
            break;
        }
        case 'perPhaseNet': {
            influxDB.writeApi.writePoint(
                new Point('sample')
                    .timestamp(siteSample.date)
                    .tag('type', 'site')
                    .tag('phase', 'net')
                    .floatField('realPower', siteSample.realPower.net),
            );

            if (siteSample.realPower.phaseA) {
                influxDB.writeApi.writePoint(
                    new Point('sample')
                        .timestamp(siteSample.date)
                        .tag('type', 'site')
                        .tag('phase', 'A')
                        .floatField('realPower', siteSample.realPower.phaseA),
                );
            }

            if (siteSample.realPower.phaseB) {
                influxDB.writeApi.writePoint(
                    new Point('sample')
                        .timestamp(siteSample.date)
                        .tag('type', 'site')
                        .tag('phase', 'B')
                        .floatField('realPower', siteSample.realPower.phaseB),
                );
            }

            if (siteSample.realPower.phaseC) {
                influxDB.writeApi.writePoint(
                    new Point('sample')
                        .timestamp(siteSample.date)
                        .tag('type', 'site')
                        .tag('phase', 'C')
                        .floatField('realPower', siteSample.realPower.phaseC),
                );
            }
        }
    }

    switch (siteSample.reactivePower.type) {
        case 'noPhase': {
            influxDB.writeApi.writePoint(
                new Point('sample')
                    .timestamp(siteSample.date)
                    .tag('type', 'site')
                    .tag('phase', 'net')
                    .floatField('reactivePower', siteSample.reactivePower.net),
            );
            break;
        }
        case 'perPhaseNet': {
            influxDB.writeApi.writePoint(
                new Point('sample')
                    .timestamp(siteSample.date)
                    .tag('type', 'site')
                    .tag('phase', 'net')
                    .floatField('reactivePower', siteSample.reactivePower.net),
            );

            if (siteSample.reactivePower.phaseA) {
                influxDB.writeApi.writePoint(
                    new Point('sample')
                        .timestamp(siteSample.date)
                        .tag('type', 'site')
                        .tag('phase', 'A')
                        .floatField(
                            'reactivePower',
                            siteSample.reactivePower.phaseA,
                        ),
                );
            }

            if (siteSample.reactivePower.phaseB) {
                influxDB.writeApi.writePoint(
                    new Point('sample')
                        .timestamp(siteSample.date)
                        .tag('type', 'site')
                        .tag('phase', 'B')
                        .floatField(
                            'reactivePower',
                            siteSample.reactivePower.phaseB,
                        ),
                );
            }

            if (siteSample.reactivePower.phaseC) {
                influxDB.writeApi.writePoint(
                    new Point('sample')
                        .timestamp(siteSample.date)
                        .tag('type', 'site')
                        .tag('phase', 'C')
                        .floatField(
                            'reactivePower',
                            siteSample.reactivePower.phaseC,
                        ),
                );
            }
        }
    }

    if (siteSample.voltage.phaseA) {
        influxDB.writeApi.writePoint(
            new Point('sample')
                .timestamp(siteSample.date)
                .tag('type', 'site')
                .tag('phase', 'A')
                .floatField('voltage', siteSample.voltage.phaseA),
        );
    }

    if (siteSample.voltage.phaseB) {
        influxDB.writeApi.writePoint(
            new Point('sample')
                .timestamp(siteSample.date)
                .tag('type', 'site')
                .tag('phase', 'B')
                .floatField('voltage', siteSample.voltage.phaseB),
        );
    }

    if (siteSample.voltage.phaseC) {
        influxDB.writeApi.writePoint(
            new Point('sample')
                .timestamp(siteSample.date)
                .tag('type', 'site')
                .tag('phase', 'C')
                .floatField('voltage', siteSample.voltage.phaseC),
        );
    }

    if (siteSample.frequency) {
        influxDB.writeApi.writePoint(
            new Point('sample')
                .timestamp(siteSample.date)
                .tag('type', 'site')
                .floatField('frequency', siteSample.frequency),
        );
    }
}

export function writeDerSamplePoints(derSample: DerSample) {
    if (!influxDB) {
        return;
    }

    switch (derSample.realPower.type) {
        case 'noPhase': {
            influxDB.writeApi.writePoint(
                new Point('sample')
                    .timestamp(derSample.date)
                    .tag('type', 'der')
                    .tag('phase', 'net')
                    .floatField('realPower', derSample.realPower.net),
            );
            break;
        }
        case 'perPhaseNet': {
            influxDB.writeApi.writePoint(
                new Point('sample')
                    .timestamp(derSample.date)
                    .tag('type', 'der')
                    .tag('phase', 'net')
                    .floatField('realPower', derSample.realPower.net),
            );

            if (derSample.realPower.phaseA) {
                influxDB.writeApi.writePoint(
                    new Point('sample')
                        .timestamp(derSample.date)
                        .tag('type', 'der')
                        .tag('phase', 'A')
                        .floatField('realPower', derSample.realPower.phaseA),
                );
            }

            if (derSample.realPower.phaseB) {
                influxDB.writeApi.writePoint(
                    new Point('sample')
                        .timestamp(derSample.date)
                        .tag('type', 'der')
                        .tag('phase', 'B')
                        .floatField('realPower', derSample.realPower.phaseB),
                );
            }

            if (derSample.realPower.phaseC) {
                influxDB.writeApi.writePoint(
                    new Point('sample')
                        .timestamp(derSample.date)
                        .tag('type', 'der')
                        .tag('phase', 'C')
                        .floatField('realPower', derSample.realPower.phaseC),
                );
            }
        }
    }

    switch (derSample.reactivePower.type) {
        case 'noPhase': {
            influxDB.writeApi.writePoint(
                new Point('sample')
                    .timestamp(derSample.date)
                    .tag('type', 'der')
                    .tag('phase', 'net')
                    .floatField('reactivePower', derSample.reactivePower.net),
            );
            break;
        }
        case 'perPhaseNet': {
            influxDB.writeApi.writePoint(
                new Point('sample')
                    .timestamp(derSample.date)
                    .tag('type', 'der')
                    .tag('phase', 'net')
                    .floatField('reactivePower', derSample.reactivePower.net),
            );

            if (derSample.reactivePower.phaseA) {
                influxDB.writeApi.writePoint(
                    new Point('sample')
                        .timestamp(derSample.date)
                        .tag('type', 'der')
                        .tag('phase', 'A')
                        .floatField(
                            'reactivePower',
                            derSample.reactivePower.phaseA,
                        ),
                );
            }

            if (derSample.reactivePower.phaseB) {
                influxDB.writeApi.writePoint(
                    new Point('sample')
                        .timestamp(derSample.date)
                        .tag('type', 'der')
                        .tag('phase', 'B')
                        .floatField(
                            'reactivePower',
                            derSample.reactivePower.phaseB,
                        ),
                );
            }

            if (derSample.reactivePower.phaseC) {
                influxDB.writeApi.writePoint(
                    new Point('sample')
                        .timestamp(derSample.date)
                        .tag('type', 'der')
                        .tag('phase', 'C')
                        .floatField(
                            'reactivePower',
                            derSample.reactivePower.phaseC,
                        ),
                );
            }
        }
    }

    if (derSample.voltage) {
        if (derSample.voltage.phaseA) {
            influxDB.writeApi.writePoint(
                new Point('sample')
                    .timestamp(derSample.date)
                    .tag('type', 'der')
                    .tag('phase', 'A')
                    .floatField('voltage', derSample.voltage.phaseA),
            );
        }

        if (derSample.voltage.phaseB) {
            influxDB.writeApi.writePoint(
                new Point('sample')
                    .timestamp(derSample.date)
                    .tag('type', 'der')
                    .tag('phase', 'B')
                    .floatField('voltage', derSample.voltage.phaseB),
            );
        }

        if (derSample.voltage.phaseC) {
            influxDB.writeApi.writePoint(
                new Point('sample')
                    .timestamp(derSample.date)
                    .tag('type', 'der')
                    .tag('phase', 'C')
                    .floatField('voltage', derSample.voltage.phaseC),
            );
        }
    }

    if (derSample.frequency) {
        influxDB.writeApi.writePoint(
            new Point('sample')
                .timestamp(derSample.date)
                .tag('type', 'der')
                .floatField('frequency', derSample.frequency),
        );
    }
}

export function writeControlSchedulerPoints({
    controlType,
    activeControlSchedule,
    fallbackControl,
}: {
    controlType: ControlType;
    activeControlSchedule: RandomizedControlSchedule | null;
    fallbackControl: FallbackControl;
}) {
    if (!influxDB) {
        return;
    }

    const now = new Date();

    const activeControlPoint = (() => {
        if (!activeControlSchedule) {
            return null;
        }

        const point = new Point('controlScheduler')
            .timestamp(now)
            .tag('control', 'active');

        switch (controlType) {
            case 'opModConnect': {
                const value =
                    activeControlSchedule.derControlBase['opModConnect'];

                if (value === undefined) {
                    return null;
                }
                point.booleanField('opModConnect', value);
                break;
            }
            case 'opModEnergize': {
                const value =
                    activeControlSchedule.derControlBase['opModEnergize'];

                if (value === undefined) {
                    return null;
                }
                point.booleanField('opModEnergize', value);
                break;
            }
            case 'opModExpLimW': {
                const value =
                    activeControlSchedule.derControlBase['opModExpLimW'];

                if (value === undefined) {
                    return null;
                }
                point.floatField(
                    'opModExpLimW',
                    numberWithPow10(value.value, value.multiplier),
                );
                break;
            }
            case 'opModGenLimW': {
                const value =
                    activeControlSchedule.derControlBase['opModGenLimW'];

                if (value === undefined) {
                    return null;
                }
                point.floatField(
                    'opModGenLimW',
                    numberWithPow10(value.value, value.multiplier),
                );
                break;
            }
            case 'opModImpLimW': {
                const value =
                    activeControlSchedule.derControlBase['opModImpLimW'];

                if (value === undefined) {
                    return null;
                }
                point.floatField(
                    'opModImpLimW',
                    numberWithPow10(value.value, value.multiplier),
                );
                break;
            }
            case 'opModLoadLimW': {
                const value =
                    activeControlSchedule.derControlBase['opModLoadLimW'];

                if (value === undefined) {
                    return null;
                }
                point.floatField(
                    'opModLoadLimW',
                    numberWithPow10(value.value, value.multiplier),
                );
                break;
            }
        }

        return point;
    })();

    const fallbackControlPoint = (() => {
        if (fallbackControl.type === 'none') {
            return null;
        }

        const point = new Point('controlScheduler')
            .timestamp(now)
            .tag('control', 'default');

        switch (controlType) {
            case 'opModConnect': {
                const value =
                    fallbackControl.data.defaultControl.derControlBase[
                        'opModConnect'
                    ];

                if (value === undefined) {
                    return null;
                }
                point.booleanField('opModConnect', value);
                break;
            }
            case 'opModEnergize': {
                const value =
                    fallbackControl.data.defaultControl.derControlBase[
                        'opModEnergize'
                    ];

                if (value === undefined) {
                    return null;
                }
                point.booleanField('opModEnergize', value);
                break;
            }
            case 'opModExpLimW': {
                const value =
                    fallbackControl.data.defaultControl.derControlBase[
                        'opModExpLimW'
                    ];

                if (value === undefined) {
                    return null;
                }
                point.floatField(
                    'opModExpLimW',
                    numberWithPow10(value.value, value.multiplier),
                );
                break;
            }
            case 'opModGenLimW': {
                const value =
                    fallbackControl.data.defaultControl.derControlBase[
                        'opModGenLimW'
                    ];

                if (value === undefined) {
                    return null;
                }
                point.floatField(
                    'opModGenLimW',
                    numberWithPow10(value.value, value.multiplier),
                );
                break;
            }
            case 'opModImpLimW': {
                const value =
                    fallbackControl.data.defaultControl.derControlBase[
                        'opModImpLimW'
                    ];

                if (value === undefined) {
                    return null;
                }
                point.floatField(
                    'opModImpLimW',
                    numberWithPow10(value.value, value.multiplier),
                );
                break;
            }

            case 'opModLoadLimW': {
                const value =
                    fallbackControl.data.defaultControl.derControlBase[
                        'opModLoadLimW'
                    ];

                if (value === undefined) {
                    return null;
                }
                point.floatField(
                    'opModLoadLimW',
                    numberWithPow10(value.value, value.multiplier),
                );
                break;
            }
        }

        return point;
    })();

    influxDB.writeApi.writePoints(
        [activeControlPoint, fallbackControlPoint].filter(
            (point) => point !== null,
        ),
    );
}

export function writeInverterControllerPoints({
    disconnect,
    siteWatts,
    solarWatts,
    exportLimitWatts,
    exportLimitTargetSolarWatts,
    generationLimitWatts,
    targetSolarWatts,
    targetSolarPowerRatio,
}: {
    disconnect: boolean;
    siteWatts: number;
    solarWatts: number;
    exportLimitWatts: number;
    exportLimitTargetSolarWatts: number;
    generationLimitWatts: number;
    targetSolarWatts: number;
    targetSolarPowerRatio: number;
}) {
    if (!influxDB) {
        return;
    }

    influxDB.writeApi.writePoint(
        new Point('inverterControl')
            .timestamp(new Date())
            .booleanField('disconnect', disconnect)
            .floatField('siteWatts', siteWatts)
            .floatField('solarWatts', solarWatts)
            .floatField('exportLimitWatts', exportLimitWatts)
            .floatField(
                'exportLimitTargetSolarWatts',
                exportLimitTargetSolarWatts,
            )
            .floatField('generationLimitWatts', generationLimitWatts)
            .floatField('targetSolarWatts', targetSolarWatts)
            .floatField('targetSolarPowerRatio', targetSolarPowerRatio),
    );
}

export function writeAmberPrice(number: number | undefined) {
    if (!influxDB) {
        return;
    }

    if (number === undefined) {
        return;
    }

    influxDB.writeApi.writePoint(
        new Point('amber').timestamp(new Date()).floatField('price', number),
    );
}

export function writeControlLimit({ limit }: { limit: InverterControlLimit }) {
    if (!influxDB) {
        return;
    }

    const point = new Point('controlLimit')
        .timestamp(new Date())
        .tag('name', limit.source);

    if (limit.opModConnect !== undefined) {
        point.booleanField('opModConnect', limit.opModConnect);
    }

    if (limit.opModEnergize !== undefined) {
        point.booleanField('opModEnergize', limit.opModEnergize);
    }

    if (limit.opModExpLimW !== undefined) {
        point.floatField('opModExpLimW', limit.opModExpLimW);
    }

    if (limit.opModGenLimW !== undefined) {
        point.floatField('opModGenLimW', limit.opModGenLimW);
    }

    if (limit.opModImpLimW !== undefined) {
        point.floatField('opModImpLimW', limit.opModImpLimW);
    }

    if (limit.opModLoadLimW !== undefined) {
        point.floatField('opModLoadLimW', limit.opModLoadLimW);
    }

    influxDB.writeApi.writePoint(point);
}

export function writeActiveControlLimit({
    limit,
}: {
    limit: ActiveInverterControlLimit;
}) {
    if (!influxDB) {
        return;
    }

    const now = new Date();

    if (limit.opModConnect !== undefined) {
        influxDB.writeApi.writePoint(
            new Point('activeControlLimit')
                .timestamp(now)
                .tag('name', limit.opModConnect.source)
                .booleanField('opModConnect', limit.opModConnect.value),
        );
    }

    if (limit.opModEnergize !== undefined) {
        influxDB.writeApi.writePoint(
            new Point('activeControlLimit')
                .timestamp(now)
                .tag('name', limit.opModEnergize.source)
                .booleanField('opModEnergize', limit.opModEnergize.value),
        );
    }

    if (limit.opModExpLimW !== undefined) {
        influxDB.writeApi.writePoint(
            new Point('activeControlLimit')
                .timestamp(now)
                .tag('name', limit.opModExpLimW.source)
                .floatField('opModExpLimW', limit.opModExpLimW.value),
        );
    }

    if (limit.opModGenLimW !== undefined) {
        influxDB.writeApi.writePoint(
            new Point('activeControlLimit')
                .timestamp(now)
                .tag('name', limit.opModGenLimW.source)
                .floatField('opModGenLimW', limit.opModGenLimW.value),
        );
    }

    if (limit.opModImpLimW !== undefined) {
        influxDB.writeApi.writePoint(
            new Point('activeControlLimit')
                .timestamp(now)
                .tag('name', limit.opModImpLimW.source)
                .floatField('opModImpLimW', limit.opModImpLimW.value),
        );
    }

    if (limit.opModLoadLimW !== undefined) {
        influxDB.writeApi.writePoint(
            new Point('activeControlLimit')
                .timestamp(now)
                .tag('name', limit.opModLoadLimW.source)
                .floatField('opModLoadLimW', limit.opModLoadLimW.value),
        );
    }
}

export type HistoryRange = '24h' | '7d' | '30d';

type PowerRow = {
    phase: string;
    type: string;
    _time: string;
    _value: number;
};

type LimitRow<T> = {
    name?: string;
    _measurement: string;
    _time: string;
    _value: T;
    control?: string;
};

export function queryPower(type: 'site' | 'der' | 'load', range: HistoryRange) {
    return queryHistory<PowerRow>(
        range,
        flux`r._measurement == "sample" and r._field == "realPower" and r.type == ${type} and r.phase == "net"`,
        true,
    );
}

export function queryLimit<T extends boolean | number>(
    field: ControlType,
    range: HistoryRange,
) {
    return queryHistory<LimitRow<T>>(
        range,
        flux`(r._measurement == "controlScheduler" or r._measurement == "controlLimit") and r._field == ${field}`,
        false,
    );
}

async function queryHistory<T>(
    range: HistoryRange,
    filter: ParameterizedQuery,
    power: boolean,
) {
    if (!influxDB) {
        throw new Error("InfluxDB isn't available");
    }
    const { queryApi, bucket } = influxDB;
    const hour = 3_600_000;
    const now = Date.now();
    const hours = { '24h': 24, '7d': 168, '30d': 720 }[range];
    const start = new Date(now - hours * hour);
    const stop = new Date(now);
    const window = range === '24h' ? '1m' : range === '7d' ? '15m' : '1h';
    const aggregate = power && range !== '24h' ? 'mean' : 'last';

    function read(source: string, from: Date, to: Date) {
        return queryApi.collectRows<T>(flux`
from(bucket: ${source})
  |> range(start: ${from}, stop: ${to})
  |> filter(fn: (r) => ${filter})
  |> aggregateWindow(every: ${fluxDuration(window)}, fn: ${fluxExpression(aggregate)}, createEmpty: false)
`);
    }

    if (range === '24h' || !historyBucket) {
        return read(bucket, start, stop);
    }

    // Align both reads to a whole hour inside raw retention. No window
    // straddles the boundary, even when viewing hourly averages.
    const split = new Date(Math.ceil(now / hour) * hour - 24 * hour);
    const [older, recent] = await Promise.all([
        read(historyBucket, start, split),
        read(bucket, split, stop),
    ]);
    return older.concat(recent);
}

export function writeLoadWatts(loadWatts: number) {
    if (!influxDB) {
        return;
    }

    influxDB.writeApi.writePoint(
        new Point('sample')
            .timestamp(new Date())
            .tag('type', 'load')
            .tag('phase', 'net')
            .floatField('realPower', loadWatts),
    );
}

export function writeLatency({
    field,
    duration,
    tags,
}: {
    field: string;
    duration: number;
    tags?: Record<string, string>;
}) {
    if (!influxDB) {
        return;
    }

    const point = new Point('latency')
        .timestamp(new Date())
        .floatField(field, duration);

    if (tags) {
        for (const [name, value] of objectEntriesWithType(tags)) {
            point.tag(name, value);
        }
    }

    influxDB.writeApi.writePoint(point);
}
