type LinkState<T> =
    | { type: 'unbound' }
    | { type: 'bound'; href: string; resource: T; controller: AbortController }
    | { type: 'stopped' };

// A discovered href owns both the poller and any follow-up requests made
// from its data. Repeating an href must not reset its polling interval.
export class ResourceLink<T extends { destroy(): void }> {
    private state: LinkState<T> = { type: 'unbound' };

    get resource() {
        return this.state.type === 'bound' ? this.state.resource : undefined;
    }

    update(href: string, create: (signal: AbortSignal) => T) {
        if (this.state.type === 'stopped') return;
        if (this.state.type === 'bound') {
            if (this.state.href === href) return;
            this.release('unbound');
        }
        const controller = new AbortController();
        const resource = create(controller.signal);
        this.state = { type: 'bound', href, controller, resource };
    }

    destroy() {
        this.release('stopped');
    }

    private release(type: 'unbound' | 'stopped') {
        const previous = this.state;
        this.state = { type };
        if (previous.type === 'bound') {
            previous.controller.abort();
            previous.resource.destroy();
        }
    }
}
