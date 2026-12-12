import type { QueryStatus, FetchStatus } from '@tanstack/react-query';

type Snapshot<T> = {
    status: QueryStatus;
    fetchStatus: FetchStatus;
    data: T | undefined;
};

// A background refetch keeps the current view. A failed or paused refresh
// keeps the values too, but they must no longer be presented as live.
export function queryState<T>(query: Snapshot<T>) {
    const failed = query.status === 'error' || query.fetchStatus === 'paused';
    if (query.data === undefined) {
        return failed ? 'unavailable' : 'loading';
    }
    return failed ? 'stale' : 'ready';
}

type Device = { connected: boolean; lfdi: string | null; sfdi: string | null };

export function isUnconfigured(device: Device | undefined) {
    return (
        device?.connected === false &&
        device.lfdi === null &&
        device.sfdi === null
    );
}

export function deviceStatus(query: Snapshot<Device>) {
    const phase = queryState(query);
    if (phase === 'loading') return 'Checking';
    if (phase === 'unavailable') return 'Unavailable';
    if (phase === 'stale') return 'Last update failed';
    if (query.data?.connected) return 'Connected';
    if (isUnconfigured(query.data)) return 'Not configured';
    return 'Disconnected';
}

export function chartMessage(
    readings: Snapshot<unknown[]>,
    schedule?: Snapshot<unknown[]>,
) {
    const history = queryState(readings);
    const events = schedule && queryState(schedule);
    if (history === 'stale' || events === 'stale')
        return 'Refresh failed. Some values may be out of date.';
    if (history === 'unavailable' && events === 'unavailable')
        return 'History and schedule unavailable.';
    if (history === 'unavailable') return 'History unavailable.';
    if (events === 'unavailable') return 'Schedule unavailable.';
    if (history === 'loading' || events === 'loading') return 'Loading data…';
    if (!readings.data?.length && !schedule?.data?.length)
        return 'No data for this period.';
    return undefined;
}
