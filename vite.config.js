import { defineConfig } from 'vite';

export default defineConfig({
  envDir: '.',
  server: {
    port: 5173,
    // Necesario para que el túnel (cloudflared/ngrok) pueda servir la página
    allowedHosts: true,
    proxy: {
      '/api': 'http://localhost:3001',
      '/ws': { target: 'ws://localhost:3001', ws: true },
    },
    hmr: { clientPort: 443 },
  },
});
