import path from 'node:path';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { TanStackRouterVite } from '@tanstack/router-plugin/vite';

const workspace = path.resolve(import.meta.dirname, '..');

export default defineConfig(({ mode }) => {
    const { SERVER_PORT = '3000' } = loadEnv(mode, workspace, 'SERVER_PORT');
    return {
        server: {
            proxy: {
                '/api': `http://127.0.0.1:${SERVER_PORT}`,
            },
            // The workspace also contains device configuration and certificates.
            fs: {
                allow: [
                    import.meta.dirname,
                    path.join(workspace, 'node_modules'),
                ],
            },
        },
        build: {
            chunkSizeWarningLimit: 1000,
        },
        plugins: [
            TanStackRouterVite({ target: 'react', autoCodeSplitting: true }),
            react(),
        ],
        resolve: {
            tsconfigPaths: true,
        },
    };
});
