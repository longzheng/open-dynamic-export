import type { Config } from 'tailwindcss';
import { heroui } from '@heroui/theme';
import { readingColors } from './src/config/readingColors';

export default {
    content: [
        './index.html',
        './src/**/*.{js,ts,jsx,tsx,mdx}',
        './node_modules/@heroui/theme/dist/**/*.{js,ts,jsx,tsx}',
    ],
    theme: {
        extend: {
            animation: {
                'pulse-glow': 'pulse-glow 1s ease-out',
            },
            keyframes: {
                'pulse-glow': {
                    '0%': { transform: 'scale(1)', opacity: '0.8' },
                    '100%': { transform: 'scale(3)', opacity: '0' },
                },
            },
        },
    },
    darkMode: 'class',
    plugins: [
        heroui({
            themes: {
                'reading-site': {
                    extend: 'dark',
                    colors: {
                        primary: readingColors.site,
                    },
                },
                'reading-der': {
                    extend: 'dark',
                    colors: {
                        primary: readingColors.der,
                    },
                },
                'reading-load': {
                    extend: 'dark',
                    colors: {
                        primary: readingColors.load,
                    },
                },
            },
        }),
    ],
} satisfies Config;
