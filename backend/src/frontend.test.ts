import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { expect, it } from 'vitest';
import { registerFrontend } from './frontend.js';

it('serves the dashboard on deep links without masking API or asset errors', async ({
    onTestFinished,
}) => {
    // A checkout can live under a dot directory, such as a Git worktree.
    const directory = await mkdtemp(path.join(tmpdir(), '.ode-frontend-'));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    await writeFile(
        path.join(directory, 'index.html'),
        '<main>Dashboard</main>',
    );
    await writeFile(path.join(directory, 'app.js'), 'console.log(1)');

    const app = express();
    app.get('/api/status', (_req, res) => {
        res.json({ running: true });
    });
    registerFrontend(app, directory);
    await using server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string')
        throw new Error('Missing port');
    const base = `http://127.0.0.1:${address.port}`;

    for (const route of ['/', '/readings', '/limits?range=7d']) {
        const response = await fetch(base + route, {
            headers: { accept: 'text/html' },
        });
        expect(response.status).toBe(200);
        expect(await response.text()).toBe('<main>Dashboard</main>');
    }
    const script = await fetch(base + '/app.js');
    expect(await script.text()).toBe('console.log(1)');
    const status = await fetch(base + '/api/status');
    expect(await status.json()).toEqual({ running: true });
    for (const route of ['/api/missing', '/assets/missing.js', '/.env']) {
        expect((await fetch(base + route)).status).toBe(404);
    }
    const json = await fetch(base + '/missing', {
        headers: { accept: 'application/json' },
    });
    expect(json.status).toBe(404);
});
