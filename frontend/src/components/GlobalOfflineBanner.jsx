import React, { useEffect, useState } from 'react';
import { isOfflineModeEnabled } from '../core/offlineSales.js';
import { isAppOffline } from '../core/netStatus.js';

/**
 * Barra global de "sin conexión". Aparece en CUALQUIER acceso (no solo el POS)
 * cuando se detecta que se fue el internet, para que el usuario sepa que la app
 * pasó a modo offline y está mostrando los últimos datos guardados. La detección
 * y el uso del caché son automáticos (apiFetch sirve la copia guardada); esta
 * barra es solo el aviso visible.
 */
export function GlobalOfflineBanner() {
  const [offline, setOffline] = useState(() => isAppOffline());

  useEffect(() => {
    const sync = () => setOffline(isAppOffline());
    // Eventos del navegador (poco confiables) + eventos reales de apiFetch.
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    window.addEventListener('eule:network-down', sync);
    window.addEventListener('eule:network-up', sync);
    return () => {
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
      window.removeEventListener('eule:network-down', sync);
      window.removeEventListener('eule:network-up', sync);
    };
  }, []);

  if (!offline || !isOfflineModeEnabled()) return null;

  return (
    <div
      role="status"
      className="mv-sin-senal-barra"
      style={{
        position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 99998,
        background: '#8a5a00', color: '#fff', textAlign: 'center',
        padding: '5px 12px', fontSize: 12.5, fontWeight: 600,
        font: '600 12.5px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif',
        boxShadow: '0 -4px 16px rgba(0,0,0,.2)',
      }}
    >
      📴 Sin conexión — mostrando los últimos datos guardados. Las ventas se registran localmente y se sincronizan al volver internet.
    </div>
  );
}
