import { MqttSubscription } from '../../connections/mqttSubscription.js';
import * as v from 'valibot';
import type { Config } from '../../helpers/configSchema.js';
import { SiteSamplePollerBase } from '../siteSamplePollerBase.js';
import type { SiteSample } from '../siteSample.js';
import { siteSampleDataSchema } from '../siteSample.js';

const mqttSiteSampleSchema = v.pipe(
    v.object({
        ...siteSampleDataSchema.entries,
        date: v.optional(v.unknown()),
    }),
    v.transform(({ date, ...sample }) => {
        const sampleTime = typeof date === 'string' ? Date.parse(date) : NaN;
        return {
            ...sample,
            date: Number.isFinite(sampleTime)
                ? new Date(sampleTime)
                : new Date(),
        };
    }),
);

export class MqttSiteSamplePoller extends SiteSamplePollerBase {
    private readonly subscription: MqttSubscription<SiteSample>;

    constructor({
        mqttConfig,
    }: {
        mqttConfig: Extract<Config['meter'], { type: 'mqtt' }>;
    }) {
        super({
            name: 'mqtt',
            pollingIntervalMs: mqttConfig.pollingIntervalMs,
        });

        this.subscription = new MqttSubscription(
            mqttConfig,
            mqttSiteSampleSchema,
            this.logger,
        );

        void this.startPolling();
    }

    // oxlint-disable-next-line @typescript-eslint/require-await
    override async getSiteSample(): Promise<SiteSample & { observedAt: Date }> {
        if (!this.subscription.latest) {
            throw new Error('No site sample data on MQTT');
        }

        return {
            ...this.subscription.latest,
            // Keep periodic control samples and expose the underlying reading time.
            date: new Date(),
            observedAt: this.subscription.latest.date,
        };
    }

    override onDestroy() {
        this.subscription.destroy();
    }
}
