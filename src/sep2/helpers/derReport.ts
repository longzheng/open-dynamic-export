type ReportState<T> =
    | { type: 'unsent'; value: null }
    | { type: 'sending' | 'sent'; value: T };

// Compare samples against the latest attempt, even while its PUT is pending.
// A late failure must not invalidate a more recent sample.
export class DerReport<T> {
    private state: ReportState<T> = { type: 'unsent', value: null };

    get latest() {
        return this.state.value;
    }

    async send(value: T, put: () => Promise<unknown>) {
        const attempt = { type: 'sending', value } as const;
        this.state = attempt;
        try {
            await put();
            if (this.state === attempt) this.state = { type: 'sent', value };
        } catch (error) {
            if (this.state === attempt)
                this.state = { type: 'unsent', value: null };
            throw error;
        }
    }
}
