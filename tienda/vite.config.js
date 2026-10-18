// Tienda web pública de Import King. App estática (sin framework) servida por
// nginx en la raíz de https://import-king.org; la API vive en /api (backend Laravel).
// En local: proxy al backend del compose local-ik con la cabecera de tenant
// que en producción pone nginx.
const BACKEND = process.env.IK_BACKEND || 'http://127.0.0.1:18521';
const SLUG = process.env.IK_SLUG || 'import-king';

export default {
  base: '/',
  server: {
    port: 5620,
    strictPort: true,
    proxy: {
      '/api': {
        target: BACKEND,
        changeOrigin: true,
        headers: { 'X-Tenant-Slug': SLUG },
      },
    },
  },
  build: { outDir: 'dist', assetsInlineLimit: 0, target: 'es2020' },
};
