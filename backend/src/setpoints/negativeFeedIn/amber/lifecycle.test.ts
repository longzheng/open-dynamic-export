import { afterEach, expect, it, vi } from 'vitest';
import { AmberSetpoint } from './index.js';

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('openapi-fetch', () => ({ default: () => ({ GET: get }) }));

afterEach(() => {
    vi.useRealTimers();
    get.mockReset();
});

it('retries site selection and retains a valid forecast during a later outage', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    get.mockRejectedValueOnce(new Error('discovery unavailable'))
        .mockResolvedValueOnce({ data: [{ id: 'one', status: 'active' }] })
        .mockResolvedValueOnce({
            data: [
                {
                    channelType: 'feedIn',
                    startTime: '2026-06-01T00:00:00Z',
                    endTime: '2026-06-01T00:15:00Z',
                    perKwh: 1,
                },
            ],
        })
        .mockRejectedValueOnce(new Error('prices unavailable'));
    const amber = new AmberSetpoint({ apiKey: 'test', siteId: undefined });
    await vi.advanceTimersByTimeAsync(299_999);
    expect(get).toHaveBeenCalledOnce();
    expect(amber.getInverterControlLimit().opModExpLimW).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(amber.getInverterControlLimit().opModExpLimW).toBe(0);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(amber.getInverterControlLimit().opModExpLimW).toBe(0);
    amber.destroy();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(get).toHaveBeenCalledTimes(4);
});

it('does not begin price polling if site lookup finishes after shutdown', async () => {
    vi.useFakeTimers();
    get.mockResolvedValueOnce({ data: [{ id: 'one', status: 'active' }] });
    const amber = new AmberSetpoint({ apiKey: 'test', siteId: undefined });
    amber.destroy();
    await vi.advanceTimersByTimeAsync(300_000);
    expect(get).toHaveBeenCalledOnce();
});
