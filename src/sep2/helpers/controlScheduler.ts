import { randomInt } from 'crypto';
import type { Logger } from 'pino';
import { addSeconds, isEqual, max, min } from 'date-fns';
import type { SEP2Client } from '../client.js';
import { pinoLogger } from '../../helpers/logger.js';
import { CappedArrayStack } from '../../helpers/cappedArrayStack.js';
import type { DERControlBase } from '../models/derControlBase.js';
import { writeControlSchedulerPoints } from '../../helpers/influxdb.js';
import type { DERControl } from '../models/derControl.js';
import { ResponseStatus } from '../models/responseStatus.js';
import type { ResponseRequiredType } from '../models/responseRequired.js';
import type {
    DerControlsHelperChangedData,
    MergedControlsData,
} from './derControls.js';
import { DerControlResponseHelper } from './derControlResponse.js';
import {
    getDerControlEndDate,
    sortByProgramPrimacyAndEventCreationTime,
} from './derControl.js';
import type { FallbackControl } from './fallbackControl.js';

export type ControlType = Exclude<keyof DERControlBase, 'rampTms'>;

type DERControlBaseValueOfType<ControlKey extends ControlType> =
    | {
          type: 'active' | 'default';
          control: DERControlBase[ControlKey];
          rampTms: DERControlBase['rampTms'];
      }
    | { type: 'none'; control: undefined };

export type RandomizedControlSchedule = ControlSchedule & {
    effectiveStartInclusive: Date;
    effectiveEndExclusive: Date;
};

export type ControlSchedule = {
    // these values are lifted from the MergedControlsData for convenience
    startInclusive: Date;
    endExclusive: Date;
    randomizeStart: number | undefined;
    randomizeDuration: number | undefined;
    mRID: string;
    derControlBase: DERControlBase;
    responseRequired: ResponseRequiredType;
    replyToHref: string | undefined;
};

type ScheduleState =
    | { type: 'fallback'; schedule: null }
    | { type: 'active'; schedule: RandomizedControlSchedule };

// Schedule identity is the mRID. Repeated polls must preserve the randomized
// interval and must not acknowledge the same transition twice.
function scheduleTransition(
    previous: ScheduleState,
    next: RandomizedControlSchedule | null,
    now: Date,
) {
    if (previous.schedule?.mRID === next?.mRID) return;
    const state: ScheduleState = next
        ? { type: 'active', schedule: next }
        : { type: 'fallback', schedule: null };
    const exit =
        previous.type === 'fallback'
            ? 'none'
            : previous.schedule.effectiveEndExclusive <= now
              ? 'completed'
              : 'aborted';
    return { state, exit } as const;
}

export class ControlSchedulerHelper<ControlKey extends ControlType> {
    private client: SEP2Client;
    private derControlResponseHelper: DerControlResponseHelper;
    private logger: Logger;
    private controlType: ControlKey;
    private fallbackControl: FallbackControl = {
        type: 'none',
    };
    private controlSchedules: RandomizedControlSchedule[] = [];
    private state: ScheduleState = { type: 'fallback', schedule: null };
    private supersededControlMRIDs = new CappedArrayStack<string>({
        limit: 1000,
    });

    constructor({
        client,
        controlType,
    }: {
        client: SEP2Client;
        controlType: ControlKey;
    }) {
        this.client = client;
        this.controlType = controlType;
        this.derControlResponseHelper = new DerControlResponseHelper({
            client,
        });
        this.logger = pinoLogger.child({
            module: 'ControlSchedulerHelper',
            controlType,
        });
    }

    getControlSchedules() {
        return this.controlSchedules;
    }

    updateFallbackControl(fallbackControl: FallbackControl) {
        this.fallbackControl = fallbackControl;
    }

    updateControlsData({
        activeOrScheduledControls,
        fallbackControl,
    }: DerControlsHelperChangedData) {
        this.updateFallbackControl(fallbackControl);

        const controlsOfType = filterControlsOfType({
            activeOrScheduledControls,
            type: this.controlType,
        });

        const generatedControlSchedules = generateControlsSchedule({
            activeOrScheduledControlsOfType: controlsOfType,
            supersededControlMRIDs: this.supersededControlMRIDs,
            onSupersededControl: ({
                supersededControl,
                supersedingControl,
            }) => {
                this.logger.debug(
                    {
                        supersededControl,
                        supersedingControl,
                    },
                    'Control schedule superseded',
                );

                void this.derControlResponseHelper.respondDerControl({
                    mRID: supersededControl.mRID,
                    replyToHref: supersededControl.replyToHref,
                    responseRequired: supersededControl.responseRequired,
                    status: ResponseStatus.EventSuperseded,
                });
            },
        });

        this.controlSchedules = applyRandomizationToControlSchedule({
            activeControlSchedule: this.state.schedule,
            controlSchedules: generatedControlSchedules,
        });

        this.logger.debug(
            { controlSchedules: this.controlSchedules },
            'Updated control schedules',
        );
    }

    public getActiveScheduleDerControlBaseValue(): DERControlBaseValueOfType<ControlKey> {
        const now = new Date();

        // calculate the active control schedule from the schedule
        const newActiveControlSchedule =
            this.findActiveControlScheduleForNow(now);

        this.transitionTo(newActiveControlSchedule, now);
        return this.getCurrentControlBaseValue();
    }

    private transitionTo(
        newActiveControlSchedule: RandomizedControlSchedule | null,
        now: Date,
    ) {
        const transition = scheduleTransition(
            this.state,
            newActiveControlSchedule,
            now,
        );
        if (!transition) return;
        const previousActiveControlSchedule = this.state.schedule;
        this.state = transition.state;

        if (previousActiveControlSchedule) {
            if (transition.exit === 'completed') {
                this.logger.info(
                    {
                        activeControlSchedule: previousActiveControlSchedule,
                        now,
                    },
                    'Active control schedule completed',
                );

                void this.derControlResponseHelper.respondDerControl({
                    mRID: previousActiveControlSchedule.mRID,
                    replyToHref: previousActiveControlSchedule.replyToHref,
                    responseRequired:
                        previousActiveControlSchedule.responseRequired,
                    status: ResponseStatus.EventCompleted,
                });
            } else {
                this.logger.warn(
                    {
                        activeControlSchedule: previousActiveControlSchedule,
                        now,
                    },
                    'Active control schedule aborted before end time',
                );
            }

            // remove the active control schedule from the schedule list
            this.controlSchedules = this.controlSchedules.filter(
                (schedule) =>
                    schedule.mRID !== previousActiveControlSchedule.mRID,
            );
        }

        if (newActiveControlSchedule) {
            this.logger.info(
                { newActiveControlSchedule, now },
                'Active control schedule started',
            );

            void this.derControlResponseHelper.respondDerControl({
                mRID: newActiveControlSchedule.mRID,
                replyToHref: newActiveControlSchedule.replyToHref,
                responseRequired: newActiveControlSchedule.responseRequired,
                status: ResponseStatus.EventStarted,
                requestConfig: {
                    // Energex recommends retrying until the event ends.
                    retry: {
                        until: newActiveControlSchedule.effectiveEndExclusive,
                    },
                },
            });
        } else {
            this.logger.info(
                { defaultControl: this.fallbackControl, now },
                'Default control started',
            );
        }
    }

    private getCurrentControlBaseValue(): DERControlBaseValueOfType<ControlKey> {
        writeControlSchedulerPoints({
            activeControlSchedule: this.state.schedule,
            controlType: this.controlType,
            fallbackControl: this.fallbackControl,
        });

        if (this.state.type === 'active') {
            const controlBase = this.state.schedule.derControlBase;

            return {
                type: 'active',
                control: controlBase[this.controlType],
                rampTms: controlBase.rampTms,
            };
        }

        return this.getFallbackControlBaseValue();
    }

    getFallbackControlBaseValue(): DERControlBaseValueOfType<ControlKey> {
        switch (this.fallbackControl.type) {
            case 'default': {
                const controlBase =
                    this.fallbackControl.data.defaultControl.derControlBase;
                return {
                    type: 'default',
                    control: controlBase[this.controlType],
                    rampTms: controlBase.rampTms,
                };
            }
            case 'none':
                return { type: 'none', control: undefined };
        }
    }

    private findActiveControlScheduleForNow(
        now: Date,
    ): RandomizedControlSchedule | null {
        const nowSchedules = this.controlSchedules.filter(
            (control) =>
                control.effectiveStartInclusive <= now &&
                control.effectiveEndExclusive > now,
        );

        if (nowSchedules.length === 0) {
            return null;
        }

        if (nowSchedules.length > 1) {
            this.logger.error(
                { nowSchedules, now },
                'Multiple active control schedules found for the current time',
            );
            throw new Error('Multiple schedules found');
        }

        return nowSchedules[0]!;
    }
}

export function filterControlsOfType<
    T extends {
        control: Pick<MergedControlsData['control'], 'derControlBase'>;
    },
>({
    activeOrScheduledControls,
    type,
}: {
    activeOrScheduledControls: T[];
    type: ControlType;
}) {
    return activeOrScheduledControls.filter(
        ({ control }) =>
            Object.keys(control.derControlBase).includes(type) &&
            control.derControlBase[type] !== undefined,
    );
}

export function generateControlsSchedule({
    activeOrScheduledControlsOfType,
    supersededControlMRIDs,
    onSupersededControl,
}: {
    // assume only active or scheduled controls
    activeOrScheduledControlsOfType: MergedControlsData[];
    supersededControlMRIDs: CappedArrayStack<string>;
    onSupersededControl?: (controls: {
        supersededControl: DERControl;
        supersedingControl: DERControl;
    }) => void;
}): ControlSchedule[] {
    const sortedDatetimes = getSortedUniqueDatetimesFromControls(
        activeOrScheduledControlsOfType,
    );
    const chunkedControlsScheduleByPriority =
        buildChunkedControlsScheduleByPriority({
            activeOrScheduledControls: activeOrScheduledControlsOfType,
            sortedDatetimes,
            supersededControlMRIDs,
            onSupersededControl,
        });

    const joinedControlsSchedules = joinChunkedControlSchedules({
        chunkedSchedules: chunkedControlsScheduleByPriority,
    });

    return joinedControlsSchedules;
}

// get all unique start and end datetimes from a list of controls
export function getSortedUniqueDatetimesFromControls<
    T extends {
        control: Pick<MergedControlsData['control'], 'interval'>;
    },
>(controlsData: T[]): Date[] {
    // Set<Date> doesn't work so we need to store the getTime() value
    const datetimeUniqueValues = new Set<number>(
        controlsData.flatMap((controlData) => [
            controlData.control.interval.start.getTime(),
            getDerControlEndDate(controlData.control).getTime(),
        ]),
    );

    const sortedDatetime = Array.from(datetimeUniqueValues)
        .sort()
        .map((value) => new Date(value));

    return sortedDatetime;
}

// build a list of schedules for each time chunk (start/end)
// resolve multiple controls for the same time chunk by priority (and creation time)
// the output of this schedule may have multiple consecutive chunks that are for the same control
function buildChunkedControlsScheduleByPriority({
    activeOrScheduledControls,
    sortedDatetimes,
    supersededControlMRIDs,
    onSupersededControl,
}: {
    activeOrScheduledControls: MergedControlsData[];
    sortedDatetimes: Date[];
    supersededControlMRIDs: CappedArrayStack<string>;
    onSupersededControl?: (controls: {
        supersededControl: DERControl;
        supersedingControl: DERControl;
    }) => void;
}) {
    const controlsSchedules: ControlSchedule[] = [];

    for (let i = 0; i < sortedDatetimes.length; i++) {
        const datetimeEvent = sortedDatetimes[i]!;
        const nextdateTimeEvent = sortedDatetimes[i + 1] ?? null;

        // find all controls that are active at this datetime
        // we don't need to worry about when the control ends because we assume the next datetimeEvent will handle that
        const controlsAtTime = activeOrScheduledControls.filter(
            (control) =>
                !isControlSuperseded({
                    control,
                    supersededControlMRIDs,
                }) &&
                control.control.interval.start <= datetimeEvent &&
                getDerControlEndDate(control.control) > datetimeEvent,
        );

        if (controlsAtTime.length === 0) {
            continue;
        }

        // sort controls by priority
        const sortedControls = controlsAtTime.sort(
            sortByProgramPrimacyAndEventCreationTime,
        );

        // get the top priority control
        const firstControl = sortedControls.at(0)!;

        if (sortedControls.length > 1) {
            // for the superseded events we need to respond to
            const supersededControls = sortedControls.slice(1);

            for (const supersededControl of supersededControls) {
                if (
                    isControlSuperseded({
                        control: supersededControl,
                        supersededControlMRIDs,
                    })
                ) {
                    continue;
                }

                supersededControlMRIDs.push(supersededControl.control.mRID);

                void onSupersededControl?.({
                    supersededControl: supersededControl.control,
                    supersedingControl: firstControl.control,
                });
            }
        }

        // add to schedule until the next datetime event
        controlsSchedules.push({
            mRID: firstControl.control.mRID,
            replyToHref: firstControl.control.replyToHref,
            responseRequired: firstControl.control.responseRequired,
            derControlBase: firstControl.control.derControlBase,
            startInclusive: datetimeEvent,
            endExclusive:
                nextdateTimeEvent ?? getDerControlEndDate(firstControl.control),
            randomizeStart: firstControl.control.randomizeStart,
            randomizeDuration: firstControl.control.randomizeDuration,
        });
    }

    return controlsSchedules;
}

function isControlSuperseded({
    control,
    supersededControlMRIDs,
}: {
    control: Pick<MergedControlsData, 'control'>;
    supersededControlMRIDs: CappedArrayStack<string>;
}) {
    return supersededControlMRIDs.get().includes(control.control.mRID);
}

// optimize chunked control schedules by joining consecutive schedules that have the same MRID
// this is useful for the control scheduler to know when to send the event completed response
function joinChunkedControlSchedules({
    chunkedSchedules,
}: {
    chunkedSchedules: ControlSchedule[];
}) {
    const joinedControlsSchedules: ControlSchedule[] = [];

    for (const schedule of chunkedSchedules) {
        const lastSchedule = joinedControlsSchedules.at(-1);

        if (!lastSchedule) {
            joinedControlsSchedules.push(schedule);
            continue;
        }

        if (lastSchedule.mRID === schedule.mRID) {
            // same control
            // update the end date with the current end date
            lastSchedule.endExclusive = schedule.endExclusive;
            continue;
        }

        // different control, start a new control
        joinedControlsSchedules.push(schedule);
    }

    return joinedControlsSchedules;
}

// apply the randomization factor to control schedules
// this will generate a new randomization every time we update the control schedule
// assume this is fine because we're not changing the currently active control schedule
export function applyRandomizationToControlSchedule({
    controlSchedules,
    activeControlSchedule,
}: {
    controlSchedules: ControlSchedule[];
    activeControlSchedule: RandomizedControlSchedule | null;
}) {
    const randomizedControlSchedules: RandomizedControlSchedule[] = [];
    let activeControlSchedulePreserved = false;

    for (const schedule of controlSchedules) {
        // do not change the currently active control schedule
        // because we don't want to change the start date to the future, it's already started
        // assume it already has randomization applied so we'll keep both the start/duration randomization
        if (
            activeControlSchedule &&
            !activeControlSchedulePreserved &&
            schedule.mRID === activeControlSchedule.mRID
        ) {
            activeControlSchedulePreserved = true;

            const endWasShortened = !isEqual(
                schedule.endExclusive,
                activeControlSchedule.endExclusive,
            );

            randomizedControlSchedules.push({
                ...schedule,
                effectiveStartInclusive:
                    activeControlSchedule.effectiveStartInclusive,
                effectiveEndExclusive: endWasShortened
                    ? min([
                          activeControlSchedule.effectiveEndExclusive,
                          schedule.endExclusive,
                      ])
                    : activeControlSchedule.effectiveEndExclusive,
            });
            continue;
        }

        const lastSchedule = randomizedControlSchedules.at(-1);

        const effectiveStartInclusive = (() => {
            const newStartTime = applyRandomizationToDatetime({
                randomizationSeconds: schedule.randomizeStart,
                date: schedule.startInclusive,
            });

            if (lastSchedule) {
                // Successive Events: When the Start Time plus Duration of the first event is the same as the Start Time of the
                // second event without randomization
                const isSuccessiveEvents = isEqual(
                    lastSchedule.endExclusive,
                    schedule.startInclusive,
                );

                const lastScheduleEndRandomized = !isEqual(
                    lastSchedule.endExclusive,
                    lastSchedule.effectiveEndExclusive,
                );

                // o) Randomization SHALL NOT cause Event conflicts or unmanaged gaps. To clarify:
                // 1) For Successive Events clients SHALL use the earlier Event’s Effective End Time as the
                // Effective Start Time of the later Event. Events are not reported as superseded and Clients
                // should report Event statuses as they normally would for a set of Successive Events. Note: This
                // means that a group of Successive Events without Duration Randomization will run
                // successively using the initial Start Randomization for each of the Events in the group.
                // 2) Randomization SHALL NOT artificially create a gap between Successive Events.

                if (isSuccessiveEvents) {
                    // if we have successive events and if the last schedule has a random duration, use it as the start time
                    if (lastScheduleEndRandomized) {
                        return lastSchedule.effectiveEndExclusive;
                    }

                    // if the last successive event did not have a random duration
                    // but the new event has a randomised start
                    // change the end time to the new randomised start time
                    lastSchedule.effectiveEndExclusive = newStartTime;
                }

                // if the events are not successive, ensure the new start time is after the last end time
                // otherwise randomization on either (positive) end time of the previous event or (negative) start time of the current event may cause conflicts
                return max([lastSchedule.effectiveEndExclusive, newStartTime]);
            }

            return newStartTime;
        })();

        const effectiveEndExclusive = applyRandomizationToDatetime({
            randomizationSeconds: schedule.randomizeDuration,
            date: schedule.endExclusive,
        });

        randomizedControlSchedules.push({
            ...schedule,
            effectiveStartInclusive,
            effectiveEndExclusive,
        });
    }

    return randomizedControlSchedules;
}

export function applyRandomizationToDatetime({
    randomizationSeconds,
    date,
}: {
    randomizationSeconds: number | undefined;
    date: Date;
}) {
    if (!randomizationSeconds || randomizationSeconds === 0) {
        return date;
    }

    const randomValue = randomInt(
        Math.min(randomizationSeconds, 0),
        Math.max(
            // random value is exclusive, we want it to be inclusive
            randomizationSeconds + 1,
            0,
        ),
    );

    return addSeconds(date, randomValue);
}
