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
});
type Pending = v.InferOutput<typeof pendingSchema>;

const cache = createFileCache({
    filename: 'derControlResponses',
    schema: v.object({ scope: v.string(), pending: v.array(pendingSchema) }),
});
const logger = pinoLogger.child({ module: 'DerControlResponseHelper' });
const submissionWindowMs = 5 * 60_000;

// One outbox for all control types and discovery runs of this setpoint.
export class DerControlResponseHelper {
    private readonly pending = new Map<string, Pending>();
    private readonly sent = new CappedArrayStack<string>({ limit: 1000 });
    private readonly controller = new AbortController();
    private readonly scope: string;
    private readonly client: SEP2Client;
    readonly ready: Promise<void>;

    constructor(client: SEP2Client, nmi?: string) {
        this.client = client;
        this.scope = createHash('sha256')
            .update(JSON.stringify([client.host, client.lfdi, nmi]))
            .digest('hex');
        this.ready = this.restore();
    }

    private stopped() {
        return this.controller.signal.aborted;
    }

    destroy() {
        this.controller.abort();
    }

    private async restore() {
        const saved = await cache.get().catch((error: unknown) => {
            logger.warn(
                { error },
                'Failed to read pending DERControl responses',
            );
            return null;
        });
        if (this.stopped() || saved?.scope !== this.scope) return;

        for (const item of saved.pending) {
            const { subject, status, endDeviceLFDI } = item.response;
            if (
                endDeviceLFDI !== this.client.lfdi ||
                item.until.getTime() <= Date.now()
            ) {
                continue;
            }
            this.pending.set(`${subject}:${status}`, item);
        }
        if (saved.pending.length !== this.pending.size) await this.save();
        for (const [key, item] of this.pending) void this.send(key, item);
    }

    private async save() {
        await cache
            .set({ scope: this.scope, pending: [...this.pending.values()] })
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

        const createdDateTime = new Date();
        await this.ready;
        const key = `${mRID}:${status}`;
        if (
            this.stopped() ||
            this.pending.has(key) ||
            this.sent.get().includes(key)
        ) {
            return;
        }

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
        this.pending.set(key, item);
        await this.save();
        await this.send(key, item);
    }

    private async send(key: string, item: Pending) {
        const { signal } = this.controller;
        if (this.stopped()) return;
        const { response, replyToHref, until } = item;
        try {
            if (Date.now() < until.getTime()) {
                const xml = objectToXml(generateDerControlResponse(response));
                await this.client.post(replyToHref, xml, {
                    signal,
                    retry: {
                        until,
                        eventStarted:
                            response.status === ResponseStatus.EventStarted,
                    },
                });
                this.sent.push(key);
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
        this.pending.delete(key);
        await this.save();
    }
}
