// A measurement name alone is not evidence that this app owns the data.
// Check the field and the complete tag set for every series before changing retention.
export type Series = Record<string, string> & {
    _field: string;
    _measurement: string;
};

const metadata = new Set([
    'result',
    'table',
    '_start',
    '_stop',
    '_time',
    '_value',
    '_field',
    '_measurement',
]);
const controlFields = [
    'opModConnect',
    'opModEnergize',
    'opModExpLimW',
    'opModGenLimW',
    'opModImpLimW',
    'opModLoadLimW',
];
const sources = [
    'fixed',
    'mqtt',
    'csipAus',
    'twoWayTariff',
    'negativeFeedIn',
    'batteryChargeBuffer',
    'sep2',
];
const inverterFields = [
    'disconnect',
    'siteWatts',
    'solarWatts',
    'exportLimitWatts',
    'exportLimitTargetSolarWatts',
    'generationLimitWatts',
    'targetSolarWatts',
    'targetSolarPowerRatio',
    // Earlier inverter controllers also logged ramping and de-energization.
    'currentPowerRatio',
    'rampedTargetSolarPowerRatio',
    'deenergize',
];

export function isExportSeries(row: Series) {
    const { _field: field } = row;
    const tags = Object.keys(row).filter((key) => !metadata.has(key));
    function hasTags(...expected: string[]) {
        return (
            tags.length === expected.length &&
            expected.every((key) => tags.includes(key) && row[key])
        );
    }

    switch (row._measurement) {
        case 'monitoringSample':
        case 'sample': {
            if (row['type'] === 'load')
                return (
                    row._measurement === 'sample' &&
                    field === 'realPower' &&
                    row['phase'] === 'net' &&
                    hasTags('type', 'phase')
                );
            if (row['type'] !== 'site' && row['type'] !== 'der') return false;
            // Prior to v0.6, unphased samples used phase=none. Early DER
            // monitoring also reported reactive power with no phase tag.
            if (field === 'frequency')
                return (
                    hasTags('type') ||
                    (row['phase'] === 'none' && hasTags('type', 'phase'))
                );
            if (
                row._measurement === 'monitoringSample' &&
                row['type'] === 'der' &&
                field === 'reactivePower' &&
                hasTags('type')
            )
                return true;
            if (!hasTags('type', 'phase')) return false;
            const phase =
                row['phase'] === 'A' ||
                row['phase'] === 'B' ||
                row['phase'] === 'C';
            if (field === 'voltage') return phase;
            return (
                (field === 'realPower' || field === 'reactivePower') &&
                (phase || row['phase'] === 'net' || row['phase'] === 'none')
            );
        }
        case 'controlLimit':
        case 'activeControlLimit':
            return (
                controlFields.includes(field) &&
                hasTags('name') &&
                (sources.includes(row['name'] ?? '') ||
                    (row._measurement === 'controlLimit' &&
                        ['amber', 'ausgridEA029', 'sapnRELE2W'].includes(
                            row['name'] ?? '',
                        )))
            );
        case 'controlScheduler':
            return (
                controlFields.includes(field) &&
                hasTags('control') &&
                (row['control'] === 'active' || row['control'] === 'default')
            );
        case 'inverterControl':
            return inverterFields.includes(field) && hasTags();
        case 'amber':
            return field === 'price' && hasTags();
        case 'latency':
            switch (field) {
                case 'applyControlLoop':
                case 'controlLimitsLoop':
                    return hasTags();
                case 'inverterDataPoller':
                    return hasTags('inverterIndex', 'inverterPollerName');
                case 'siteSamplePoller':
                    return hasTags('meterPollerName');
                // v0.7–v0.9 pollers recorded latency per device model.
                case 'sunSpecInverterDataPoller':
                case 'SmaInverterDataPoller': {
                    const models =
                        field === 'sunSpecInverterDataPoller'
                            ? [
                                  'inverter',
                                  'nameplate',
                                  'settings',
                                  'status',
                                  'controls',
                              ]
                            : [
                                  'inverter',
                                  'nameplate',
                                  'gridMs',
                                  'operation',
                                  'inverterControl',
                              ];
                    return (
                        hasTags('inverterIndex', 'model') &&
                        /^\d+$/.test(row['inverterIndex'] ?? '') &&
                        models.includes(row['model'] ?? '')
                    );
                }
                case 'sunSpecModelFactory':
                    if (
                        row['operation'] !== 'read' &&
                        row['operation'] !== 'write'
                    )
                        return false;
                    // Connection details were added after v0.9.0-beta.
                    if (
                        hasTags(
                            'operation',
                            'model',
                            'addressStart',
                            'addressLength',
                        )
                    ) {
                        return (
                            /^\d+$/.test(row['addressStart'] ?? '') &&
                            /^\d+$/.test(row['addressLength'] ?? '')
                        );
                    }
                    return (
                        hasTags(
                            'operation',
                            'connectionType',
                            'connectionAddress',
                            'unitId',
                            'model',
                            'addressStart',
                            'addressLength',
                        ) &&
                        (row['connectionType'] === 'tcp' ||
                            row['connectionType'] === 'rtu')
                    );
                default:
                    return false;
            }
        default:
            return false;
    }
}
