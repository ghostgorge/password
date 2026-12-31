import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// 桌面端和安卓端把页面打进安装包，不需要也不应该再有 Service Worker 缓存
const native = process.env.YUEPU_NATIVE === '1';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      disable: native,
      registerType: 'prompt',
      injectRegister: false,
      manifest: {
        name: '钥谱', short_name: '钥谱', description: '记得每个账号怎么登录、绑着谁的密码本', lang: 'zh-CN',
        start_url: '/', display: 'standalone', background_color: '#0d4557', theme_color: '#0d4557',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: { globPatterns: ['**/*.{js,css,html,svg,png}'], maximumFileSizeToCacheInBytes: 8_000_000, navigateFallbackDenylist: [/^\/v1\//] },
    }),
  ],
  server: { port: 5173, proxy: { '/v1': 'http://127.0.0.1:8787' } },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 4000 },
});
