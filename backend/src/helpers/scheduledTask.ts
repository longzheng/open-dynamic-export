type TaskState =
    | { type: 'idle' }
    | { type: 'running' }
    | { type: 'waiting'; timer: NodeJS.Timeout }
    | { type: 'stopped' };

// Owns one pending tick. The caller chooses the cadence (e.g. start-to-start
// sampling vs. a delay after a request completes) and handles I/O errors.
export class ScheduledTask {
    private state: TaskState = { type: 'idle' };
    readonly controller = new AbortController();

    get phase() {
        return this.state.type;
    }

    // An explicit refresh supersedes the prior run. Check the returned guard
    // after awaits and synchronous event delivery before committing results.
    begin() {
        if (this.state.type === 'stopped') return;
        if (this.state.type === 'waiting') clearTimeout(this.state.timer);
        const run = { type: 'running' } as const;
        this.state = run;
        return () => this.state === run;
    }

    schedule(callback: () => void, delayMs: number) {
        if (this.state.type === 'stopped') return;
        if (this.state.type === 'waiting') clearTimeout(this.state.timer);
        const timer = setTimeout(() => {
            this.state = { type: 'idle' };
            callback();
        }, delayMs);
        this.state = { type: 'waiting', timer };
    }

    stop() {
        if (this.state.type === 'stopped') return;
        if (this.state.type === 'waiting') clearTimeout(this.state.timer);
        this.state = { type: 'stopped' };
        this.controller.abort();
    }
}
