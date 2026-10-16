import { useState, useEffect } from 'react';
import { publicBase } from '../core/runtimeEnv.js';

// ══════════════════════════════════════════════════════════════════════════
// Guía de instalación DIGEMID — modal amigable, animado y con la mascota.
// Explica en pasos cómo activar la captura de alertas/retiros de DIGEMID, con
// dos caminos: (1) Extensión propia de Chrome, (2) Tampermonkey. Detecta si ya
// está instalada (atributo data-digemid-ext) y felicita.
// ══════════════════════════════════════════════════════════════════════════

const extActive = () => { try { return !!document.documentElement.getAttribute('data-digemid-ext'); } catch { return false; } };

export function DigemidInstallGuide({ open, onClose, mascot }) {
  const [path, setPath] = useState('extension'); // 'extension' | 'tampermonkey'
  const [step, setStep] = useState(0);
  const [active, setActive] = useState(extActive());
  const [copied, setCopied] = useState('');

  // Re-chequea la detección mientras el modal está abierto (por si instala en vivo).
  useEffect(() => {
    if (!open) return;
    setActive(extActive());
    const t = setInterval(() => setActive(extActive()), 1500);
    return () => clearInterval(t);
  }, [open, path, step]);

  useEffect(() => { if (open) { setStep(0); } }, [open, path]);

  if (!open) return null;

  // Los estáticos se sirven bajo la base de la instancia ('/' o '/farmaconfianza/').
  // Con `origin + '/archivo'` una instancia por subruta pedía el archivo a la raíz
  // del dominio y recibía 404.
  const publicUrl = (file) => location.origin + publicBase() + file;
  const userscriptUrl = publicUrl('digemid-fetcher.user.js');
  const copy = (text, key) => {
    try { navigator.clipboard.writeText(text); setCopied(key); setTimeout(() => setCopied(''), 1600); } catch { /* noop */ }
  };

  const STEPS = path === 'extension' ? [
    {
      title: '¡Hola! Vamos a activar tus alertas 🛡️',
      body: (<>Soy tu asistente. En <strong>1 minuto</strong> dejamos tu botica protegida: DIGEMID nos avisa de productos observados o retirados y el sistema <strong>bloquea el lote solo</strong> en tu Punto de Venta. Elegiste la <strong>extensión propia de Chrome</strong> (la más cómoda). ¡Sígueme!</>),
      cta: { label: 'Empezar →', action: () => setStep(1) },
    },
    {
      title: 'Paso 1 · Descarga la extensión',
      body: (<>Descarga el archivo <code>.zip</code> de la extensión. Guárdalo donde lo encuentres fácil (ej. Escritorio) y <strong>descomprímelo</strong> (clic derecho → Extraer).</>),
      cta: { label: '⬇️ Descargar extensión', action: () => { window.open(publicUrl('pjgfactsalud-digemid-extension.zip'), '_blank', 'noopener,noreferrer'); setStep(2); } },
      secondary: { label: 'Ya la tengo →', action: () => setStep(2) },
    },
    {
      title: 'Paso 2 · Cárgala en Chrome',
      body: (<>
        <ol style={{ margin: '4px 0 0', paddingLeft: 18, lineHeight: 1.7 }}>
          <li>Copia esta dirección y ábrela en Chrome:</li>
        </ol>
        <div style={rowCopy}>
          <code style={{ flex: 1 }}>chrome://extensions</code>
          <button style={btnMini} onClick={() => copy('chrome://extensions', 'ext')}>{copied === 'ext' ? '¡Copiado!' : 'Copiar'}</button>
        </div>
        <ol start={2} style={{ margin: '8px 0 0', paddingLeft: 18, lineHeight: 1.7 }}>
          <li>Activa arriba a la derecha el <strong>"Modo de desarrollador"</strong>.</li>
          <li>Clic en <strong>"Cargar descomprimida"</strong> y elige la carpeta que descomprimiste.</li>
        </ol>
      </>),
      cta: { label: 'Listo, ya la cargué →', action: () => setStep(3) },
    },
    {
      title: active ? '¡Todo listo! 🎉' : 'Casi… un último paso',
      body: active
        ? (<>Detecté la extensión: <strong>tus alertas y retiros ya están activos</strong>. Se sincroniza sola cada 5 minutos y bloquea los lotes observados en el POS. ¡Gracias por cuidar a tus clientes! 💚</>)
        : (<>Abre tu sistema (recarga esta página con <strong>F5</strong>). En cuanto la extensión salude, verás aquí el ✅. Si no aparece, revisa que quedó activada en <code>chrome://extensions</code>.</>),
      cta: active ? { label: '¡Cerrar!', action: onClose } : { label: 'Recargar página', action: () => location.reload() },
    },
  ] : [
    {
      title: '¡Hola! Camino Tampermonkey 🐒',
      body: (<>Tampermonkey es un complemento de Chrome que corre nuestro pequeño script. Es el camino <strong>más rápido</strong> (2 clics). Vamos paso a paso.</>),
      cta: { label: 'Empezar →', action: () => setStep(1) },
    },
    {
      title: 'Paso 1 · Instala Tampermonkey',
      body: (<>Si aún no lo tienes, instálalo desde la Chrome Web Store (es gratis y seguro). Si ya lo tienes, salta al paso 2.</>),
      cta: { label: '🧩 Instalar Tampermonkey', action: () => { window.open('https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo', '_blank', 'noopener,noreferrer'); setStep(2); } },
      secondary: { label: 'Ya lo tengo →', action: () => setStep(2) },
    },
    {
      title: 'Paso 2 · Instala nuestro script',
      body: (<>Se abrirá Tampermonkey mostrando el script. Solo dale al botón verde <strong>"Instalar"</strong> (o "Actualizar" si ya lo tenías). ¡Eso es todo!</>),
      cta: { label: '📥 Abrir la instalación', action: () => { window.open(userscriptUrl, '_blank', 'noopener,noreferrer'); setStep(3); } },
    },
    {
      title: active ? '¡Perfecto, ya quedó! 🎉' : 'Confirmemos',
      body: active
        ? (<>Detecté el script: <strong>tus alertas y retiros ya están activos</strong>. Sincroniza sola cada 5 min y bloquea los lotes observados en tu POS. ¡Gracias! 💚</>)
        : (<>Recarga esta página con <strong>F5</strong>. Cuando el script salude, verás el ✅ aquí. Si no, vuelve a "Abrir la instalación" y confirma el botón <strong>Instalar</strong>.</>),
      cta: active ? { label: '¡Cerrar!', action: onClose } : { label: 'Recargar página', action: () => location.reload() },
    },
  ];

  const cur = STEPS[Math.min(step, STEPS.length - 1)];
  const total = STEPS.length;

  return (
    <div style={overlay} onClick={onClose}>
      <div style={card} onClick={e => e.stopPropagation()}>
        <button style={closeBtn} onClick={onClose} aria-label="Cerrar">✕</button>

        {/* Cabecera con mascota */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '18px 22px 6px' }}>
          <div style={mascotWrap}>
            {mascot
              ? <img src={mascot} alt="" style={{ width: 62, height: 62, objectFit: 'contain' }} />
              : <div style={{ fontSize: 40 }}>🛡️</div>}
          </div>
          <div>
            <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.06em', color: '#0f766e', textTransform: 'uppercase' }}>Configurar alertas DIGEMID</div>
            <h3 style={{ margin: '2px 0 0', fontSize: 18, color: '#0f172a' }}>{cur.title}</h3>
          </div>
          {active && <span style={activeBadge}>✅ Activa</span>}
        </div>

        {/* Selector de camino */}
        <div style={{ display: 'flex', gap: 6, padding: '4px 22px 0' }}>
          <button style={path === 'extension' ? tabActive : tab} onClick={() => setPath('extension')}>🧩 Extensión (recomendado)</button>
          <button style={path === 'tampermonkey' ? tabActive : tab} onClick={() => setPath('tampermonkey')}>🐒 Tampermonkey</button>
        </div>

        {/* Cuerpo del paso */}
        <div style={{ padding: '14px 22px 4px', fontSize: 13.5, color: '#334155', lineHeight: 1.6, minHeight: 96 }}>
          <div key={step} style={{ animation: 'digGuideIn .3s ease' }}>{cur.body}</div>
        </div>

        {/* Puntos de progreso */}
        <div style={{ display: 'flex', gap: 6, justifyContent: 'center', padding: '6px 0 2px' }}>
          {STEPS.map((_, i) => <span key={i} style={{ width: i === step ? 22 : 8, height: 8, borderRadius: 99, background: i <= step ? '#0f766e' : '#e2e8f0', transition: 'all .3s' }} />)}
        </div>

        {/* Acciones */}
        <div style={{ display: 'flex', gap: 10, justifyContent: 'space-between', alignItems: 'center', padding: '12px 22px 20px' }}>
          <button style={ghostBtn} onClick={step > 0 ? () => setStep(step - 1) : onClose}>{step > 0 ? '← Atrás' : 'Cerrar'}</button>
          <div style={{ display: 'flex', gap: 8 }}>
            {cur.secondary && <button style={ghostBtn} onClick={cur.secondary.action}>{cur.secondary.label}</button>}
            <button style={primaryBtn} onClick={cur.cta.action}>{cur.cta.label}</button>
          </div>
        </div>
        <div style={{ textAlign: 'center', fontSize: 10.5, color: '#94a3b8', paddingBottom: 12 }}>Paso {Math.min(step + 1, total)} de {total} · Es gratis y seguro · Puedes cerrar y volver cuando quieras</div>
      </div>

      <style>{`@keyframes digGuideIn{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}
        @keyframes digMascotFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-5px)}}`}</style>
    </div>
  );
}

const overlay = { position: 'fixed', inset: 0, background: 'rgba(15,23,42,.55)', backdropFilter: 'blur(2px)', display: 'grid', placeItems: 'center', zIndex: 9999, padding: 16, animation: 'digGuideIn .2s ease' };
const card = { width: 'min(520px, 100%)', background: '#fff', borderRadius: 18, boxShadow: '0 30px 80px rgba(15,45,85,.28)', position: 'relative', overflow: 'hidden', border: '1px solid #e2e8f0' };
const closeBtn = { position: 'absolute', top: 12, right: 12, width: 30, height: 30, borderRadius: 8, border: 'none', background: '#f1f5f9', color: '#64748b', cursor: 'pointer', fontSize: 14, zIndex: 2 };
const mascotWrap = { width: 72, height: 72, borderRadius: 16, background: 'linear-gradient(135deg,#f0fdfa,#ccfbf1)', border: '1.5px solid #99f6e4', display: 'grid', placeItems: 'center', flexShrink: 0, animation: 'digMascotFloat 3s ease-in-out infinite' };
const activeBadge = { marginLeft: 'auto', alignSelf: 'flex-start', fontSize: 10.5, fontWeight: 800, color: '#15803d', background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 99, padding: '3px 9px' };
const tab = { flex: 1, fontSize: 12, fontWeight: 700, color: '#64748b', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: '7px 8px', cursor: 'pointer' };
const tabActive = { ...tab, color: '#0f766e', background: '#f0fdfa', border: '1.5px solid #0f766e' };
const rowCopy = { display: 'flex', gap: 8, alignItems: 'center', background: '#f1f5f9', borderRadius: 8, padding: '6px 8px', margin: '6px 0' };
const btnMini = { fontSize: 11, fontWeight: 700, border: 'none', borderRadius: 6, padding: '5px 10px', background: '#0f766e', color: '#fff', cursor: 'pointer', whiteSpace: 'nowrap' };
const primaryBtn = { fontSize: 13.5, fontWeight: 800, border: 'none', borderRadius: 10, padding: '10px 18px', background: 'linear-gradient(135deg,#0f766e,#0e7490)', color: '#fff', cursor: 'pointer' };
const ghostBtn = { fontSize: 13, fontWeight: 700, border: '1.5px solid #e2e8f0', borderRadius: 10, padding: '9px 14px', background: '#fff', color: '#475569', cursor: 'pointer' };
