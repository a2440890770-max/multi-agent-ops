import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

function langfuseTracesUrl(env: NodeJS.ProcessEnv): string | null {
  const projectId = env.LANGFUSE_PROJECT_ID?.trim();
  if (!projectId || !/^[a-z0-9_-]+$/i.test(projectId)) return null;

  const url = URL.parse(env.LANGFUSE_BASE_URL?.trim() || 'https://cloud.langfuse.com');
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    return null;
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/project/${projectId}/traces`;
  return url.href;
}

export default defineConfig(({ mode }) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const env = { ...loadEnv(mode, root, ''), ...process.env };
  const frontendPort = Number(env.FRONTEND_PORT || 5173);
  const backendPort = Number(env.BACKEND_PORT || 3001);
  if (
    ![frontendPort, backendPort].every(
      (port) => Number.isInteger(port) && port > 0 && port <= 65535,
    )
  ) {
    throw new Error('服务端口必须为 1—65535 的整数');
  }
  return {
    plugins: [react()],
    envDir: root,
    define: {
      'import.meta.env.LANGFUSE_TRACES_URL': JSON.stringify(langfuseTracesUrl(env)),
    },
    server: {
      port: frontendPort,
      strictPort: true,
      proxy: { '/api': `http://127.0.0.1:${backendPort}` },
    },
  };
});
