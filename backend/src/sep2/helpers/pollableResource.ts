import { ScheduledTask } from '../../helpers/scheduledTask.js';
import EventEmitter from 'events';
import type { PollRate } from '../models/pollRate.js';
import type { SEP2Client } from '../client.js';
import { pinoLogger } from '../../helpers/logger.js';
import { sanitizeRequestError } from '../../helpers/sanitizeRequestError.js';

export abstract class PollableResource<
    ResponseType extends { pollRate: PollRate },
> extends EventEmitter<{
    data: [ResponseType];
    pollError: [unknown];
}> {
    private client: SEP2Client;
    private url: string;
    private defaultPollRateSeconds: number;
    private lastResponsePollRate: PollRate = null;
    private readonly polling = new ScheduledTask();

    constructor({
        client,
        url,
        defaultPollRateSeconds,
    }: {
        client: SEP2Client;
        url: string;
        defaultPollRateSeconds: number;
    }) {
        super();

        this.client = client;
        this.url = url;
        this.defaultPollRateSeconds = defaultPollRateSeconds;

        void this.poll();
    }

    abstract get(params: {
        client: SEP2Client;
        url: string;
        signal: AbortSignal;
    }): Promise<ResponseType>;

    public async poll() {
        const current = this.polling.begin();
        if (!current) return;

        const response = await (async () => {
            try {
                return await this.get({
                    client: this.client,
                    url: this.url,
                    signal: this.polling.controller.signal,
                });
            } catch (error) {
                if (!current()) {
                    return null;
                }

                pinoLogger.error(
                    sanitizeRequestError(error),
                    'Failed to poll resource',
                );
                this.emit('pollError', error);

                return null;
            }
        })();

        if (!current()) {
            return;
        }

        if (response) {
            this.lastResponsePollRate = response.pollRate;
            this.emit('data', response);
            if (!current()) return;
        }

        const pollRate =
            this.lastResponsePollRate || this.defaultPollRateSeconds;

        // schedule next poll
        this.polling.schedule(() => {
            void this.poll();
        }, pollRate * 1000);
    }

    public destroy() {
        this.polling.stop();
    }
}
