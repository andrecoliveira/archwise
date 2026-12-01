import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { name: 'ai-openai-compatible', include: ['tests/**/*.test.ts'] },
});
