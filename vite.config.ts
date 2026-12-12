import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { TanStackRouterVite } from '@tanstack/router-plugin/vite';

// https://vitejs.dev/config/
export default defineConfig({
    build: {
        outDir: './dist/ui',
        chunkSizeWarningLimit: 1000,
    },
    plugins: [
        TanStackRouterVite({
            target: 'react',
            routesDirectory: './src/ui/routes',
            generatedRouteTree: './src/ui/routeTree.gen.ts',
        }),
        react(),
    ],
    resolve: {
        tsconfigPaths: true,
        alias: {
            '@': path.resolve(import.meta.dirname, './src/ui'),
        },
    },
});
