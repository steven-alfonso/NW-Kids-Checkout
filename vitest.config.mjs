import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.mjs';

// Reuse the Svelte plugin from the build config so component tests can import
// .svelte files, while keeping Playwright suites out of the Vitest run.
export default mergeConfig(
    viteConfig,
    defineConfig({
        // Svelte ships browser and server entry points; the default Vitest
        // resolution picks the server build, where mount() is unavailable.
        resolve: { conditions: ['browser'] },
        test: {
            environment: 'jsdom',
            exclude: [
                ...configDefaults.exclude,
                '**/.worktrees/**',
                'test-support/conformance/**',
                'test-support/app-contract/**',
                'test-results/**'
            ]
        }
    })
);
