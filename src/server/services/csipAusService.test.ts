import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCsipAusStatus } from './csipAusService.js';

const { getCsipAusControlStateMock } = vi.hoisted(() => ({
    getCsipAusControlStateMock: vi.fn(),
}));

vi.mock('./coordinatorService.js', () => ({
    coordinatorService: {
        getCsipAusControlState: getCsipAusControlStateMock,
    },
}));

describe('getCsipAusStatus', () => {
    beforeEach(() => {
        getCsipAusControlStateMock.mockReset();
    });

    it('reports inverter defaults when the coordinator is stopped', () => {
        const status = getCsipAusStatus();

        expect(status).toMatchObject({
            enabled: false,
            connected: false,
            lfdi: null,
            sfdi: null,
            programs: [],
            lastDerProgramPollAt: null,
        });
        expect(status.limits.opModConnect).toEqual({
            current: null,
            fallback: { value: true, source: 'inverterDefault' },
        });
        expect(status.limits.opModEnergize.fallback).toEqual({
            value: true,
            source: 'inverterDefault',
        });
        expect(status.limits.opModExpLimW.fallback).toEqual({
            value: null,
            source: 'inverterDefault',
        });
    });

    it('reports the selected DER default and preserves false and zero values', () => {
        const lastDerProgramPollAt = new Date('2026-01-01T00:00:00Z');
        const programs = [
            {
                mRID: 'higher-priority',
                fsaMRID: 'fsa',
                primacy: 1,
                eventCount: 2,
                selectedDefault: true,
                defaultDerControl: {
                    mRID: 'selected',
                    derControlBase: {
                        opModConnect: false,
                        opModGenLimW: { value: 25, multiplier: 2 },
                    },
                },
            },
            {
                mRID: 'lower-priority',
                fsaMRID: 'fsa',
                primacy: 2,
                eventCount: 1,
                selectedDefault: false,
                defaultDerControl: {
                    mRID: 'competing',
                    derControlBase: {
                        opModExpLimW: { value: 5, multiplier: 3 },
                    },
                },
            },
        ];
        getCsipAusControlStateMock.mockReturnValue({
            setpoint: {
                getStatus: () => ({
                    connected: true,
                    lfdi: 'LFDI',
                    sfdi: 'SFDI',
                }),
                getDiagnostics: () => ({
                    lastDerProgramPollAt,
                    controlsDataSource: 'server',
                    programs,
                    fixedDefault: {
                        exportLimitWatts: 1000,
                        importLimitWatts: 2000,
                    },
                }),
                getDefaultLimits: () => ({
                    source: 'defaultDerControl',
                    opModConnect: false,
                    opModGenLimW: 2500,
                }),
            },
            activeLimits: { opModExpLimW: { value: 0, source: 'mqtt' } },
        });

        const status = getCsipAusStatus();

        expect(status).toMatchObject({
            enabled: true,
            connected: true,
            lfdi: 'LFDI',
            sfdi: 'SFDI',
            lastDerProgramPollAt,
            controlsDataSource: 'server',
            programs,
        });
        expect(status.limits.opModConnect.fallback).toEqual({
            value: false,
            source: 'defaultDerControl',
        });
        expect(status.limits.opModGenLimW.fallback).toEqual({
            value: 2500,
            source: 'defaultDerControl',
        });
        expect(status.limits.opModExpLimW).toEqual({
            current: { value: 0, source: 'mqtt' },
            fallback: { value: null, source: 'inverterDefault' },
        });
    });

    it('reports configured fixed limits when there is no default DER control', () => {
        getCsipAusControlStateMock.mockReturnValue({
            setpoint: {
                getStatus: () => ({}),
                getDiagnostics: () => ({
                    programs: [],
                    fixedDefault: {
                        exportLimitWatts: 0,
                        importLimitWatts: 2000,
                    },
                }),
                getDefaultLimits: () => ({
                    source: 'fixedDefault',
                    opModExpLimW: 0,
                    opModImpLimW: 2000,
                }),
            },
        });

        const { limits } = getCsipAusStatus();

        expect(limits.opModExpLimW.fallback).toEqual({
            value: 0,
            source: 'fixedDefault',
        });
        expect(limits.opModImpLimW.fallback).toEqual({
            value: 2000,
            source: 'fixedDefault',
        });
    });
});
