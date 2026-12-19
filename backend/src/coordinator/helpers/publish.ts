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
    private state:
        | { type: 'disabled' | 'stopped' }
        | {
              type: 'publishing';
              lastPublishedMeters?: string;
              client: mqtt.MqttClient;
              activeInverterControlLimitTopic: string;
              csipAusTopic: string;
              metersTopic: string;
          } = { type: 'disabled' };

    constructor({ config }: { config: Pick<Config, 'publish'> }) {
        if (config.publish?.mqtt) {
            this.state = {
                type: 'publishing',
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
        if (this.state.type === 'publishing') {
            const payload = JSON.stringify(limit);

            this.state.client.publish(
                this.state.activeInverterControlLimitTopic,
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
        if (this.state.type === 'publishing') {
            const payload = JSON.stringify({
                connected,
                limit,
                defaultLimits,
                setGradW,
                schedules,
            });

            this.state.client.publish(this.state.csipAusTopic, payload);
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
        if (this.state.type !== 'publishing') {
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
        if (payload !== this.state.lastPublishedMeters) {
            this.state.client.publish(this.state.metersTopic, payload);
            this.state.lastPublishedMeters = payload;
        }
    }

    destroy() {
        const previous = this.state;
        this.state = { type: 'stopped' };
        if (previous.type === 'publishing') previous.client.end();
    }
}
