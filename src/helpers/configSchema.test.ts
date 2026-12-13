import * as v from 'valibot';
import { expect, it } from 'vitest';
import { configSchema } from './configSchema.js';

const setpoints = configSchema.entries.setpoints;

it.each(['ausgridEA029', 'sapnRELE2W'])(
    'rejects the removed %s preset instead of silently dropping its limit',
    (type) => {
        const result = v.safeParse(setpoints, {
            fixed: { exportLimitWatts: 5000 },
            twoWayTariff: { type },
        });
        expect(result.success).toBe(false);
        if (!result.success) {
            expect(v.getDotPath(result.issues[0])).toBe('twoWayTariff');
        }
    },
);

it('accepts an empty set of limits and a fixed zero export limit', () => {
    expect(v.parse(setpoints, {})).toEqual({});
    const fixed = { exportLimitWatts: 0 };
    expect(v.parse(setpoints, { fixed })).toEqual({ fixed });
});
