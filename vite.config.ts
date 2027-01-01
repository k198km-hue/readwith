import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    // `npm run dev:worker` serves /api on 8787 while Vite serves the app.
    proxy: {
      '/api': 'http://127.0.0.1:8787',
    },
  },
});
