import { expect, it } from 'vitest';
import { generateControlsModelWriteFromInverterConfiguration } from '../../inverter/sunspec/index.js';
import { gemerateSmaCore1InverterControl2 } from '../../inverter/sma/index.js';
import {
    calculateInverterConfiguration,
    getActiveInverterControlLimit,
} from './inverterController.js';

it.each([
    [false, false, 'disconnect'],
    [false, true, 'disconnect'],
    [false, undefined, 'disconnect'],
    [true, false, 'deenergize'],
    [undefined, false, 'deenergize'],
    [true, true, 'limit'],
    [true, undefined, 'limit'],
    [undefined, true, 'limit'],
    [undefined, undefined, 'limit'],
] as const)(
    'connect=%s, energize=%s sends %s to both drivers',
    (opModConnect, opModEnergize, mode) => {
        const activeInverterControlLimit = getActiveInverterControlLimit([
            {
                source: 'csipAus',
                opModConnect,
                opModEnergize,
                opModExpLimW: 2000,
                opModGenLimW: undefined,
                opModImpLimW: undefined,
                opModLoadLimW: undefined,
            },
        ]);
        const inverterConfiguration = calculateInverterConfiguration({
            activeInverterControlLimit,
            siteWatts: 0,
            solarWatts: 0,
            nameplateMaxW: 5000,
            maxInvertersCount: 1,
        });
        expect(inverterConfiguration.type).toBe(mode);
        const sunspec = generateControlsModelWriteFromInverterConfiguration({
            inverterConfiguration,
            controlsModel: { WMaxLimPct_SF: 0 } as never,
        });
        const sma = gemerateSmaCore1InverterControl2({ inverterConfiguration });
        expect(sunspec.Conn).toBe(mode === 'disconnect' ? 0 : 1);
        expect(sma.FstStop).toBe(mode === 'disconnect' ? 381 : 1467);
        expect(sunspec.WMaxLimPct).toBe(mode === 'limit' ? 40 : 0);
        expect(sma.WModCfg_WCtlComCfg_WNomPrc).toBe(
            mode === 'limit' ? 4000 : 0,
        );
    },
);
