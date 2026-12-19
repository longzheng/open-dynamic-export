import { MqttSubscription } from '../../connections/mqttSubscription.js';
import {
    type InverterDataBase,
    inverterDataSchema,
    type InverterData,
} from '../inverterData.js';
import { InverterDataPollerBase } from '../inverterDataPollerBase.js';
import type { Config } from '../../helpers/configSchema.js';

export class MqttInverterDataPoller extends InverterDataPollerBase {
    private readonly subscription: MqttSubscription<InverterDataBase>;

    constructor({
        mqttConfig,
        inverterIndex,
        applyControl,
    }: {
        mqttConfig: Extract<Config['inverters'][number], { type: 'mqtt' }>;
        inverterIndex: number;
        applyControl: boolean;
    }) {
        super({
            name: 'MqttInverterDataPoller',
            pollingIntervalMs: mqttConfig.pollingIntervalMs,
            applyControl,
            inverterIndex,
        });

        this.subscription = new MqttSubscription(
            mqttConfig,
            inverterDataSchema,
            this.logger,
        );

        void this.startPolling();
    }

    // oxlint-disable-next-line @typescript-eslint/require-await
    override async getInverterData(): Promise<InverterData> {
        if (!this.subscription.latest) {
            throw new Error('No inverter data on MQTT');
        }

        return { date: new Date(), ...this.subscription.latest };
    }

    override onDestroy(): void {
        this.subscription.destroy();
    }

    // oxlint-disable-next-line @typescript-eslint/require-await
    override async onControl(): Promise<void> {
        if (this.applyControl) {
            throw new Error('Unable to control MQTT inverter');
        }
    }
}
