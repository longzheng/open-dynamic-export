import mqtt from 'mqtt';
import type { Config } from '../../helpers/configSchema.js';
import type { SiteSample } from '../../meters/siteSample.js';
import type {
    CsipAusControlSchedules,
    CsipAusDefaultLimits,
} from '../../setpoints/csipAus/index.js';
import type {
    ActiveInverterControlLimit,
    InverterControlLimit,
} from './inverterController.js';

export class Publish {
    private mqtt:
        | {
              client: mqtt.MqttClient;
              activeInverterControlLimitTopic: string;
              csipAusTopic: string;
              siteSampleTopic: string;
          }
        | undefined;
    private lastPublishedSiteSampleTime: number | undefined;

    constructor({ config }: { config: Pick<Config, 'publish'> }) {
        if (config.publish?.mqtt) {
            this.mqtt = {
                client: mqtt.connect(config.publish.mqtt.host, {
                    username: config.publish.mqtt.username,
                    password: config.publish.mqtt.password,
                }),
                activeInverterControlLimitTopic: config.publish.mqtt.topic,
                csipAusTopic:
                    config.publish.mqtt.csipAus ??
                    `${config.publish.mqtt.topic}/csipAus`,
                siteSampleTopic:
                    config.publish.mqtt.siteSample ??
                    `${config.publish.mqtt.topic}/siteSample`,
            };
        }
    }

    onActiveInverterControlLimit({
        limit,
    }: {
        limit: ActiveInverterControlLimit;
    }) {
        if (this.mqtt) {
            const payload = JSON.stringify(limit);

            this.mqtt.client.publish(
                this.mqtt.activeInverterControlLimitTopic,
                payload,
            );
        }
    }

    onCsipAus({
        connected,
        limit,
        defaultLimits,
        setGradW,
        schedules,
    }: {
        connected: boolean;
        limit: InverterControlLimit;
        defaultLimits: CsipAusDefaultLimits | null;
        setGradW: number;
        schedules: CsipAusControlSchedules;
    }) {
        if (this.mqtt) {
            const payload = JSON.stringify({
                connected,
                limit,
                defaultLimits,
                setGradW,
                schedules,
            });

            this.mqtt.client.publish(this.mqtt.csipAusTopic, payload);
        }
    }

    onSiteSample(siteSample: SiteSample) {
        const sampleTime = siteSample.date.getTime();
        if (!this.mqtt || sampleTime === this.lastPublishedSiteSampleTime) {
            return;
        }

        this.lastPublishedSiteSampleTime = sampleTime;
        this.mqtt.client.publish(
            this.mqtt.siteSampleTopic,
            JSON.stringify(siteSample),
        );
    }

    destroy() {
        this.mqtt?.client.end();
    }
}
