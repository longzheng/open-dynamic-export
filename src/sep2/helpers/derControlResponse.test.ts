import { createHash } from 'node:crypto';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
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

const client = new SEP2Client({
    host: 'https://example.com',
    cert: mockCert,
    key: mockKey,
    pen: '12345',
});
const scope = createHash('sha256')
    .update(JSON.stringify([client.host, client.lfdi, null]))
    .digest('hex');
const path = `${dir}/cache_derControlResponses_${scope}.json`;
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
    const first = new DerControlResponseHelper(client);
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
    await other.respondDerControl(received);
    expect(post).toHaveBeenCalledTimes(2);
    expect(await readFile(path, 'utf8')).toContain(received.replyToHref);
    post.mockClear();
    other.destroy();

    const restarted = new DerControlResponseHelper(client);
    restarted.setRegistered(true);
    await restarted.respondDerControl(received);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.slice(0, 2)).toEqual([href, xml]);
    expect(post.mock.calls[0]?.[2]?.retry).toMatchObject({
        until:
            typeof options?.retry === 'object'
                ? options.retry.until
                : undefined,
    });
    await vi.waitFor(async () =>
        expect(await readFile(path, 'utf8')).toContain('"pending":[]'),
    );
    await restarted.respondDerControl(received);
    expect(post).toHaveBeenCalledTimes(1);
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
    restarted.setRegistered(true);
    await restarted.ready;
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[1]).toContain('<status>1</status>');
    await restarted.respondDerControl(start);
    expect(post).toHaveBeenCalledTimes(1);
    await vi.waitFor(async () =>
        expect(await readFile(path, 'utf8')).toContain('"pending":[]'),
    );
    restarted.destroy();
});

it('recovers from corrupt JSON and keeps exhausted responses terminal across polls and restarts', async () => {
    await writeFile(path, '{');
    const helper = new DerControlResponseHelper(client);
    post.mockRejectedValueOnce(new Error('rejected'));
    await helper.respondDerControl(received);
    await helper.respondDerControl(received);
    helper.destroy();
    const restarted = new DerControlResponseHelper(client);
    restarted.setRegistered(true);
    await restarted.respondDerControl(received);
    expect(post).toHaveBeenCalledTimes(1);
    restarted.destroy();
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

it.each([true, false])(
    'preserves an accepted response on immediate shutdown (ready = %s)',
    async (ready) => {
        const first = new DerControlResponseHelper(client);
        if (ready) await first.ready;
        const sending = first.respondDerControl({
            ...received,
            status: ResponseStatus.EventCompleted,
        });
        first.destroy();
        const restarted = new DerControlResponseHelper(client);
        restarted.setRegistered(true);
        await Promise.all([sending, restarted.ready]);
        expect(post).toHaveBeenCalledTimes(1);
        expect(post.mock.calls[0]?.[1]).toContain('<status>3</status>');
        expect(post.mock.calls[0]?.[2]?.signal?.aborted).toBe(false);
        await vi.waitFor(async () =>
            expect(await readFile(path, 'utf8')).toContain('"pending":[]'),
        );
        restarted.destroy();
    },
);

it('honours a 429 Retry-After across a coordinator restart', async () => {
    const attempts: number[] = [];
    const server = setupServer(
        http.post(client.host + received.replyToHref, () => {
            attempts.push(Date.now());
            return attempts.length === 1
                ? new HttpResponse(null, {
                      status: 429,
                      headers: { 'Retry-After': '120' },
                  })
                : new HttpResponse(null, { status: 201 });
        }),
    );
    server.listen({ onUnhandledFrame: 'error' });
    vi.useFakeTimers();
    const live = new SEP2Client({
        host: client.host,
        cert: mockCert,
        key: mockKey,
        pen: '12345',
    });
    const first = new DerControlResponseHelper(live);
    let restarted: DerControlResponseHelper | undefined;
    try {
        const sending = first.respondDerControl(received);
        await vi.waitFor(async () =>
            expect(await readFile(path, 'utf8')).toContain('"nextAttempt"'),
        );
        first.destroy();
        await sending;
        restarted = new DerControlResponseHelper(live);
        restarted.setRegistered(true);
        await restarted.ready;
        await vi.advanceTimersByTimeAsync(119_000);
        expect(attempts).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(26_000);
        expect(attempts).toHaveLength(2);
        expect(attempts[1]! - attempts[0]!).toBeGreaterThanOrEqual(120_000);
        await vi.waitFor(async () =>
            expect(await readFile(path, 'utf8')).toContain('"pending":[]'),
        );
    } finally {
        first.destroy();
        restarted?.destroy();
        server.close();
        vi.useRealTimers();
    }
});

it('rejects invalid addresses before saving and salvages valid entries from a mixed snapshot', async () => {
    const first = new DerControlResponseHelper(client);
    await first.respondDerControl({ ...received, replyToHref: 'relative' });
    expect(post).not.toHaveBeenCalled();
    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
    const sending = Promise.all([
        first.respondDerControl({
            ...received,
            mRID: 'other',
            replyToHref: '/other',
        }),
        first.respondDerControl(received),
    ]);
    first.destroy();
    await sending;
    const saved = await readFile(path, 'utf8');
    await writeFile(path, saved.replace('"/other"', '"relative"'));
    const restarted = new DerControlResponseHelper(client);
    restarted.setRegistered(true);
    await restarted.ready;
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0]?.[0]).toBe(received.replyToHref);
    await vi.waitFor(async () =>
        expect(await readFile(path, 'utf8')).toContain('"pending":[]'),
    );
    restarted.destroy();
});

it('waits for a different reply address after a 403 and resumes all affected statuses across restart', async () => {
    vi.useFakeTimers();
    const requests: { path: string; xml: string }[] = [];
    const server = setupServer(
        http.post(client.host + '/*', async ({ request }) => {
            const href = new URL(request.url).pathname;
            requests.push({ path: href, xml: await request.text() });
            return new HttpResponse(null, {
                status: href === '/new' ? 201 : 403,
            });
        }),
    );
    server.listen({ onUnhandledFrame: 'error' });
    const live = new SEP2Client({
        host: client.host,
        cert: mockCert,
        key: mockKey,
        pen: '12345',
    });
    const first = new DerControlResponseHelper(live);
    let restarted: DerControlResponseHelper | undefined;
    try {
        await first.respondDerControl(received);
        await first.respondDerControl({
            ...received,
            status: ResponseStatus.EventStarted,
            eventEnd: new Date(Date.now() + 60_000),
        });
        first.destroy();
        restarted = new DerControlResponseHelper(live);
        restarted.setRegistered(true);
        await restarted.respondDerControl(received);
        expect(requests).toHaveLength(2);
        await vi.advanceTimersByTimeAsync(10_000);
        await restarted.respondDerControl({ ...received, replyToHref: '/new' });
        await restarted.respondDerControl({ ...received, replyToHref: '/new' });
        expect(requests).toHaveLength(4);
        expect(requests.slice(2).map((r) => r.path)).toEqual(['/new', '/new']);
        expect(
            requests
                .slice(2)
                .map((r) => r.xml)
                .sort(),
        ).toEqual(
            requests
                .slice(0, 2)
                .map((r) => r.xml)
                .sort(),
        );
        expect(await readFile(path, 'utf8')).toContain('"pending":[]');

        const expiring = { ...received, mRID: 'expiring' };
        await restarted.respondDerControl(expiring);
        expect(requests).toHaveLength(5);
        await vi.advanceTimersByTimeAsync(300_000);
        await restarted.respondDerControl({ ...expiring, replyToHref: '/new' });
        expect(requests).toHaveLength(5);
        expect(await readFile(path, 'utf8')).toContain('"pending":[]');
    } finally {
        first.destroy();
        restarted?.destroy();
        vi.useRealTimers();
        server.close();
    }
});

it('deduplicates during discovery and drops responses that expire before registration', async () => {
    vi.useFakeTimers();
    const first = new DerControlResponseHelper(client);
    const sending = first.respondDerControl(received);
    first.destroy();
    await sending;
    const restarted = new DerControlResponseHelper(client);
    try {
        await restarted.ready;
        await restarted.respondDerControl(received);
        expect(post).not.toHaveBeenCalled();
        await restarted.respondDerControl({ ...received, mRID: 'live' });
        expect(post).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(300_000);
        restarted.setRegistered(true);
        await restarted.respondDerControl(received);
        expect(post).toHaveBeenCalledTimes(1);
        expect(await readFile(path, 'utf8')).toContain('"pending":[]');
    } finally {
        restarted.destroy();
        vi.useRealTimers();
    }
});
