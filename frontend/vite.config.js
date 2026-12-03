import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  plugins: [react()],
  resolve: {
    // jsPDF lazily imports canvg for SVG-to-PDF, which ECAD's report export
    // does not use (the report is rasterised with html2canvas-pro instead).
    alias: { canvg: fileURLToPath(new URL('./src/utils/emptyModule.js', import.meta.url)) },
  },
  server: {
    host: '0.0.0.0',
    port: 5173,
  },
  build: {
    rollupOptions: {
      output: {
        // Keep large vendor libraries in their own cacheable chunks.
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          charts: ['recharts'],
        },
      },
    },
  },
});
