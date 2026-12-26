import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { heroui } from '@heroui/react';

const rootDir = import.meta.dirname;
const requireFromHeroUI = createRequire(import.meta.resolve('@heroui/react'));
const heroUiThemeGlob = join(
  dirname(requireFromHeroUI.resolve('@heroui/theme/package.json')),
  'dist/**/*.{js,ts,jsx,tsx}'
).replace(/\\/g, '/');

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    resolve(rootDir, 'client/index.html').replace(/\\/g, '/'),
    resolve(rootDir, 'client/src/**/*.{js,ts,jsx,tsx}').replace(/\\/g, '/'),
    heroUiThemeGlob,
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Inter"', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['"JetBrains Mono"', '"Fira Code"', 'ui-monospace', 'monospace'],
      },
      colors: {
        salt: {
          50: '#f7f8fa',
          100: '#eef0f4',
          200: '#d8dde6',
          300: '#b6c0d0',
          400: '#8d9bb3',
          500: '#687791',
          600: '#4e5b73',
          700: '#394356',
          800: '#252c39',
          900: '#151922',
          950: '#0b0e14',
        },
      },
    },
  },
  darkMode: 'class',
  plugins: [
    heroui({
      defaultTheme: 'dark',
      themes: {
        dark: {
          colors: {
            background: '#0b0e14',
            foreground: '#f1f5f9',
            primary: {
              DEFAULT: '#38bdf8',
              foreground: '#06121e',
            },
            secondary: {
              DEFAULT: '#a78bfa',
              foreground: '#0f0a1e',
            },
            success: {
              DEFAULT: '#34d399',
              foreground: '#041f15',
            },
            warning: {
              DEFAULT: '#fbbf24',
              foreground: '#1f1603',
            },
          },
        },
      },
    }),
  ],
};
