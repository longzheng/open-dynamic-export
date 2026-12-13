import { describe, expect, it, vi } from 'vitest';
import { generateMockDERControl } from '../../../tests/sep2/DERControl.js';
import { generateMockDERProgram } from '../../../tests/sep2/DERProgram.js';
import { generateMockFunctionSetAssignments } from '../../../tests/sep2/FunctionSetAssignments.js';
import { CurrentStatus } from '../models/currentStatus.js';
import { ResponseStatus } from '../models/responseStatus.js';
import {
    DerControlsHelper,
    sortMergedControlsDataByStartTimeAscending,
} from './derControls.js';
import type { MergedControlsData } from './derControls.js';

describe('DerControlsHelper', () => {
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
