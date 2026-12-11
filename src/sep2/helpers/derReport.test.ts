import { expect, it } from 'vitest';
import { DerReport } from './derReport.js';

it('allows retry after failure without undoing newer reports', async () => {
    const report = new DerReport<number>();
    const old = Promise.withResolvers<void>();
    const pending = report.send(1, () => old.promise);
    expect(report.latest).toBe(1);
    await report.send(2, () => Promise.resolve());
    old.reject(new Error('late'));
    await expect(pending).rejects.toThrow('late');
    expect(report.latest).toBe(2);
    await expect(
        report.send(3, () => Promise.reject(new Error('failed'))),
    ).rejects.toThrow('failed');
    expect(report.latest).toBeNull();
});
