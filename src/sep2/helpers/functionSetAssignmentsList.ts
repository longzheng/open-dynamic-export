import EventEmitter from 'node:events';
import * as v from 'valibot';
import type { Logger } from 'pino';
import type { SEP2Client } from '../client.js';
import { defaultPollPushRates } from '../client.js';
import {
    parseFunctionSetAssignmentsListXml,
    type FunctionSetAssignmentsList,
} from '../models/functionSetAssignmentsList.js';
import {
    functionSetAssignmentsSchema,
    type FunctionSetAssignments,
} from '../models/functionSetAssignments.js';
import { createFileCache } from '../../helpers/fileCache.js';
import { pinoLogger } from '../../helpers/logger.js';
import { ResourceLink } from './resourceLink.js';
import { PollableResource } from './pollableResource.js';
import { getListAll } from './pagination.js';
import type { DerProgramListData } from './derProgramList.js';
import {
    derProgramListDataSchema,
    DerProgramListHelper,
} from './derProgramList.js';

const functionSetAssignmentsListDataSchema = v.array(
    v.object({
        functionSetAssignments: functionSetAssignmentsSchema,
        derProgramList: v.nullable(derProgramListDataSchema),
    }),
);

const fsaCacheDataSchema = v.object({
    lfdi: v.string(),
    data: functionSetAssignmentsListDataSchema,
});

export type FunctionSetAssignmentsListData = v.InferOutput<
    typeof functionSetAssignmentsListDataSchema
>;

const functionSetAssignmentsListCache = createFileCache({
    filename: 'functionSetAssignmentsList',
    schema: fsaCacheDataSchema,
});

export class FunctionSetAssignmentsListHelper extends EventEmitter<{
    data: [FunctionSetAssignmentsListData];
}> {
    private client: SEP2Client;
    private readonly link =
        new ResourceLink<FunctionSetAssignmentsListPollableResource>();
    private dataByFunctionSetAssignmentsMrid = new Map<
        string,
        {
            functionSetAssignments: FunctionSetAssignments;
            derProgramListHelper: DerProgramListHelper;
            derProgramList: DerProgramListData | null;
        }
    >();
    private source: 'awaiting' | 'cached' | 'live' | 'stopped' = 'awaiting';
    private logger: Logger;

    constructor({
        client,
        loadCache = true,
    }: {
        client: SEP2Client;
        // false when re-running discovery after the server has forgotten our
        // registration: the cache then holds the previous registration's data
        loadCache?: boolean;
    }) {
        super();

        this.client = client;

        const logger = pinoLogger.child({
            module: 'FunctionSetAssignmentsListHelper',
        });

        this.logger = logger;

        if (!loadCache) {
            return;
        }

        void (async () => {
            // The await gives the owner time to attach its listener. Never let
            // a late disk read supersede a live result or a stopped run.
            const cachedData = await functionSetAssignmentsListCache
                .get()
                .catch((error: unknown) => {
                    logger.warn(
                        { error },
                        'Failed to read cached function set assignments',
                    );
                    return null;
                });

            if (cachedData && this.source === 'awaiting') {
                logger.debug(
                    { cachedData },
                    'Loaded cached function set assignments list data',
                );

                if (cachedData.lfdi !== client.lfdi) {
                    logger.warn(
                        {
                            cachedDataLfdi: cachedData.lfdi,
                            clientLfdi: client.lfdi,
                        },
                        'Cached function set assignments list data LFDI does not match client LFDI',
                    );

                    return;
                }

                this.source = 'cached';
                this.emit('data', cachedData.data);
            }
        })();
    }

    updateHref({ href }: { href: string }) {
        this.link.update(href, () =>
            new FunctionSetAssignmentsListPollableResource({
                client: this.client,
                url: href,
                defaultPollRateSeconds:
                    defaultPollPushRates.functionSetAssignmentsListPoll,
            }).on('data', (data) => {
                // create/update functionSetAssignments from the list
                for (const functionSetAssignments of data.functionSetAssignments) {
                    const existingFunctionSetAssignments =
                        this.dataByFunctionSetAssignmentsMrid.get(
                            functionSetAssignments.mRID,
                        );

                    if (!functionSetAssignments.derProgramListLink) {
                        return;
                    }

                    // update
                    if (existingFunctionSetAssignments) {
                        existingFunctionSetAssignments.functionSetAssignments =
                            functionSetAssignments;

                        existingFunctionSetAssignments.derProgramListHelper.updateHref(
                            {
                                href: functionSetAssignments.derProgramListLink
                                    .href,
                            },
                        );

                        continue;
                    }

                    // create
                    this.dataByFunctionSetAssignmentsMrid.set(
                        functionSetAssignments.mRID,
                        {
                            functionSetAssignments,
                            derProgramListHelper: new DerProgramListHelper({
                                client: this.client,
                            })
                                .updateHref({
                                    href: functionSetAssignments
                                        .derProgramListLink.href,
                                })
                                .on('data', (data) => {
                                    const fsa =
                                        this.dataByFunctionSetAssignmentsMrid.get(
                                            functionSetAssignments.mRID,
                                        );

                                    if (!fsa) {
                                        throw new Error(
                                            'Function set assignments could not be found',
                                        );
                                    }

                                    fsa.derProgramList = data;

                                    // emit data if DerProgramList is polled
                                    this.cacheAndEmitData();
                                }),
                            derProgramList: null,
                        },
                    );
                }

                // remove functionSetAssignments no longer in the list
                const deletedDerProgramListMrids = [
                    ...this.dataByFunctionSetAssignmentsMrid.keys(),
                ].filter(
                    (mrid) =>
                        !data.functionSetAssignments.find(
                            (functionSetAssignment) =>
                                functionSetAssignment.mRID === mrid,
                        ),
                );

                for (const mrid of deletedDerProgramListMrids) {
                    const fsa = this.dataByFunctionSetAssignmentsMrid.get(mrid);

                    if (!fsa) {
                        throw new Error(
                            'Function set assignments could not be found',
                        );
                    }

                    fsa.derProgramListHelper.destroy();

                    this.dataByFunctionSetAssignmentsMrid.delete(mrid);
                }

                // emit data if FunctionSetAssignmentsList is polled
                this.cacheAndEmitData();
            }),
        );

        return this;
    }

    public destroy() {
        this.source = 'stopped';
        this.link.destroy();

        for (const functionSetAssignments of this.dataByFunctionSetAssignmentsMrid.values()) {
            functionSetAssignments.derProgramListHelper.destroy();
        }
    }

    private cacheAndEmitData() {
        if (this.source === 'stopped') return;
        this.source = 'live';
        const data = [...this.dataByFunctionSetAssignmentsMrid.values()].map(
            ({ functionSetAssignments, derProgramList }) => ({
                functionSetAssignments,
                derProgramList,
            }),
        );

        void functionSetAssignmentsListCache
            .set({
                lfdi: this.client.lfdi,
                data,
            })
            .catch((error: unknown) => {
                this.logger.warn(
                    { error },
                    'Failed to cache function set assignments',
                );
            });

        this.emit('data', data);
    }
}

class FunctionSetAssignmentsListPollableResource extends PollableResource<FunctionSetAssignmentsList> {
    async get({
        client,
        url,
        signal,
    }: {
        client: SEP2Client;
        url: string;
        signal: AbortSignal;
    }) {
        return getListAll({
            client,
            url,
            options: { signal },
            parseXml: parseFunctionSetAssignmentsListXml,
            getItems: (result) => result.functionSetAssignments,
        });
    }
}
