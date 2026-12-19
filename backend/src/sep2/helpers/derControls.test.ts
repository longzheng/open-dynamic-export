import { describe, expect, it, vi } from 'vitest';
import { generateMockDERControl } from '../../../tests/sep2/DERControl.js';
import { generateMockDERProgram } from '../../../tests/sep2/DERProgram.js';
import { generateMockFunctionSetAssignments } from '../../../tests/sep2/FunctionSetAssignments.js';
import { CurrentStatus } from '../models/currentStatus.js';
import type { DefaultDERControl } from '../models/defaultDerControl.js';
import { ResponseStatus } from '../models/responseStatus.js';
import {
    DerControlsHelper,
    sortMergedControlsDataByStartTimeAscending,
} from './derControls.js';
import type { MergedControlsData } from './derControls.js';
import type { DerProgramListData } from './derProgramList.js';

describe('DerControlsHelper', () => {
    function programWithDefault(
        primacy: number,
        settings: Partial<DefaultDERControl> = {},
    ) {
        const program = generateMockDERProgram({ primacy });
        return {
            program,
            defaultDerControl: {
                mRID: `default-${program.mRID}`,
                subscribable: false,
                derControlBase: {},
                ...settings,
            },
        };
    }

    function selectDefault(derProgramList: DerProgramListData) {
        const helper = new DerControlsHelper({
            responses: { respondDerControl: vi.fn() },
        });
        helper.updateFsaData([
            {
                functionSetAssignments: generateMockFunctionSetAssignments({}),
                derProgramList,
            },
        ]);
        return helper.selectedDefaultControl;
    }

    it.each([
        { derControlBase: { opModExpLimW: { value: 0, multiplier: 0 } } },
        { derControlBase: { opModConnect: false } },
        { derControlBase: { rampTms: 0 } },
        { setGradW: 0 },
        { setSoftGradW: 0 },
    ])(
        'prefers the first configured default at equal primacy for %j',
        (settings) => {
            const configured = programWithDefault(1, settings);
            const selected = selectDefault([
                programWithDefault(1),
                configured,
                programWithDefault(1, { setGradW: 167 }),
            ]);

            expect(selected?.defaultControl).toBe(configured.defaultDerControl);
        },
    );

    it('keeps the first empty default when only lower-priority programs have settings', () => {
        const first = programWithDefault(1);
        const selected = selectDefault([
            programWithDefault(2, { setGradW: 167 }),
            first,
            programWithDefault(1),
        ]);

        expect(selected?.program).toBe(first.program);
    });

    it('should respond to new DERControls', () => {
        const respondDerControlSpy = vi.fn().mockResolvedValue(undefined);
        const derControlsHelper = new DerControlsHelper({
            responses: { respondDerControl: respondDerControlSpy },
        });

        derControlsHelper.updateFsaData([
            {
                functionSetAssignments: generateMockFunctionSetAssignments({}),
                derProgramList: [
                    {
                        program: generateMockDERProgram({}),
                        derControls: [
                            generateMockDERControl({
                                eventStatus: {
                                    currentStatus: CurrentStatus.Scheduled,
                                },
                                derControlBase: {},
                            }),
                        ],
                        defaultDerControl: undefined,
                    },
                ],
            },
        ]);

        expect(respondDerControlSpy).toHaveBeenCalledTimes(1);
    });

    it('should respond to superseded DERControls without scheduling them', () => {
        const respondDerControlSpy = vi.fn().mockResolvedValue(undefined);
        const derControlsHelper = new DerControlsHelper({
            responses: { respondDerControl: respondDerControlSpy },
        });
        const dataSpy = vi.fn();
        derControlsHelper.on('data', dataSpy);

        const supersededControl = generateMockDERControl({
            eventStatus: {
                currentStatus: CurrentStatus.Superseded,
            },
            derControlBase: {},
        });

        derControlsHelper.updateFsaData([
            {
                functionSetAssignments: generateMockFunctionSetAssignments({}),
                derProgramList: [
                    {
                        program: generateMockDERProgram({}),
                        derControls: [supersededControl],
                        defaultDerControl: undefined,
                    },
                ],
            },
        ]);

        expect(respondDerControlSpy).toHaveBeenCalledWith(
            expect.objectContaining({
                mRID: supersededControl.mRID,
                status: ResponseStatus.EventSuperseded,
            }),
        );
        expect(dataSpy).toHaveBeenCalledWith({
            activeOrScheduledControls: [],
            fallbackControl: { type: 'none' },
        });
    });
});

describe('sortMergedControlsDataByStartTimeAscending', () => {
    it('should sort by start time ascending', () => {
        const control1: MergedControlsData = {
            fsa: generateMockFunctionSetAssignments({}),
            program: generateMockDERProgram({}),
            control: generateMockDERControl({
                interval: { start: new Date('2024-01-01T00:00:06Z') },
            }),
        };

        const control2: MergedControlsData = {
            fsa: generateMockFunctionSetAssignments({}),
            program: generateMockDERProgram({}),
            control: generateMockDERControl({
                interval: { start: new Date('2024-01-01T00:00:03Z') },
            }),
        };

        const controls: MergedControlsData[] = [control1, control2];

        const result = controls.sort(
            sortMergedControlsDataByStartTimeAscending,
        );

        expect(result[0]?.control).toEqual(control2.control);
    });
});
