import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// у dev-режимі /api і WebSocket проксуються на NestJS (порт 3000)
export default defineConfig({
  plugins: [react()],
  build: { chunkSizeWarningLimit: 800 },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:3000',
      '/socket.io': { target: 'http://localhost:3000', ws: true },
    },
  },
});
