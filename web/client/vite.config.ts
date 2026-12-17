import { networkInterfaces } from 'node:os';
import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import { loadEnv } from 'vite';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

const VIRTUAL_INTERFACE = /^(lo|docker\d*|br-|veth|virbr|vnet|cni|flannel|kube|tun|tap|wg|tailscale|zt|podman|lxc|lxd)/;
const PRIVATE_IPV4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/;

/**
 * Serves `/lan.json` like the Docker client's `lan-ips` service does, so the
 * host page can build party links that phones can open.
 */
function lanInfo(): Plugin {
  return {
    name: 'karaoke-lan-info',
    configureServer(server) {
      server.middlewares.use('/lan.json', (_request, response) => {
        const ips = Object.entries(networkInterfaces())
          .filter(([name]) => !VIRTUAL_INTERFACE.test(name))
          .flatMap(([, addresses]) => addresses ?? [])
          .filter((address) => address.family === 'IPv4' && !address.internal && PRIVATE_IPV4.test(address.address))
          .map((address) => address.address);
        response.setHeader('content-type', 'application/json');
        response.setHeader('cache-control', 'no-store');
        response.end(JSON.stringify({ ips, httpsPort: server.config.server.port ?? null }));
      });
    },
  };
}

/**
 * Dev server for phones on the LAN: HTTPS (browsers only allow microphone
 * capture in secure contexts) and a same-origin `/api` proxy to the NestJS API
 * (REST and Socket.IO), so the HTTPS page never calls plain-HTTP endpoints.
 * The certificate is self-signed: accept the browser warning once per device,
 * or use a trusted certificate (see README).
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const target = env.API_PROXY_TARGET || 'http://localhost:3000';
  return {
    plugins: [react(), basicSsl(), lanInfo()],
    server: {
      host: true,
      port: 5173,
      proxy: {
        '/api': {
          target,
          ws: true,
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/api/, ''),
        },
      },
    },
    test: { environment: 'node' },
  };
});
