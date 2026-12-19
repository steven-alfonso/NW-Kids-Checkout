import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';
import viteConfig from './vite.config.mjs';

// Reuse the Preact preset (JSX transform and aliases) so component tests can
// import .jsx modules, while keeping Playwright suites out of the Vitest run.
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      environment: 'jsdom',
      exclude: [
        ...configDefaults.exclude,
        '**/.worktrees/**',
        'test-support/conformance/**',
        'test-support/app-contract/**',
        'test-support/preact-app/**',
        'test-results/**'
      ]
    }
  })
);
