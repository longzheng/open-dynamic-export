// exponential backoff for re-running SEP2 discovery after losing scope.
//
// the backoff only resets once a recovery has held for healthyAfterMs. A
// recovery that loses scope again straight away, for example because the
// EndDeviceList is readable but a DER or FSA resource still returns 403, keeps
// backing off instead of rebuilding at the minimum delay forever.
export class RediscoverBackoff {
    private readonly minDelayMs: number;
    private readonly maxDelayMs: number;
    private readonly healthyAfterMs: number;
    private state:
        | { type: 'healthy' }
        | { type: 'recovering'; lastRediscoverAt: number; delayMs: number } = {
        type: 'healthy',
    };

    constructor({
        minDelayMs,
        maxDelayMs,
        healthyAfterMs,
    }: {
        minDelayMs: number;
        maxDelayMs: number;
        healthyAfterMs: number;
    }) {
        this.minDelayMs = minDelayMs;
        this.maxDelayMs = maxDelayMs;
        this.healthyAfterMs = healthyAfterMs;
    }

    // call when scope is lost: how long to wait before re-running discovery
    getDelayMs(now = Date.now()): number {
        if (
            this.state.type === 'recovering' &&
            now - this.state.lastRediscoverAt >= this.healthyAfterMs
        ) {
            // the last recovery held, so this is a new loss of scope
            this.state = { type: 'healthy' };
        }

        return this.state.type === 'healthy'
            ? this.minDelayMs
            : this.state.delayMs;
    }

    // call when discovery is re-run
    onRediscover(now = Date.now()) {
        const delayMs =
            this.state.type === 'healthy'
                ? this.minDelayMs
                : this.state.delayMs;
        this.state = {
            type: 'recovering',
            lastRediscoverAt: now,
            delayMs: Math.min(delayMs * 2, this.maxDelayMs),
        };
    }
}
