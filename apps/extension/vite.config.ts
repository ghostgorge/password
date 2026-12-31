import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    target: 'es2022', chunkSizeWarningLimit: 4000, modulePreload: false,
    rollupOptions: { input: { popup: 'popup.html', background: 'src/background.ts' }, output: { entryFileNames: '[name].js' } },
  },
});
