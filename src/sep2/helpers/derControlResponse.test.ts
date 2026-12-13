import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { mockCert, mockKey } from '../../../tests/sep2/cert.js';
import { SEP2Client } from '../client.js';
import { ResponseRequiredType } from '../models/responseRequired.js';
import { ResponseStatus } from '../models/responseStatus.js';
import { DerControlResponseHelper } from './derControlResponse.js';

const dir = await vi.hoisted(async () => {
    const { mkdtemp } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    return mkdtemp(`${tmpdir()}/ode-responses-`);
});
vi.mock('../../helpers/env.js', () => ({ env: { CONFIG_DIR: dir } }));

const path = `${dir}/cache_derControlResponses.json`;
const client = new SEP2Client({
    host: 'https://example.com',
    cert: mockCert,
    key: mockKey,
    pen: '12345',
});
const post = vi.spyOn(client, 'post');
const received = {
    replyToHref: '/responses/42',
    mRID: '42',
    responseRequired: ResponseRequiredType.SpecificResponse,
    status: ResponseStatus.EventReceived,
};
beforeEach(async () => {
    post.mockReset().mockResolvedValue({} as never);
    await rm(path, { force: true });
});
afterAll(async () => rm(dir, { recursive: true, force: true }));

it('writes before POST, restores the same payload and deadline, and clears acknowledged responses', async () => {
    const first = new DerControlResponseHelper(client, 'site');
    const pending = Promise.withResolvers<never>();
    post.mockReturnValueOnce(pending.promise);
    const sending = first.respondDerControl(received);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const [href, xml, options] = post.mock.calls[0]!;
    expect(href).toBe(received.replyToHref);
    expect(await readFile(path, 'utf8')).toContain(received.replyToHref);
    first.destroy();
    expect(options?.signal?.aborted).toBe(true);
    pending.reject(new Error('stopped'));
    await sending;

    const other = new DerControlResponseHelper(client, 'another site');
    await other.ready;
    expect(post).toHaveBeenCalledTimes(1);
    other.destroy();

    const restarted = new DerControlResponseHelper(client, 'site');
    await restarted.respondDerControl(received);
    expect(post).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenLastCalledWith(
        href,
        xml,
        expect.objectContaining({ retry: options?.retry }),
    );
    await vi.waitFor(async () =>
        expect(await readFile(path, 'utf8')).toContain('"pending":[]'),
    );
    await restarted.respondDerControl(received);
    expect(post).toHaveBeenCalledTimes(2);
    restarted.destroy();
});

it('prunes expired starts and keeps concurrent status changes distinct', async () => {
    const first = new DerControlResponseHelper(client);
    const pending = Promise.withResolvers<never>();
    post.mockImplementation(() => pending.promise);
    const start = {
        ...received,
        status: ResponseStatus.EventStarted,
        eventEnd: new Date(Date.now() + 60_000),
    };
    const sending = Promise.all([
        first.respondDerControl(received),
        first.respondDerControl(start),
        first.respondDerControl(start),
    ]);
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    first.destroy();
    pending.reject(new Error('stopped'));
    await sending;
    const json = await readFile(path, 'utf8');
    await writeFile(
        path,
        json.replace(start.eventEnd.toISOString(), new Date(0).toISOString()),
    );
    post.mockClear().mockResolvedValue({} as never);
    const restarted = new DerControlResponseHelper(client);
    await restarted.ready;
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[1]).toContain('<status>1</status>');
    await vi.waitFor(async () =>
        expect(await readFile(path, 'utf8')).toContain('"pending":[]'),
    );
    restarted.destroy();
});

it('recovers from corrupt JSON and does not treat rejection as success', async () => {
    await writeFile(path, '{');
    const helper = new DerControlResponseHelper(client);
    post.mockRejectedValueOnce(new Error('rejected'));
    await helper.respondDerControl(received);
    await helper.respondDerControl(received);
    expect(post).toHaveBeenCalledTimes(2);
    helper.destroy();
});

it('still delivers when storage is unavailable and skips unrequested responses', async () => {
    await mkdir(path);
    const helper = new DerControlResponseHelper(client);
    try {
        await helper.respondDerControl({ ...received, replyToHref: undefined });
        await helper.respondDerControl({
            ...received,
            responseRequired: 0 as ResponseRequiredType,
        });
        await helper.respondDerControl({
            ...received,
            responseRequired: ResponseRequiredType.MessageReceived,
            status: ResponseStatus.EventCompleted,
        });
        expect(post).not.toHaveBeenCalled();
        await helper.respondDerControl(received);
        expect(post).toHaveBeenCalledTimes(1);
    } finally {
        helper.destroy();
        await rm(path, { recursive: true });
    }
});
