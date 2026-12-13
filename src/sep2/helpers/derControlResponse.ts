import { createHash } from 'node:crypto';
import { HTTPError } from 'got';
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

const replyToSchema = v.pipe(v.string(), v.startsWith('/'));
const pendingSchema = v.object({
    response: derControlResponseSchema,
    replyToHref: replyToSchema,
    awaitingReplyTo: v.optional(v.boolean()),
    until: coerceDateSchema,
    nextAttempt: v.optional(coerceDateSchema),
});
type Pending = v.InferOutput<typeof pendingSchema>;

const historyLimit = 1000;
const snapshotSchema = v.object({
    scope: v.string(),
    pending: v.array(v.unknown()),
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
    // Read the snapshot immediately for deduplication, but hold replay until
    // registration succeeds. Fresh responses keep their normal delivery path.
    private readonly replay = new Set<string>();
    private registered = false;
    private readonly timers = new Map<string, NodeJS.Timeout>();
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

    setRegistered(registered: boolean) {
        if (this.stopped() || this.registered === registered) return;
        this.registered = registered;
        if (!registered) return;
        for (const key of this.replay) {
            const item = this.pending.get(key);
            if (item && !this.timers.has(key)) void this.send(key, item);
        }
    }

    destroy() {
        this.controller.abort();
        for (const timer of this.timers.values()) clearTimeout(timer);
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

        for (const entry of saved.pending) {
            const parsed = v.safeParse(pendingSchema, entry);
            if (!parsed.success) {
                logger.warn('Discarding invalid cached DERControl response');
                continue;
            }
            const item = parsed.output;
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
        for (const [key, item] of this.pending) {
            this.replay.add(key);
            void this.send(key, item);
        }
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
        if (!v.is(replyToSchema, replyToHref)) {
            logger.warn(
                { mRID, status },
                'Ignoring invalid DERControl reply address',
            );
            return;
        }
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
        const deliveries = await serialize(this.scope, async () => {
            const ready = new Map<string, Pending>();
            // Each live poll reports EventReceived, even when a scheduler
            // will never repeat the transition that got a 403.
            let changed = false;
            for (const [id, pending] of this.pending) {
                if (
                    pending.response.subject !== mRID ||
                    (status !== ResponseStatus.EventReceived && id !== key) ||
                    pending.replyToHref === replyToHref
                ) {
                    continue;
                }

                // Keep the latest address even if the previous POST is in flight.
                pending.replyToHref = replyToHref;
                changed = true;
                if (pending.awaitingReplyTo) {
                    pending.awaitingReplyTo = false;
                    clearTimeout(this.timers.get(id));
                    this.timers.delete(id);
                    ready.set(id, pending);
                }
            }
            if (!this.pending.has(key) && !this.finished.get().includes(key)) {
                this.pending.set(key, item);
                ready.set(key, item);
                changed = true;
            }
            if (changed) await this.save();
            return ready;
        });
        await Promise.all(
            Array.from(deliveries, ([id, pending]) => this.send(id, pending)),
        );
    }

    private async send(key: string, item: Pending): Promise<void> {
        const { signal } = this.controller;
        if (this.stopped()) return;
        if (this.replay.has(key) && !this.registered) return;
        const { response, replyToHref, until } = item;
        // After a 403, wait for a new reply address or the original deadline.
        const wakeAt = item.awaitingReplyTo ? until : item.nextAttempt;
        const remaining = (wakeAt?.getTime() ?? 0) - Date.now();
        if (remaining > 0) {
            const timer = setTimeout(
                () => {
                    this.timers.delete(key);
                    void this.send(key, item);
                },
                Math.min(remaining, 2_147_483_647),
            );
            this.timers.set(key, timer);
            return;
        }
        const replaying = this.replay.delete(key);
        try {
            if (!item.awaitingReplyTo && Date.now() < until.getTime()) {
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
            if (
                error instanceof HTTPError &&
                error.response.statusCode === 403
            ) {
                await serialize(this.scope, async () => {
                    item.awaitingReplyTo = item.replyToHref === replyToHref;
                    await this.save();
                });
                if (replaying) this.replay.add(key);
                return this.send(key, item);
            }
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
