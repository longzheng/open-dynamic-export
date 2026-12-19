import mqtt from 'mqtt';
import type { Logger } from 'pino';
import * as v from 'valibot';

type SubscriptionState<T> =
    | { type: 'waiting' }
    | { type: 'received'; value: T }
    | { type: 'stopped' };

type Config = {
    host: string;
    username?: string;
    password?: string;
    topic: string;
};

// The broker handles reconnects. Keep the last valid payload across them,
// including when a later message fails JSON parsing or schema validation.
export class MqttSubscription<T> {
    private readonly client: mqtt.MqttClient;
    private state: SubscriptionState<T> = { type: 'waiting' };

    constructor(
        config: Config,
        schema: v.GenericSchema<unknown, T>,
        logger: Logger,
    ) {
        this.client = mqtt.connect(config.host, {
            username: config.username,
            password: config.password,
        });

        this.client.on('connect', () => {
            if (this.state.type !== 'stopped')
                this.client.subscribe(config.topic);
        });

        const payload = v.pipe(v.string(), v.parseJson(), schema);
        this.client.on('message', (_topic, message) => {
            if (this.state.type === 'stopped') return;
            const result = v.safeParse(payload, message.toString());
            if (!result.success) {
                logger.error({ error: result.issues }, 'Invalid MQTT message');
                return;
            }
            this.state = { type: 'received', value: result.output };
        });
    }

    get latest() {
        return this.state.type === 'received' ? this.state.value : undefined;
    }

    destroy() {
        if (this.state.type === 'stopped') return;
        this.state = { type: 'stopped' };
        this.client.end();
    }
}
