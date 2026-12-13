import { createHash } from 'node:crypto';
import * as v from 'valibot';
import type { SEP2Client } from '../client.js';
import { pinoLogger } from '../../helpers/logger.js';
import { createFileCache } from '../../helpers/fileCache.js';
import { coerceDateSchema } from '../../helpers/valibot.js';
import {
    derControlResponseSchema,
    generateDerControlResponse,
} from '../models/derControlResponse.js';
import { ResponseRequiredType } from '../models/responseRequired.js';
import { CappedArrayStack } from '../../helpers/cappedArrayStack.js';
import { ResponseStatus } from '../models/responseStatus.js';
import { sanitizeRequestError } from '../../helpers/sanitizeRequestError.js';
import { objectToXml } from './xml.js';

const pendingSchema = v.object({
    response: derControlResponseSchema,
    replyToHref: v.pipe(v.string(), v.startsWith('/')),
    until: coerceDateSchema,
    nextAttempt: v.optional(coerceDateSchema),
});
type Pending = v.InferOutput<typeof pendingSchema>;

const historyLimit = 1000;
const snapshotSchema = v.object({
    scope: v.string(),
    pending: v.array(pendingSchema),
    finished: v.pipe(v.array(v.string()), v.maxLength(historyLimit)),
});

// Register disk work synchronously, including during startup. A replacement
// coordinator must read after all accepted writes from the previous one.
const diskWork = new Map<string, Promise<void>>();
function serialize<T>(scope: string, operation: () => Promise<T>): Promise<T> {
    const result = (diskWork.get(scope) ?? Promise.resolve()).then(operation);
    const tail = result.then(
        () => undefined,
        () => undefined,
    );
    diskWork.set(scope, tail);
    void tail.then(() => {
        if (diskWork.get(scope) === tail) diskWork.delete(scope);
    });
    return result;
}

const logger = pinoLogger.child({ module: 'DerControlResponseHelper' });
const submissionWindowMs = 5 * 60_000;

// One outbox for all control types and discovery runs of this setpoint.
export class DerControlResponseHelper {
    private readonly pending = new Map<string, Pending>();
    private readonly finished = new CappedArrayStack<string>({
        limit: historyLimit,
    });
    private readonly timers = new Set<NodeJS.Timeout>();
    private readonly controller = new AbortController();
    private readonly scope: string;
    private readonly cache;
    private readonly client: SEP2Client;
    readonly ready: Promise<void>;

    constructor(client: SEP2Client, nmi?: string) {
        this.client = client;
        this.scope = createHash('sha256')
            .update(JSON.stringify([client.host, client.lfdi, nmi]))
            .digest('hex');
        this.cache = createFileCache({
            filename: `derControlResponses_${this.scope}`,
            schema: snapshotSchema,
        });
        this.ready = serialize(this.scope, () => this.restore());
    }

    private stopped() {
        return this.controller.signal.aborted;
    }

    destroy() {
        this.controller.abort();
        for (const timer of this.timers) clearTimeout(timer);
        this.timers.clear();
    }

    private async restore() {
        const saved = await this.cache.get().catch((error: unknown) => {
            logger.warn(
                { error },
                'Failed to read pending DERControl responses',
            );
            return null;
        });
        if (saved?.scope !== this.scope) return;
        this.finished.push(...saved.finished);

        for (const item of saved.pending) {
            const { subject, status, endDeviceLFDI } = item.response;
            const key = `${subject}:${status}`;
            if (endDeviceLFDI !== this.client.lfdi) continue;
            if (
                item.until.getTime() <= Date.now() ||
                (item.nextAttempt && item.nextAttempt >= item.until)
            ) {
                this.finished.push(key);
                continue;
            }
            this.pending.set(key, item);
        }
        if (saved.pending.length !== this.pending.size) await this.save();
        for (const [key, item] of this.pending) void this.send(key, item);
    }

    private async save() {
        await this.cache
            .set({
                scope: this.scope,
                finished: this.finished.get(),
                pending: [...this.pending.values()],
            })
            .catch((error: unknown) => {
                logger.warn(
                    { error },
                    'Failed to save pending DERControl responses',
                );
            });
    }

    public async respondDerControl({
        responseRequired,
        replyToHref,
        mRID,
        status,
        eventEnd,
    }: {
        responseRequired: ResponseRequiredType;
        replyToHref: string | undefined;
        mRID: string;
        status: ResponseStatus;
        eventEnd?: Date;
    }) {
        if (
            responseRequired === (0 as ResponseRequiredType) ||
            !replyToHref ||
            (responseRequired === ResponseRequiredType.MessageReceived &&
                status !== ResponseStatus.EventReceived)
        ) {
            return;
        }

        if (this.stopped()) return;
        const createdDateTime = new Date();
        const key = `${mRID}:${status}`;
        const item = {
            replyToHref,
            response: {
                createdDateTime,
                endDeviceLFDI: this.client.lfdi,
                status,
                subject: mRID,
            },
            // Keep Energex's event-end retry window for EventStarted.
            until:
                eventEnd ??
                new Date(createdDateTime.getTime() + submissionWindowMs),
        };
        const accepted = await serialize(this.scope, async () => {
            if (this.pending.has(key) || this.finished.get().includes(key)) {
                return false;
            }
            this.pending.set(key, item);
            await this.save();
            return true;
        });
        if (accepted) await this.send(key, item);
    }

    private async send(key: string, item: Pending) {
        const { signal } = this.controller;
        if (this.stopped()) return;
        const { response, replyToHref, until } = item;
        const remaining = (item.nextAttempt?.getTime() ?? 0) - Date.now();
        if (remaining > 0) {
            const timer = setTimeout(
                () => {
                    this.timers.delete(timer);
                    void this.send(key, item);
                },
                Math.min(remaining, 2_147_483_647),
            );
            this.timers.add(timer);
            return;
        }
        try {
            if (Date.now() < until.getTime()) {
                const xml = objectToXml(generateDerControlResponse(response));
                await this.client.post(replyToHref, xml, {
                    signal,
                    retry: {
                        until,
                        onRetry: async (nextAttempt) => {
                            if (this.stopped()) return;
                            await serialize(this.scope, async () => {
                                item.nextAttempt = nextAttempt;
                                await this.save();
                            });
                        },
                        eventStarted:
                            response.status === ResponseStatus.EventStarted,
                    },
                });
            }
        } catch (error) {
            if (this.stopped()) return;
            logger.error(
                { error: sanitizeRequestError(error), response },
                'Failed to send DERControl response',
            );
        }
        // Got owns transient retries through the deadline. A stopped setpoint
        // leaves the pending snapshot for the next coordinator.
        if (this.stopped()) return;
        await serialize(this.scope, async () => {
            this.pending.delete(key);
            this.finished.push(key);
            await this.save();
        });
    }
}
