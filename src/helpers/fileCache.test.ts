import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as v from 'valibot';
import { expect, it, vi } from 'vitest';
import { env } from './env.js';
import { createFileCache } from './fileCache.js';

vi.mock('./env.js', () => ({ env: { CONFIG_DIR: '' } }));
const rename = vi.hoisted(() => vi.fn());
vi.mock(import('fs/promises'), async (importOriginal) => {
    const fs = await importOriginal();
    return { ...fs, rename: rename.mockImplementation(fs.rename) };
});

it('keeps the previous file on rename failure and serializes saves across restart', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ode-default-'));
    env.CONFIG_DIR = dir;
    const cache = createFileCache({ filename: 'test', schema: v.number() });
    const path = join(dir, 'cache_test.json');
    try {
        await cache.set(1500);
        rename.mockRejectedValueOnce(new Error('rename failed'));
        await expect(cache.set(1000)).rejects.toThrow('rename failed');
        expect(await readFile(path, 'utf8')).toBe('1500');
        expect(await readdir(dir)).toEqual(['cache_test.json']);

        const gate = Promise.withResolvers<void>();
        const started = Promise.withResolvers<void>();
        rename.mockImplementationOnce(async (from: string, to: string) => {
            started.resolve();
            await gate.promise;
            const fs = await import('node:fs/promises');
            await fs.rename(from, to);
        });
        const first = cache.set(500);
        const next = createFileCache({ filename: 'test', schema: v.number() });
        const last = next.set(0);
        const restart = next.get();
        await started.promise;
        expect(await readFile(path, 'utf8')).toBe('1500');
        gate.resolve();
        await Promise.all([first, last]);
        expect(await restart).toBe(0);
        expect(await cache.get()).toBe(0);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
