import { MqttSubscription } from '../../connections/mqttSubscription.js';
import * as v from 'valibot';
import type { InverterControlLimit } from '../../coordinator/helpers/inverterController.js';
import type { SetpointType } from '../setpoint.js';
import type { Config } from '../../helpers/configSchema.js';
import { writeControlLimit } from '../../helpers/influxdb.js';
import { pinoLogger } from '../../helpers/logger.js';

type MqttSetpointConfig = NonNullable<Config['setpoints']['mqtt']>;

export class MqttSetpoint implements SetpointType {
    private readonly subscription: MqttSubscription<
        v.InferOutput<typeof mqttSchema>
    >;

    constructor({ config }: { config: MqttSetpointConfig }) {
        this.subscription = new MqttSubscription(
            config,
            mqttSchema,
            pinoLogger.child({ module: 'MqttSetpoint' }),
        );
    }

    getInverterControlLimit(): InverterControlLimit {
        const limit: InverterControlLimit = {
            source: 'mqtt',
            opModConnect: this.subscription.latest?.opModConnect,
            opModEnergize: this.subscription.latest?.opModEnergize,
            opModExpLimW: this.subscription.latest?.opModExpLimW,
            opModGenLimW: this.subscription.latest?.opModGenLimW,
            opModImpLimW: this.subscription.latest?.opModImpLimW,
            opModLoadLimW: this.subscription.latest?.opModLoadLimW,
        };

        writeControlLimit({ limit });

        return limit;
    }

    destroy(): void {
        this.subscription.destroy();
    }
}

const mqttSchema = v.object({
    opModConnect: v.optional(v.boolean()),
    opModEnergize: v.optional(v.boolean()),
    opModExpLimW: v.optional(v.number()),
    opModGenLimW: v.optional(v.number()),
    opModImpLimW: v.optional(v.number()),
    opModLoadLimW: v.optional(v.number()),
});
