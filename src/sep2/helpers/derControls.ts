import EventEmitter from 'events';
import type { Logger } from 'pino';
import type { DERControl } from '../models/derControl.js';
import type { DERProgram } from '../models/derProgram.js';
import type { FunctionSetAssignments } from '../models/functionSetAssignments.js';
import { pinoLogger } from '../../helpers/logger.js';
import type { DefaultDERControl } from '../models/defaultDerControl.js';
import { CurrentStatus } from '../models/currentStatus.js';
import { ResponseStatus } from '../models/responseStatus.js';
import type { FunctionSetAssignmentsListData } from './functionSetAssignmentsList.js';
import type { DerControlResponseHelper } from './derControlResponse.js';
import { getDerControlEndDate, sortByProgramPrimacy } from './derControl.js';
import type { FallbackControl } from './fallbackControl.js';

export type MergedControlsData = {
    fsa: FunctionSetAssignments;
    program: DERProgram;
    control: DERControl;
};

export type MergedDefaultControlsData = {
    fsa: FunctionSetAssignments;
    program: DERProgram;
    defaultControl: DefaultDERControl;
};

export type DerControlsHelperChangedData = {
    activeOrScheduledControls: MergedControlsData[];
    fallbackControl: FallbackControl;
};

type Responses = Pick<DerControlResponseHelper, 'respondDerControl'>;

export class DerControlsHelper extends EventEmitter<{
    data: [DerControlsHelperChangedData];
}> {
    private logger: Logger;
    private derControlResponseHelper: Responses;
    private fallbackControl: ReturnType<typeof getDefaultDerControl> = {
        type: 'none',
    };
    private cachedControlsData: MergedControlsData[] = [];

    constructor({ responses }: { responses: Responses }) {
        super();

        this.logger = pinoLogger.child({ module: 'DerControlsHelper' });
        this.derControlResponseHelper = responses;
    }

    updateFsaData(fsaData: FunctionSetAssignmentsListData) {
        this.fallbackControl = getDefaultDerControl(fsaData);
        this.updateEvents(fsaData);
    }

    get selectedDefaultControl() {
        return this.fallbackControl.type === 'default'
            ? this.fallbackControl.data
            : undefined;
    }

    // A live event for one assignment must not clear another assignment's
    // default while its program list is being discovered.
    updateEvents(fsaData: FunctionSetAssignmentsListData) {
        const now = new Date();

        // assumptions
        // - events are considered immutable besides the status
        //      from the IEEE 2030.5-2018 spec page 90
        //      Editing Events SHALL NOT be allowed except for updating status. Service providers SHALL
        //      cancel Events that they wish clients to not act upon and/or provide new superseding Events.
        // - missing/deleted events are not cancellations
        //      from the SEP2 spec page 91
        //      When an Event is removed from the server (e.g., due to limited storage space for the Event list)
        //      clients SHALL NOT assume the Event has been cancelled. Client devices SHALL only act on a
        //      cancellation as indicated in the rules above or an update to the Event’s Status attribute

        const newControlsData = mapMergedControlsData({ fsaData })
            // because we merged all controls across different programs and FSAs, they are ordered by FSAs/programs
            // sort all controls across all programs and FSAs
            .sort(sortMergedControlsDataByStartTimeAscending);

        // to handle missing/delete controls which are not considered cancelled
        const activeOrScheduledControls = this.cachedControlsData.filter(
            (controlData) =>
                // get existing controls that have not ended
                getDerControlEndDate(controlData.control) > now &&
                // get existing controls that are not in the new controls
                !newControlsData.some(
                    (newControl) =>
                        newControl.control.mRID === controlData.control.mRID &&
                        newControl.program.mRID === controlData.program.mRID &&
                        newControl.fsa.mRID === controlData.fsa.mRID,
                ),
        );

        for (const controlData of newControlsData) {
            // always send event received responses for new events
            void this.derControlResponseHelper.respondDerControl({
                mRID: controlData.control.mRID,
                replyToHref: controlData.control.replyToHref,
                responseRequired: controlData.control.responseRequired,
                status: ResponseStatus.EventReceived,
            });

            // When a client receives an Event with the Specified End Time in the past (Specified End Time <
            // Current Time), this Event SHALL be ignored. Note that the Duration Randomization is not used in
            // this calculation.
            if (getDerControlEndDate(controlData.control) < now) {
                continue;
            }

            // respond to the various events based on their status
            // note: this does not handle overlapping events because that is specific to a control type (e.g. OpModExpLim)
            // needs to be handled by ControlScheduler
            switch (controlData.control.eventStatus.currentStatus) {
                // Client devices SHALL be aware of Cancelled with Randomization events,
                // determine if the Cancelled event applies to them, and cancel the event immediately, using the larger of
                // (absolute value of randomizeStart) and (absolute value of randomizeDuration) as the end randomization, in
                // seconds. This Status.type SHALL NOT be used with “regular” Events, only with specializations of RandomizableEvent.
                case CurrentStatus.Cancelled:
                case CurrentStatus.CancelledWithRandomization: {
                    void this.derControlResponseHelper.respondDerControl({
                        mRID: controlData.control.mRID,
                        replyToHref: controlData.control.replyToHref,
                        responseRequired: controlData.control.responseRequired,
                        status: ResponseStatus.EventCancelled,
                    });

                    continue;
                }

                case CurrentStatus.Superseded: {
                    void this.derControlResponseHelper.respondDerControl({
                        mRID: controlData.control.mRID,
                        replyToHref: controlData.control.replyToHref,
                        responseRequired: controlData.control.responseRequired,
                        status: ResponseStatus.EventSuperseded,
                    });

                    continue;
                }

                // control response handled by ControlScheduler logic
                case CurrentStatus.Scheduled:
                case CurrentStatus.Active: {
                    break;
                }
            }

            // add control to active controls
            activeOrScheduledControls.push(controlData);
        }

        this.emit('data', {
            activeOrScheduledControls,
            fallbackControl: this.fallbackControl,
        });

        this.cachedControlsData = activeOrScheduledControls;
    }

    destroy() {
        // no op
    }
}

function hasDefaultSettings({
    derControlBase,
    setGradW,
    setSoftGradW,
}: DefaultDERControl) {
    return [setGradW, setSoftGradW, ...Object.values(derControlBase)].some(
        (value) => value !== undefined,
    );
}

function getDefaultDerControl(fsaData: FunctionSetAssignmentsListData) {
    const defaults = mapMergedDefaultControlsData({ fsaData }).sort(
        sortByProgramPrimacy,
    );
    const first = defaults.at(0);
    if (!first) {
        return { type: 'none' } as const;
    }

    // CSIP-AUS does not clearly define how to choose between empty and
    // configured defaults at equal primacy. This tie-break exists solely for
    // CACTUS GEN-10 testing, where Envoy can list an empty default first.
    const configured = defaults.find(
        ({ program, defaultControl }) =>
            program.primacy === first.program.primacy &&
            hasDefaultSettings(defaultControl),
    );
    return { type: 'default', data: configured ?? first } as const;
}

function mapMergedControlsData({
    fsaData,
}: {
    fsaData: FunctionSetAssignmentsListData;
}): MergedControlsData[] {
    const mergedControlsData: MergedControlsData[] = [];

    for (const functionSetAssignments of fsaData) {
        for (const program of functionSetAssignments.derProgramList ?? []) {
            for (const control of program.derControls ?? []) {
                mergedControlsData.push({
                    fsa: functionSetAssignments.functionSetAssignments,
                    program: program.program,
                    control,
                });
            }
        }
    }

    return mergedControlsData;
}

function mapMergedDefaultControlsData({
    fsaData,
}: {
    fsaData: FunctionSetAssignmentsListData;
}): MergedDefaultControlsData[] {
    const mergedDefaultControlsData: MergedDefaultControlsData[] = [];

    for (const functionSetAssignments of fsaData) {
        for (const program of functionSetAssignments.derProgramList ?? []) {
            if (!program.defaultDerControl) {
                continue;
            }

            mergedDefaultControlsData.push({
                fsa: functionSetAssignments.functionSetAssignments,
                program: program.program,
                defaultControl: program.defaultDerControl,
            });
        }
    }

    return mergedDefaultControlsData;
}

export function sortMergedControlsDataByStartTimeAscending(
    a: MergedControlsData,
    b: MergedControlsData,
) {
    return (
        a.control.interval.start.getTime() - b.control.interval.start.getTime()
    );
}
