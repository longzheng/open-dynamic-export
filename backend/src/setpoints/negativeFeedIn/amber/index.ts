import { ScheduledTask } from '../../../helpers/scheduledTask.js';
import type { Client } from 'openapi-fetch';
import createClient from 'openapi-fetch';
import type { Logger } from 'pino';
import type { SetpointType } from '../../setpoint.js';
import type { InverterControlLimit } from '../../../coordinator/helpers/inverterController.js';
import { pinoLogger } from '../../../helpers/logger.js';
import {
    writeAmberPrice,
    writeControlLimit,
} from '../../../helpers/influxdb.js';
import type { paths } from './api.js';

type Interval = {
    start: Date;
    end: Date;
    price: number;
};

export class AmberSetpoint implements SetpointType {
    private client: Client<paths>;
    private site: { type: 'discovering' } | { type: 'selected'; id: string };
    private feedInIntervals: Interval[] = [];
    private logger: Logger;
    private readonly polling = new ScheduledTask();

    constructor({
        apiKey,
        siteId,
    }: {
        apiKey: string;
        siteId: string | undefined;
    }) {
        this.client = createClient<paths>({
            baseUrl: 'https://api.amber.com.au/v1',
            headers: {
                Authorization: `Bearer ${apiKey}`,
            },
        });
        this.logger = pinoLogger.child({ inverter: 'AmberControlLimit' });
        this.site =
            siteId === undefined
                ? { type: 'discovering' }
                : { type: 'selected', id: siteId };
        void this.poll();
    }

    getInverterControlLimit(): InverterControlLimit {
        const price = this.getCurrentPrice();

        // negative price means feed-in earns money
        // positive price means feed-in costs money
        const feedInCostsMoney = price !== undefined && price > 0;

        const limit: InverterControlLimit = feedInCostsMoney
            ? {
                  source: 'negativeFeedIn',
                  opModConnect: undefined,
                  opModEnergize: undefined,
                  opModExpLimW: 0,
                  opModGenLimW: undefined,
                  opModImpLimW: undefined,
                  opModLoadLimW: undefined,
              }
            : {
                  source: 'negativeFeedIn',
                  // can't find current interval, assume export is fine
                  opModConnect: undefined,
                  opModEnergize: undefined,
                  opModExpLimW: undefined,
                  opModGenLimW: undefined,
                  opModImpLimW: undefined,
                  opModLoadLimW: undefined,
              };

        writeControlLimit({ limit });

        return limit;
    }

    private async getSiteFeedInPrices(siteId: string) {
        if (!siteId) {
            throw new Error('Site ID not set');
        }

        this.logger.debug('Fetching Amber feed-in prices');

        const { data, error } = await this.client.GET(
            '/sites/{siteId}/prices/current',
            {
                params: {
                    path: {
                        siteId,
                    },
                    query: {
                        // 12 forecast 5-minute intervals = 1 h of headroom
                        // past the current interval, so a transient Amber
                        // API outage doesn't drop us back to "no limit".
                        // Amber's API now returns 5-min intervals to match
                        // NEM dispatch — the `resolution` query param is
                        // ignored regardless of value. Forecast accuracy
                        // degrades further out (see `advancedPrice` spread),
                        // so 1 h is a deliberate ceiling.
                        next: 12,
                    },
                },
                signal: AbortSignal.any([
                    AbortSignal.timeout(10_000),
                    this.polling.controller.signal,
                ]),
            },
        );

        // Amber API docs don't have error types defined
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (error || !data) {
            throw new Error(JSON.stringify(error));
        }

        const feedInIntervals = data
            .filter((interval) => interval.channelType === 'feedIn')
            .map(
                (interval) =>
                    ({
                        start: new Date(interval.startTime),
                        // Amber returns adjacent intervals as e.g.
                        // start=HH:MM:01 → end=HH:MM:00, leaving a 1-second
                        // gap at every boundary where neither interval matches
                        // `now`. Extend the end by 1s so the previous interval
                        // covers that boundary second; the next interval still
                        // matches at exactly its start (find() short-circuits
                        // on the first hit, so no duplicate match).
                        end: new Date(
                            new Date(interval.endTime).getTime() + 1000,
                        ),
                        price: interval.perKwh,
                    }) satisfies Interval,
            );

        this.logger.debug({ feedInIntervals }, 'Fetched Amber feed-in prices');

        return feedInIntervals;
    }

    private async getSiteId(): Promise<string> {
        const { data, error } = await this.client.GET('/sites', {
            signal: AbortSignal.any([
                AbortSignal.timeout(10_000),
                this.polling.controller.signal,
            ]),
        });

        // Amber API docs don't have error types defined
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (error || !data) {
            throw new Error(JSON.stringify(error));
        }

        const siteIds = data
            .filter((site) => site.status === 'active')
            .map((site) => site.id);

        if (siteIds.length === 1) {
            this.logger.info(
                { siteId: siteIds[0] },
                'Amber site ID automatically selected',
            );

            return siteIds[0]!;
        }

        throw new Error(
            `Multiple active sites found, please specify site ID in config: ${siteIds.join(
                ', ',
            )}`,
        );
    }

    private async poll() {
        const current = this.polling.begin();
        if (!current) return;
        try {
            if (this.site.type === 'discovering') {
                const id = await this.getSiteId();
                if (!current()) return;
                this.site = { type: 'selected', id };
            }
            const intervals = await this.getSiteFeedInPrices(this.site.id);
            if (current()) this.feedInIntervals = intervals;
        } catch (error) {
            if (current()) this.logger.error(error, 'Failed to poll Amber API');
        } finally {
            // Keep the last forecast on failure. Retry discovery or refresh
            // on the same five-minute NEM dispatch cadence.
            if (current())
                this.polling.schedule(
                    () => {
                        void this.poll();
                    },
                    5 * 60 * 1000,
                );
        }
    }

    private getCurrentPrice() {
        // find current feed in price
        const now = new Date();
        const currentInterval = this.feedInIntervals.find(
            (interval) => interval.start <= now && now < interval.end,
        );

        this.logger.trace({ currentInterval }, 'Current interval');

        const currentPrice = currentInterval?.price;

        writeAmberPrice(currentPrice);

        return currentPrice;
    }

    public destroy() {
        this.polling.stop();
    }
}
