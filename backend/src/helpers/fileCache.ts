import { randomUUID } from 'node:crypto';
import { readFile, rename, unlink, writeFile } from 'fs/promises';
import * as v from 'valibot';
import { env } from './env.js';
import { pinoLogger } from './logger.js';

export function createFileCache<T>({
    filename,
    schema,
}: {
    filename: string;
    schema: v.BaseSchema<unknown, T, v.BaseIssue<unknown>>;
}) {
    const cachePath = `${env.CONFIG_DIR}/cache_${filename}.json`;

    // A coordinator restart can reuse this cache while the old run is saving.
    let pendingWrite = Promise.resolve();

    async function get(): Promise<T | null> {
        await pendingWrite;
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
        const write = pendingWrite.then(async () => {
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
        pendingWrite = write.catch(() => undefined);
        await write;
    }

    return { get, set };
}
