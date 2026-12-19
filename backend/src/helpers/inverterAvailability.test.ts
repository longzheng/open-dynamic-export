import { expect, it } from 'vitest';
import { inverterAvailability } from './inverterAvailability.js';

it('waits for the initial aggregate, then distinguishes incomplete totals from a real zero', () => {
    const valid = { success: true };
    const failed = { success: false };
    expect(inverterAvailability(null, false)).toBe('waiting');
    expect(inverterAvailability([valid], false)).toBe('waiting');
    expect(inverterAvailability([valid, failed], true)).toBe('partial');
    expect(inverterAvailability([failed, failed], true)).toBe('offline');
    expect(inverterAvailability([valid, valid], true)).toBe('complete');
});
