import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, asArray, Button, useToast } from '../core/shared.jsx';
import { Modal } from './ui.jsx';
import { MASCOTS } from './Mascots.jsx';
import { navigateTo } from '../core/router.js';

/**
 * Sugerencias proactivas de Kipu (vertical market).
 * - Consulta /market/suggestions al montar y cada 1 hora.
 * - Cuando hay sugerencias nuevas, muestra una BURBUJA animada sobre el FAB
 *   de Kipu ("¡Kipu tiene una optimización para ti!") por ~30 s.
 * - Clic en la burbuja o en el contador del topbar → modal XL con las
 *   sugerencias y sus acciones (crear promo/combo, ir a…).
 * - Se comunica con el topbar por eventos: emite 'kipu:count', escucha 'kipu:open'.
 */
const DISMISS_KEY = 'kipu_dismissed_v1';
const KipuMascot = MASCOTS.kipu?.Component || (() => <span>🦙</span>);

export function KipuSuggestions() {
  const { toast } = useToast() || { toast: () => {} };
  const [suggestions, setSuggestions] = useState([]);
  const [bubble, setBubble] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(null);
  const [done, setDone] = useState({});
  const dismissedRef = useRef(new Set(JSON.parse(localStorage.getItem(DISMISS_KEY) || '[]')));
  const bubbleTimer = useRef(null);

  const active = suggestions.filter(s => !dismissedRef.current.has(s.id) && !done[s.id]);

  const emitCount = useCallback((n) => {
    window.dispatchEvent(new CustomEvent('kipu:count', { detail: n }));
  }, []);

  const load = useCallback(async (announce = false) => {
    try {
      const res = await apiFetch('/market/suggestions');
      const rows = asArray(res?.suggestions);
      setSuggestions(rows);
      const fresh = rows.filter(s => !dismissedRef.current.has(s.id));
      emitCount(fresh.length);
      // Anuncio: burbuja 30 s si hay sugerencias vigentes.
      if (announce && fresh.length > 0 && !open) {
        setBubble(true);
        clearTimeout(bubbleTimer.current);
        bubbleTimer.current = setTimeout(() => setBubble(false), 30000);
      }
    } catch { /* silencioso: es una cortesía, no bloquea la app */ }
  }, [emitCount, open]);

  useEffect(() => {
    load(true);
    const iv = setInterval(() => load(true), 3600000); // cada 1 hora
    return () => { clearInterval(iv); clearTimeout(bubbleTimer.current); };
  }, [load]);

  useEffect(() => {
    const onOpen = () => { setBubble(false); setOpen(true); };
    window.addEventListener('kipu:open', onOpen);
    return () => window.removeEventListener('kipu:open', onOpen);
  }, []);

  const openModal = () => { setBubble(false); clearTimeout(bubbleTimer.current); setOpen(true); };

  const dismiss = (id) => {
    dismissedRef.current.add(id);
    localStorage.setItem(DISMISS_KEY, JSON.stringify([...dismissedRef.current].slice(-100)));
    setSuggestions(s => [...s]); // re-render
    emitCount(suggestions.filter(x => !dismissedRef.current.has(x.id) && !done[x.id]).length);
  };

  const execute = async (s) => {
    const a = s.action || {};
    if (a.kind === 'goto') {
      setOpen(false);
      navigateTo(a.hash);
      return;
    }
    if (a.kind === 'promo' && a.promo) {
      setBusy(s.id);
      try {
        await apiFetch('/sales/promotions', { method: 'POST', body: JSON.stringify(a.promo) });
        setDone(d => ({ ...d, [s.id]: true }));
        toast('Promoción creada por Kipu: se aplica sola en caja. 🦙', 'success');
        emitCount(suggestions.filter(x => !dismissedRef.current.has(x.id) && !done[x.id] && x.id !== s.id).length);
      } catch (err) { toast(err.message || 'No se pudo aplicar.', 'error'); }
      finally { setBusy(null); }
    }
  };

  return (
    <>
      <style>{`
        @keyframes kipu-pop { 0%{transform:translateY(12px) scale(.9);opacity:0} 60%{transform:translateY(-4px) scale(1.03)} 100%{transform:translateY(0) scale(1);opacity:1} }
        @keyframes kipu-wiggle { 0%,100%{transform:rotate(0)} 25%{transform:rotate(-6deg)} 75%{transform:rotate(6deg)} }
        .kipu-bubble { position:fixed; right:96px; bottom:34px; z-index:1200; max-width:280px;
          background:linear-gradient(135deg,#b3122e,#d92b47); color:#fff; border-radius:16px 16px 4px 16px;
          padding:12px 14px; box-shadow:0 14px 40px rgba(179,18,46,.35); cursor:pointer;
          animation:kipu-pop .4s ease both; }
        .kipu-bubble::after{ content:''; position:absolute; right:-8px; bottom:8px; border:8px solid transparent;
          border-left-color:#d92b47; border-right:0; }
        .kipu-bubble .k-ic{ display:inline-block; animation:kipu-wiggle 1.2s ease-in-out infinite; }
      `}</style>

      {bubble && active.length > 0 && (
        <div className="kipu-bubble" onClick={openModal} role="button" aria-label="Ver sugerencias de Kipu">
          <div style={{ fontWeight: 800, fontSize: 13 }}><span className="k-ic">💡</span> ¡Kipu tiene una optimización para ti!</div>
          <div style={{ fontSize: 12, opacity: .95, marginTop: 3 }}>{active.length} sugerencia(s) para vender más. Toca para ver.</div>
        </div>
      )}

      <Modal
        open={open}
        width="xl"
        title="🦙 Kipu — optimizaciones para tu tienda"
        onClose={() => setOpen(false)}
        footer={<Button onClick={() => setOpen(false)}>Cerrar</Button>}
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'auto 1fr', gap: 14, alignItems: 'start' }}>
          <div style={{ width: 92, textAlign: 'center' }}>
            <div style={{ background: 'rgba(179,18,46,.08)', borderRadius: 16, padding: 8 }}><KipuMascot size={72} /></div>
            <small className="muted" style={{ display: 'block', marginTop: 4 }}>Kipu analiza tus ventas y vencimientos.</small>
          </div>
          <div>
            {active.length === 0 ? (
              <div className="state-card success">🎉 Todo en orden — Kipu no tiene sugerencias por ahora.</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {active.map(s => (
                  <div key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', border: '1px solid var(--line)', borderRadius: 10 }}>
                    <span style={{ fontSize: 22 }}>{s.icon}</span>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 700, fontSize: 13 }}>{s.title}</div>
                      <div style={{ fontSize: 12.5, color: 'var(--text-2)' }}>{s.message}</div>
                    </div>
                    <div style={{ display: 'flex', gap: 6, whiteSpace: 'nowrap' }}>
                      <Button size="sm" variant="primary" disabled={busy === s.id} onClick={() => execute(s)}>
                        {busy === s.id ? '…' : (s.action?.label || 'Aplicar')}
                      </Button>
                      <Button size="sm" onClick={() => dismiss(s.id)} title="Descartar">✕</Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </Modal>
    </>
  );
}
