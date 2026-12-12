import { expect, it, vi } from 'vitest';
import { ResourceLink } from './resourceLink.js';

it('retains a repeated link, retires old requests and never rebinds after teardown', () => {
    const create = vi.fn((signal: AbortSignal) => ({
        signal,
        destroy: vi.fn(),
    }));
    const link = new ResourceLink<ReturnType<typeof create>>();
    expect(link.resource).toBeUndefined();
    link.update('/a', create);
    const first = link.resource!;
    link.update('/a', create);
    expect(link.resource).toBe(first);
    expect(first.signal.aborted).toBe(false);
    link.update('/b', create);
    expect(first.destroy).toHaveBeenCalledOnce();
    expect(first.signal.aborted).toBe(true);
    const second = link.resource!;
    link.destroy();
    link.destroy();
    link.update('/a', create);
    expect(second.destroy).toHaveBeenCalledOnce();
    expect(second.signal.aborted).toBe(true);
    expect(create).toHaveBeenCalledTimes(2);
    expect(link.resource).toBeUndefined();
});
