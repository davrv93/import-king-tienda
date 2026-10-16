import { publicBase } from '../core/runtimeEnv.js';
import React, { useState } from 'react';
import { Button, useToast } from '../core/shared.jsx';
import { CARD } from '../components/microapps/kit.jsx';

// ══════════════════════════════════════════════════════════════════════════
// Complementos — acceso ÚNICO para instalar/actualizar/desinstalar los
// complementos de navegador que traen datos que el servidor (EC2) tiene
// bloqueados por IP: alertas DIGEMID y datos oficiales de GeoMarket
// (denuncias PNP, IPRESS RENIPRESS, epidemiología MINSA).
// ══════════════════════════════════════════════════════════════════════════

const EXTENSIONS = [
  {
    id: 'geomarket', icon: '🏛️', tone: 'var(--primary)',
    name: 'GeoMarket · Datos Oficiales',
    file: 'geomarket-seguridad.user.js',
    brings: ['Denuncias PNP de tu zona (1 km) y de todos los distritos de Lima', 'IPRESS oficiales RENIPRESS a ≤3 km', 'Epidemiología MINSA de tu región'],
    tmName: 'GeoMarket Datos Oficiales',
    note: 'Corre invisible (sin botón flotante) una vez por semana; en «Datos Oficiales» eliges qué sincronizar.',
  },
  {
    id: 'digemid', icon: '🚨', tone: 'var(--danger)',
    name: 'Alertas DIGEMID',
    file: 'digemid-fetcher.user.js',
    brings: ['Alertas y retiros del mercado de DIGEMID', 'Cruce automático con tu inventario'],
    tmName: 'DIGEMID Fetcher',
    note: 'Revisa las alertas oficiales periódicamente desde tu navegador.',
  },
];

// La URL del userscript debe respetar la base del build. En /staging la app se
// sirve bajo /staging/, así que `origin + '/archivo.user.js'` apuntaría al
// frontend de PRODUCCIÓN — que para esa ruta devuelve su index.html con
// HTTP 200 y content-type text/html. El enlace parecía funcionar y en realidad
// entregaba una página web en vez del script; Tampermonkey fallaba sin decir
// por qué. `import.meta.env.BASE_URL` es '/' en producción y '/staging/' acá.
const BASE = publicBase();
const urlDe = (file) => window.location.origin + BASE + String(file).replace(/^\//, '');

export function ExtensionsView() {
  const ft = useToast();
  const toast = ft?.toast || (() => {});
  const [copied, setCopied] = useState('');

  const copy = async (url, id) => {
    try { await navigator.clipboard.writeText(url); setCopied(id); setTimeout(() => setCopied(''), 1800); }
    catch { toast('No se pudo copiar', 'warning'); }
  };

  return (
    <section className="panel span-12">
      <h2 style={{ margin: 0 }}>🧩 Complementos del navegador</h2>
      <p className="muted" style={{ margin: '2px 0 0', fontSize: 12.5 }}>
        Un solo lugar para instalar los complementos que traen datos oficiales del Estado. Corren en tu navegador porque el servidor tiene esas fuentes bloqueadas por IP. No envían datos personales.
      </p>

      {/* Prerrequisito */}
      <div style={{ ...CARD, margin: '14px 0', borderLeft: '4px solid var(--warning)' }}>
        <strong style={{ fontSize: 13 }}>① Requisito: Tampermonkey</strong>
        <p className="muted" style={{ fontSize: 12, margin: '4px 0 8px' }}>Los complementos corren sobre Tampermonkey (gratis, 2 clics). Instálalo una vez.</p>
        <a href="https://www.tampermonkey.net/" target="_blank" rel="noreferrer"
          style={{ fontSize: 12, fontWeight: 700, color: 'var(--text)', background: 'var(--panel-2)', border: '1px solid var(--line-strong)', borderRadius: 8, padding: '7px 14px', textDecoration: 'none' }}>🐒 Instalar Tampermonkey ↗</a>
      </div>

      {/* Un card por complemento */}
      <div style={{ display: 'grid', gap: 14, gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
        {EXTENSIONS.map((ext) => {
          const url = urlDe(ext.file);
          return (
            <div key={ext.id} style={{ ...CARD, borderTop: `3px solid ${ext.tone}` }}>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
                <span style={{ fontSize: 26 }}>{ext.icon}</span>
                <strong style={{ fontSize: 14 }}>{ext.name}</strong>
              </div>
              <ul style={{ margin: '8px 0 10px', paddingLeft: 18, fontSize: 12, lineHeight: 1.55 }}>
                {ext.brings.map((b, i) => <li key={i}>{b}</li>)}
              </ul>
              <p className="muted" style={{ fontSize: 11, margin: '0 0 10px', lineHeight: 1.5 }}>{ext.note}</p>

              <div style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--success)', marginBottom: 4 }}>Instalar / actualizar</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <a href={url} target="_blank" rel="noreferrer"
                  style={{ fontSize: 12, fontWeight: 700, color: '#fff', background: ext.tone, borderRadius: 8, padding: '8px 14px', textDecoration: 'none' }}>📥 Instalar</a>
                <button onClick={() => copy(url, ext.id)}
                  style={{ fontSize: 11.5, fontWeight: 600, color: 'var(--primary)', background: 'none', border: '1px solid var(--line-strong)', borderRadius: 8, padding: '7px 12px', cursor: 'pointer' }}>
                  {copied === ext.id ? '✓ Copiado' : '🔗 Copiar enlace'}
                </button>
              </div>
              <p className="muted" style={{ fontSize: 10.5, margin: '6px 0 0' }}>Se auto-actualiza en adelante. Si tu navegador abre el script como texto, cópialo y pégalo en Tampermonkey → «Crear nuevo script».</p>

              <div style={{ fontSize: 11.5, fontWeight: 800, color: 'var(--danger)', margin: '12px 0 4px' }}>Desinstalar</div>
              <ol style={{ margin: 0, paddingLeft: 18, fontSize: 11.5, lineHeight: 1.6 }}>
                <li>Ícono de <strong>Tampermonkey</strong> → «Panel de control».</li>
                <li>Pestaña <strong>Instalados</strong>.</li>
                <li>En «{ext.tmName}» toca la <strong>papelera</strong> 🗑️ (o el interruptor para desactivarlo).</li>
              </ol>
            </div>
          );
        })}
      </div>

      <p className="muted" style={{ fontSize: 10.5, margin: '14px 0 0', lineHeight: 1.5 }}>
        ¿Ves un botón flotante viejo “🛡️ GeoMarket · Seguridad”? Es una versión anterior: bórrala en Tampermonkey y reinstala desde aquí — la nueva ya no flota.
      </p>
    </section>
  );
}
