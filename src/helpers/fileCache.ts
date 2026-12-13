import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'fs/promises';
import * as v from 'valibot';
import { env } from './env.js';
import { pinoLogger } from './logger.js';

// A restarted coordinator may create a new cache while the old one is saving.
const pendingWrites = new Map<string, Promise<void>>();

export function createFileCache<T>({
    filename,
    schema,
}: {
    filename: string;
    schema: v.BaseSchema<unknown, T, v.BaseIssue<unknown>>;
}) {
    const cachePath = `${env.CONFIG_DIR}/cache_${filename}.json`;

    async function get(): Promise<T | null> {
        await pendingWrites.get(cachePath);
        const cachedFile = await (async () => {
            try {
                return await readFile(cachePath, 'utf8');
            } catch {
                return null;
            }
        })();

        if (!cachedFile) {
            return null;
        }

        const result = v.safeParse(schema, JSON.parse(cachedFile));

        if (!result.success) {
            pinoLogger.warn({
                error: result.issues,
                message: 'Failed to parse cache file',
            });
            return null;
        }

        return result.output;
    }

    async function set(data: T): Promise<void> {
        const json = JSON.stringify(data);
        const previous = pendingWrites.get(cachePath) ?? Promise.resolve();
        const write = previous.then(async () => {
            // Rename in the same directory so a failed or interrupted write
            // cannot truncate the last good snapshot.
            const temporary = `${cachePath}.${randomUUID()}.tmp`;
            try {
                await writeFile(temporary, json, {
                    flag: 'wx',
                    mode: 0o600,
                    flush: true,
                });
                await rename(temporary, cachePath);
            } catch (error) {
                await unlink(temporary).catch(() => undefined);
                throw error;
            }
        });
        // Propagate this failure to the caller without poisoning later writes.
        const pending = write.catch(() => undefined);
        pendingWrites.set(cachePath, pending);
        try {
            await write;
        } finally {
            if (pendingWrites.get(cachePath) === pending)
                pendingWrites.delete(cachePath);
        }
    }

    return { get, set };
}
