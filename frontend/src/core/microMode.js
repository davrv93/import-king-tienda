// ══════════════════════════════════════════════════════════════════════════
// Modo MICRO del build (plan «micro» multi-tenant).
//
// Se fija en tiempo de compilación con VITE_MICRO_MODE=1: recorta la
// navegación a los 9 módulos esenciales (diseño aprobado en Menu.dc.html),
// monta el POS simplificado (MicroPosView) y apaga por completo la capa
// offline (service worker, cola de ventas, snapshots y caché de API).
//
// Sin la variable de entorno, TODO queda exactamente igual que hoy: este
// flag es `false` y ninguna rama micro se activa (cero regresiones).
// ══════════════════════════════════════════════════════════════════════════

import { envVal } from './runtimeEnv.js';

export const MICRO_MODE = envVal('VITE_MICRO_MODE') === '1';
