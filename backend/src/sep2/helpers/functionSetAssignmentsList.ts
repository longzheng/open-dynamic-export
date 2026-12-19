import { createHash } from 'node:crypto';
import deepEqual from 'fast-deep-equal';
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
import { derProgramSchema } from '../models/derProgram.js';
import { defaultDERControlSchema } from '../models/defaultDerControl.js';
import type { DerProgramListData } from './derProgramList.js';
import { DerProgramListHelper } from './derProgramList.js';

export type FunctionSetAssignmentsListData = {
    functionSetAssignments: FunctionSetAssignments;
    derProgramList: DerProgramListData | null;
}[];

// Retain the old filename and shape for upgrades. Valibot drops derControls
// from legacy files, even if the old events can no longer be parsed.
const defaultSnapshotSchema = v.array(
    v.object({
        functionSetAssignments: functionSetAssignmentsSchema,
        derProgramList: v.nullable(
            v.array(
                v.object({
                    program: derProgramSchema,
                    defaultDerControl: v.optional(defaultDERControlSchema),
                }),
            ),
        ),
    }),
);

const defaultCache = createFileCache({
    filename: 'functionSetAssignmentsList',
    schema: v.object({
        lfdi: v.string(),
        scope: v.optional(v.string()),
        data: defaultSnapshotSchema,
    }),
});

type Assignment = {
    functionSetAssignments: FunctionSetAssignments;
    helper: DerProgramListHelper;
    derProgramList: DerProgramListData | null;
};

export class FunctionSetAssignmentsListHelper extends EventEmitter<{
    data: [FunctionSetAssignmentsListData];
    derProgramPoll: [result: 'success' | 'error'];
    // Fresh events may arrive while another program's default is unresolved.
    events: [FunctionSetAssignmentsListData];
}> {
    private readonly client: SEP2Client;
    private readonly link =
        new ResourceLink<FunctionSetAssignmentsListPollableResource>();
    private readonly assignments = new Map<string, Assignment>();
    private readonly scope: string;
    private lastSnapshot?: v.InferOutput<typeof defaultSnapshotSchema>;
    private source: 'restoring' | 'unavailable' | 'cached' | 'live' | 'stopped';
    private readonly logger: Logger = pinoLogger.child({
        module: 'FunctionSetAssignmentsListHelper',
    });

    constructor({
        client,
        nmi,
        loadCache = true,
    }: {
        client: SEP2Client;
        nmi?: string;
        loadCache?: boolean;
    }) {
        super();
        this.client = client;
        this.scope = createHash('sha256')
            .update(JSON.stringify([client.host, nmi]))
            .digest('hex');
        this.source = loadCache ? 'restoring' : 'unavailable';
        if (loadCache) void this.restore();
    }

    get restoringDefault() {
        return this.source === 'restoring';
    }

    get defaultDataSource() {
        if (this.source === 'cached') return 'cache';
        if (this.source === 'live') return 'server';
        return null;
    }

    private async restore() {
        const saved = await defaultCache.get().catch((error: unknown) => {
            this.logger.warn(
                { error },
                'Failed to read cached default controls',
            );
            return null;
        });

        if (this.source !== 'restoring') return;
        if (
            !saved ||
            saved.lfdi !== this.client.lfdi ||
            (saved.scope !== undefined && saved.scope !== this.scope)
        ) {
            this.source = 'unavailable';
            return;
        }

        this.source = 'cached';
        this.emit('data', saved.data);
    }

    updateHref({ href }: { href: string }) {
        this.link.update(href, () =>
            new FunctionSetAssignmentsListPollableResource({
                client: this.client,
                url: href,
                defaultPollRateSeconds:
                    defaultPollPushRates.functionSetAssignmentsListPoll,
            }).on('data', ({ functionSetAssignments }) => {
                this.reconcile(functionSetAssignments);
            }),
        );
        return this;
    }

    private reconcile(list: FunctionSetAssignments[]) {
        const removed = new Set(this.assignments.keys());
        for (const fsa of list) {
            const link = fsa.derProgramListLink;
            if (!link) continue;
            removed.delete(fsa.mRID);

            const existing = this.assignments.get(fsa.mRID);
            if (existing) {
                if (
                    existing.functionSetAssignments.derProgramListLink?.href !==
                    link.href
                ) {
                    existing.derProgramList = null;
                }
                existing.functionSetAssignments = fsa;
                existing.helper.updateHref(link);
                continue;
            }

            const assignment: Assignment = {
                functionSetAssignments: fsa,
                helper: new DerProgramListHelper({ client: this.client }),
                derProgramList: null,
            };
            this.assignments.set(fsa.mRID, assignment);
            assignment.helper
                .on('data', (programs) => {
                    assignment.derProgramList = programs;
                    this.emit('derProgramPoll', 'success');
                    this.publish(assignment);
                })
                .on('pollError', () => this.emit('derProgramPoll', 'error'))
                .updateHref(link);
        }

        for (const mrid of removed) {
            this.assignments.get(mrid)?.helper.destroy();
            this.assignments.delete(mrid);
        }
        // An empty list or explicit removal is authoritative. New links
        // with requests outstanding are not.
        this.publish();
    }

    private publish(changed?: Assignment) {
        if (this.source === 'stopped') return;
        const data = Array.from(
            this.assignments.values(),
            ({ functionSetAssignments, derProgramList }) => ({
                functionSetAssignments,
                derProgramList,
            }),
        );
        // A linked default returning 204 is indeterminate. Removing its
        // link in a successful program list is an explicit withdrawal.
        const incomplete = data.some(
            ({ derProgramList }) =>
                derProgramList === null ||
                derProgramList.some(
                    ({ program, defaultDerControl }) =>
                        program.defaultDerControlLink && !defaultDerControl,
                ),
        );
        if (incomplete) {
            if (changed) {
                const { functionSetAssignments, derProgramList } = changed;
                this.emit('events', [
                    { functionSetAssignments, derProgramList },
                ]);
            }
            return;
        }

        const snapshot = v.safeParse(defaultSnapshotSchema, data);
        if (!snapshot.success) {
            this.logger.warn(
                { issues: snapshot.issues },
                'Invalid default control snapshot',
            );
            return;
        }
        this.source = 'live';
        if (!deepEqual(this.lastSnapshot, snapshot.output)) {
            this.lastSnapshot = snapshot.output;
            void defaultCache
                .set({
                    lfdi: this.client.lfdi,
                    scope: this.scope,
                    data: snapshot.output,
                })
                .catch((error: unknown) => {
                    // Retry on the next poll unless a newer snapshot is queued.
                    if (this.lastSnapshot === snapshot.output)
                        this.lastSnapshot = undefined;
                    this.logger.warn(
                        { error },
                        'Failed to cache default controls',
                    );
                });
        }
        this.emit('data', data);
    }

    public destroy() {
        this.source = 'stopped';
        this.link.destroy();
        for (const assignment of this.assignments.values()) {
            assignment.helper.destroy();
        }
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
