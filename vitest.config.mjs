import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.mjs';

// Reuse the Solid plugin (JSX transform) so component tests can import .jsx
// modules, while keeping the Playwright suites out of the Vitest run.
export default mergeConfig(
  viteConfig,
  defineConfig({
    // Component tests import the client build of solid-js, not the node /
    // server build Vitest would otherwise resolve for its SSR pipeline.
    resolve: { conditions: ['browser', 'development'] },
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
