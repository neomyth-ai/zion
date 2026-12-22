import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { zionAgentBridgePlugin } from './server/agentBridgePlugin';
import { zionProjectManagerPlugin } from './server/projectManagerPlugin';
import {
  enforceLocalServerSecurity,
  getOrCreateZionApiToken,
  writeActiveRuntimeInfo,
} from './server/serverSecurity';

function zionSecurityPlugin(): Plugin {
  return {
    name: 'zion-local-server-security',
    configureServer(server) {
      getOrCreateZionApiToken();
      server.httpServer?.once('listening', () => {
        const addr = server.httpServer?.address();
        const port = typeof addr === 'object' && addr ? addr.port : 5179;
        process.env.ZION_BOUND_PORT = String(port);
        writeActiveRuntimeInfo(port);
      });
      server.middlewares.use((req, res, next) => {
        const port = Number(process.env.ZION_BOUND_PORT || 5179);
        if (!enforceLocalServerSecurity(req, res, port)) return;
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [
    zionSecurityPlugin(),
    react(),
    zionAgentBridgePlugin(),
    zionProjectManagerPlugin(),
  ],
  resolve: {
    preserveSymlinks: true,
  },
  server: {
    port: 5179,
    host: '127.0.0.1',
  },
});
