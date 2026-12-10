import mqtt from 'mqtt';
import type { Config } from '../../helpers/configSchema.js';
import type { SiteSample } from '../../meters/siteSample.js';
import type { DerSample } from './derSample.js';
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
              metersTopic: string;
          }
        | undefined;
    private lastPublishedMeters: string | undefined;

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
                metersTopic:
                    config.publish.mqtt.meters ??
                    `${config.publish.mqtt.topic}/meters`,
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

    onMeters({
        site,
        derSample,
        loadWatts,
    }: {
        site: SiteSample | null;
        derSample: DerSample | null;
        loadWatts: number | null;
    }) {
        if (!this.mqtt) {
            return;
        }

        const solar =
            derSample && derSample.invertersCount > 0
                ? {
                      date: derSample.date,
                      realPower: derSample.realPower,
                      reactivePower: derSample.reactivePower,
                      voltage: derSample.voltage,
                      frequency: derSample.frequency,
                  }
                : null;
        const load =
            site && solar && loadWatts !== null
                ? {
                      date: new Date(
                          Math.min(site.date.getTime(), solar.date.getTime()),
                      ),
                      realPower: { type: 'noPhase', net: loadWatts },
                  }
                : null;

        const payload = JSON.stringify({ site, solar, load });
        if (payload !== this.lastPublishedMeters) {
            this.mqtt.client.publish(this.mqtt.metersTopic, payload);
            this.lastPublishedMeters = payload;
        }
    }

    destroy() {
        this.mqtt?.client.end();
    }
}
