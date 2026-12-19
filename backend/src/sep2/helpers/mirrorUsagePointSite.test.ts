import { expect, it, vi } from 'vitest';
import { mockCert, mockKey } from '../../../tests/sep2/cert.js';
import { SEP2Client } from '../client.js';
import { MirrorUsagePointSiteHelper } from './mirrorUsagePointSite.js';

it('claims initialization once and ignores a creation response after shutdown', async () => {
    vi.useFakeTimers();
    try {
        const client = new SEP2Client({
            host: 'https://example.com',
            cert: mockCert,
            key: mockKey,
            pen: '12345',
        });
        const post = vi
            .spyOn(client, 'post')
            .mockResolvedValue({ headers: { location: '/mup/1' } } as never);
        const get = vi.spyOn(client, 'get').mockResolvedValue({});
        const helper = new MirrorUsagePointSiteHelper({ client });
        const report = vi.spyOn(helper, 'mirrorMeterReadingsPost');
        const list = {
            mirrorUsagePointListHref: '/mup',
            mirrorUsagePoints: [],
        };
        await helper.updateMirrorUsagePointList(list);
        const initializing = helper.setEndDevice({
            endDevice: {
                lFDI: client.lfdi,
                sFDI: client.sfdi,
                changedTime: new Date(),
                enabled: true,
                subscribable: false,
            },
        });
        const duplicate = helper.updateMirrorUsagePointList(list);
        expect(post).toHaveBeenCalledOnce();
        helper.destroy();
        await Promise.all([initializing, duplicate]);
        await helper.updateMirrorUsagePointList(list);
        expect(post).toHaveBeenCalledOnce();
        expect(get).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(600_000);
        expect(report).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
    } finally {
        vi.useRealTimers();
    }
});
