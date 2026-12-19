import { expect, it } from 'vitest';
import { queryState, deviceStatus, chartMessage } from './queryState';
const pending = {
    status: 'pending',
    fetchStatus: 'fetching',
    data: undefined,
} as const;
const failed = {
    status: 'error',
    fetchStatus: 'idle',
    data: undefined,
} as const;
const device = { connected: true, lfdi: 'id', sfdi: 'id' };
const live = { status: 'success', fetchStatus: 'idle', data: device } as const;

it('retains live values while refreshing, then marks cached values stale', () => {
    expect(queryState(pending)).toBe('loading');
    expect(queryState(failed)).toBe('unavailable');
    expect(queryState({ ...live, fetchStatus: 'fetching' })).toBe('ready');
    expect(queryState({ ...live, fetchStatus: 'paused' })).toBe('stale');
    expect(queryState({ ...failed, data: device })).toBe('stale');
    expect(queryState(live)).toBe('ready');
});
it('reserves disconnected for a confirmed configured device', () => {
    expect(deviceStatus(pending)).toBe('Checking');
    expect(deviceStatus(failed)).toBe('Unavailable');
    expect(deviceStatus({ ...failed, data: device })).toBe(
        'Last update failed',
    );
    expect(
        deviceStatus({
            ...live,
            data: { connected: false, lfdi: null, sfdi: null },
        }),
    ).toBe('Not configured');
    expect(
        deviceStatus({ ...live, data: { ...device, connected: false } }),
    ).toBe('Disconnected');
    expect(deviceStatus(live)).toBe('Connected');
});
it('distinguishes empty charts from partial failures and stale results', () => {
    const empty = { ...live, data: [] };
    const history = { ...live, data: [1] };
    expect(chartMessage(empty)).toBe('No data for this period.');
    expect(chartMessage(history, pending)).toBe('Loading data…');
    expect(chartMessage(history, failed)).toBe('Schedule unavailable.');
    expect(chartMessage({ ...failed, data: [1] }, empty)).toMatch(
        /out of date/,
    );
    expect(chartMessage(empty, history)).toBeUndefined();
});
