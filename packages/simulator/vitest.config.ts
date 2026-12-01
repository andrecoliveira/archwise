import { defineConfig } from 'vitest/config';
export default defineConfig({ test: { name: 'simulator', include: ['tests/**/*.test.ts'] } });
