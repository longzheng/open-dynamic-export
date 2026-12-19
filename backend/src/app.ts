import { initializeHistory } from './helpers/influxdb.js';
import path from 'node:path';
import express, { json, urlencoded } from 'express';
import cors from 'cors';
import redoc from 'redoc-express';
import { registerFrontend } from './frontend.js';
import { RegisterRoutes } from './tsoa/routes.js';
import swaggerJson from './tsoa/swagger.json' with { type: 'json' };
import { env } from './helpers/env.js';

const port = env.SERVER_PORT;

export const app = express();

// Use body parser to read sent json payloads
app.use(
    urlencoded({
        extended: true,
    }),
);
app.use(json());
app.use((cors as (options: cors.CorsOptions) => express.RequestHandler)({}));

app.get('/api', (_req, res) => {
    // redirect to docs
    res.redirect('/api/docs');
});

app.get('/api/docs/swagger.json', (_req, res) => {
    res.json(swaggerJson);
});

app.get(
    '/api/docs',
    redoc.default({
        title: 'API Documentation',
        specUrl: '/api/docs/swagger.json',
        redocOptions: {
            expandDefaultResponse: true,
            expandResponses: '200',
        },
    }),
);

RegisterRoutes(app);
void initializeHistory();

if (process.env['NODE_ENV'] === 'production') {
    registerFrontend(
        app,
        path.resolve(import.meta.dirname, '../../frontend/dist'),
    );
}

app.listen(port, () =>
    console.log(`Server listening at http://localhost:${port}`),
);
