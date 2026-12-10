import mqtt from 'mqtt';
import * as v from 'valibot';
import type { Config } from '../../helpers/configSchema.js';
import { SiteSamplePollerBase } from '../siteSamplePollerBase.js';
import type { SiteSample } from '../siteSample.js';
import { siteSampleDataSchema } from '../siteSample.js';

const mqttSiteSampleSchema = v.object({
    ...siteSampleDataSchema.entries,
    date: v.optional(v.unknown()),
});

export class MqttSiteSamplePoller extends SiteSamplePollerBase {
    private client: mqtt.MqttClient;
    private cachedMessage: SiteSample | null = null;

    constructor({
        mqttConfig,
    }: {
        mqttConfig: Extract<Config['meter'], { type: 'mqtt' }>;
    }) {
        super({
            name: 'mqtt',
            pollingIntervalMs: mqttConfig.pollingIntervalMs,
        });

        this.client = mqtt.connect(mqttConfig.host, {
            username: mqttConfig.username,
            password: mqttConfig.password,
        });

        this.client.on('connect', () => {
            this.client.subscribe(mqttConfig.topic);
        });

        this.client.on('message', (_topic, message) => {
            const data = message.toString();

            const result = v.safeParse(mqttSiteSampleSchema, JSON.parse(data));

            if (!result.success) {
                this.logger.error(
                    { error: result.issues, data },
                    'Invalid MQTT message',
                );
                return;
            }

            const { date, ...sample } = result.output;
            const sampleTime =
                typeof date === 'string' ? Date.parse(date) : NaN;
            this.cachedMessage = {
                ...sample,
                date: Number.isFinite(sampleTime)
                    ? new Date(sampleTime)
                    : new Date(),
            };
        });

        void this.startPolling();
    }

    // oxlint-disable-next-line @typescript-eslint/require-await
    override async getSiteSample(): Promise<SiteSample & { observedAt: Date }> {
        if (!this.cachedMessage) {
            throw new Error('No site sample data on MQTT');
        }

        return {
            ...this.cachedMessage,
            // Keep periodic control samples and expose the underlying reading time.
            date: new Date(),
            observedAt: this.cachedMessage.date,
        };
    }

    override onDestroy() {
        this.client.end();
    }
}
