import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 纯本地应用：无后端、无外部 API，所有数据存于浏览器 IndexedDB
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.{ts,tsx}'],
  },
} as any);
