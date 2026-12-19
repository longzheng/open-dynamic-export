import {
    queryPower,
    queryLimit,
    type HistoryRange,
} from '../../helpers/influxdb.js';

export function getRealPowerSite(range: HistoryRange) {
    return queryPower('site', range);
}

export function getDERRealPower(range: HistoryRange) {
    return queryPower('der', range);
}

export function getLoadRealPower(range: HistoryRange) {
    return queryPower('load', range);
}

export function getExportLimit(range: HistoryRange) {
    return queryLimit<number>('opModExpLimW', range);
}

export function getGenerationLimit(range: HistoryRange) {
    return queryLimit<number>('opModGenLimW', range);
}

export function getImportLimit(range: HistoryRange) {
    return queryLimit<number>('opModImpLimW', range);
}

export function getLoadLimit(range: HistoryRange) {
    return queryLimit<number>('opModLoadLimW', range);
}

export function getConnection(range: HistoryRange) {
    return queryLimit<boolean>('opModConnect', range);
}

export function getEnergize(range: HistoryRange) {
    return queryLimit<boolean>('opModEnergize', range);
}
