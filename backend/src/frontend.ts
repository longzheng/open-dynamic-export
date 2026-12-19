import path from 'node:path';
import express from 'express';

export function registerFrontend(app: express.Express, directory: string) {
    // Register after the API so unknown endpoints never return the dashboard.
    app.use('/api', (_req, res) => {
        res.sendStatus(404);
    });
    app.use(express.static(directory));
    app.get('/{*path}', (req, res, next) => {
        if (req.path.includes('.') || !req.accepts('html')) {
            next();
            return;
        }
        res.sendFile(path.join(directory, 'index.html'));
    });
}
