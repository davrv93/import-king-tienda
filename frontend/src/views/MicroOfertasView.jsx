import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Shared from '../core/shared.jsx';
import { MicroCombosView } from './MicroCombosView.jsx';

const { apiFetch, money, useDialog } = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Ofertas (módulo micro, fiel a Ofertas.dc.html)
 *
 * Un solo módulo con los DOS tipos de oferta que maneja la botica, separados
 * por el segmentado superior:
 *
 *   🎁 Combos y promociones → MicroCombosView tal cual (motor real de promos).
 *   ⭐ Programa de puntos    → esta vista: la REGLA (configurable por el
 *                              boticario) + quién tiene puntos y a quién avisar.
 *
 * El programa de puntos vivía solo dentro del POS y de la ficha del cliente;
 * lo que faltaba era justo esto: poder decir cuántos soles valen un punto,
 * cuántos puntos dan premio y de cuánto es el descuento — viendo, mientras se
 * escribe, cuánto gasta el cliente para ganárselo y qué % del ticket regala la
 * botica.
 *
 * Contrato (backend):
 *   GET  /loyalty/config     → { sol_per_point, reward_points, reward_discount,
 *                                enabled, defaults:{...} }
 *   PUT  /loyalty/config     → mismo shape (422 con mensaje en español si la
 *                              regla no se sostiene: se muestra tal cual)
 *   GET  /loyalty/customers  → { items:[…], summary:{…}, config:{…} }
 *   GET  /loyalty/wa-link/{id} → { url, message } (422 si no hay celular)
 * ══════════════════════════════════════════════════════════════════════════ */

const TAB_KEY = 'pjg_ofertas_tab';

const CSS = `
.ofr-seg { display: flex; background: var(--panel-3); border: 1px solid var(--line);
  border-radius: 12px; padding: 3px; gap: 2px; max-width: 540px; }
.ofr-seg button { flex: 1; text-align: center; padding: 10px 0; border-radius: 9px; border: 0;
  background: transparent; font-family: inherit; font-size: 13px; font-weight: 650;
  color: var(--text-2); cursor: pointer; }
.ofr-seg button.on { background: var(--panel); box-shadow: var(--shadow-sm); font-weight: 750; color: var(--primary); }
.ofr-head { display: flex; align-items: center; gap: 14px; margin-bottom: 16px; flex-wrap: wrap; }
.ofr-head-hint { font-size: 11.5px; color: var(--muted-2); }
.ofr-head-hint b { color: var(--muted); }

.ofr { display: flex; gap: 18px; align-items: flex-start; }
.ofr-col-cfg { width: 470px; flex: 0 0 auto; display: flex; flex-direction: column; gap: 12px; }
.ofr-col-list { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 12px; }

.ofr-context { display: flex; align-items: baseline; gap: 10px; }
.ofr-context strong { font-size: 13.5px; font-weight: 750; color: var(--text-2); }
.ofr-context span { margin-left: auto; font-size: 11.5px; color: var(--muted-2); }

.ofr-card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 18px; box-shadow: var(--shadow-sm); display: flex; flex-direction: column; gap: 15px; }

/* Interruptor del programa */
.ofr-switch { display: flex; align-items: center; gap: 12px; background: var(--panel-2);
  border: 1px solid var(--line); border-radius: 12px; padding: 11px 14px; cursor: pointer;
  font-family: inherit; text-align: left; width: 100%; }
.ofr-switch-knob { width: 40px; height: 23px; border-radius: 99px; background: var(--line-strong);
  padding: 2px; display: flex; align-items: center; justify-content: flex-start; box-sizing: border-box;
  flex: 0 0 auto; transition: background .15s ease; }
.ofr-switch-knob i { width: 19px; height: 19px; border-radius: 99px; background: #fff;
  box-shadow: 0 1px 3px rgba(15,23,42,.25); display: block; }
.ofr-switch.on .ofr-switch-knob { background: var(--primary); justify-content: flex-end; }
.ofr-switch-txt { flex: 1; min-width: 0; display: flex; flex-direction: column; line-height: 1.3; }
.ofr-switch-txt strong { font-size: 12.5px; font-weight: 750; color: var(--text); }
.ofr-switch-txt span { font-size: 10.5px; color: var(--muted-2); }

/* Los 3 números de la regla */
.ofr-nums { display: flex; gap: 10px; }
.ofr-field { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 7px; }
.ofr-lab { font-size: 10.5px; font-weight: 800; letter-spacing: .4px; color: var(--muted); }
.ofr-hint { font-size: 10.5px; color: var(--muted-2); }
.ofr-input { display: flex; align-items: center; gap: 6px; border: 1.5px solid var(--line-strong);
  border-radius: 11px; padding: 10px 12px; background: var(--panel-2); }
.ofr-input:focus-within { border-color: var(--primary); box-shadow: var(--focus); }
.ofr-input i { font-style: normal; font-size: 11.5px; font-weight: 650; color: var(--muted-2); }
.ofr-input input { flex: 1; min-width: 0; border: 0; background: transparent; font: inherit;
  font-size: 17px; font-weight: 800; text-align: right; color: var(--text); outline: none;
  font-variant-numeric: tabular-nums; }
.ofr-input.key { border-color: var(--primary); background: var(--primary-bg); box-shadow: 0 0 0 3px rgba(6,122,111,.14); }
.ofr-input.key i, .ofr-input.key input { color: var(--primary); }

/* Vista previa en vivo de la regla */
.ofr-prev { background: var(--primary-bg); border: 1px solid var(--primary-border);
  border-radius: 12px; padding: 13px 15px; display: flex; flex-direction: column; gap: 8px; }
.ofr-prev-lab { font-size: 10px; font-weight: 800; letter-spacing: .6px; color: var(--primary); }
.ofr-prev-txt { font-size: 13px; line-height: 1.5; color: var(--text); }
.ofr-prev-txt b.hi { color: var(--primary); }
.ofr-prev-foot { display: flex; align-items: center; gap: 9px; flex-wrap: wrap;
  padding-top: 8px; border-top: 1px dashed var(--primary-border); }
.ofr-prev-foot small { font-size: 11.5px; color: var(--muted); }
.ofr-prev-foot small b { color: var(--text); }
.ofr-ret { margin-left: auto; font-size: 11.5px; font-weight: 800; border-radius: 99px; padding: 2px 11px;
  color: var(--success); background: var(--success-bg); border: 1px solid var(--success-border); white-space: nowrap; }
.ofr-ret.warn { color: var(--warning); background: var(--warning-bg); border-color: var(--warning-border); }

.ofr-warn { background: var(--warning-bg); border: 1px solid var(--warning-border); border-radius: 10px;
  padding: 9px 13px; display: flex; gap: 9px; align-items: flex-start; }
.ofr-warn span { font-size: 11.5px; color: var(--warning); font-weight: 650; line-height: 1.45; }

.ofr-actions { display: flex; align-items: center; gap: 12px; }
.ofr-save { flex: 1; border: 0; border-radius: 12px; background: linear-gradient(135deg, var(--primary-2), var(--primary));
  color: #fff; font-family: inherit; font-size: 14px; font-weight: 800; padding: 13px 0;
  display: flex; align-items: center; justify-content: center; gap: 10px; cursor: pointer;
  box-shadow: 0 10px 26px -8px rgba(6,122,111,.55); }
.ofr-save:disabled { opacity: .55; cursor: not-allowed; box-shadow: none; }
.ofr-save small { font-size: 12px; font-weight: 700; opacity: .85; }
.ofr-reset { border: 0; background: none; font-family: inherit; font-size: 11.5px; font-weight: 600;
  color: var(--muted); cursor: pointer; white-space: nowrap; padding: 0; }
.ofr-reset:disabled { opacity: .45; cursor: not-allowed; }
.ofr-note { font-size: 10.5px; color: var(--muted-2); line-height: 1.5; }
.ofr-note b { color: var(--muted); }

/* Buscador + tabla de clientes */
.ofr-search { display: flex; align-items: center; gap: 8px; }
.ofr-search-box { flex: 1; display: flex; align-items: center; gap: 8px; background: var(--panel);
  border: 1px solid var(--line); border-radius: 11px; padding: 8px 12px; }
.ofr-search-box:focus-within { border-color: var(--primary); box-shadow: var(--focus); }
.ofr-search-box input { flex: 1; min-width: 0; border: 0; background: transparent; font: inherit;
  font-size: 12.5px; color: var(--text); outline: none; }
.ofr-search-box input::placeholder { color: var(--muted-2); }
.ofr-search-meta { font-size: 11.5px; color: var(--muted-2); white-space: nowrap; }

.ofr-list { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); overflow: hidden; }
.ofr-strip { display: flex; align-items: center; gap: 14px; padding: 9px 14px; flex-wrap: wrap;
  border-bottom: 1px solid var(--line); font-size: 11px; color: var(--muted); }
.ofr-strip b { color: var(--text); font-weight: 800; }
.ofr-strip b.ok { color: var(--success); }
.ofr-strip hr { width: 1px; height: 12px; background: var(--line); border: 0; margin: 0; }
.ofr-strip .last { margin-left: auto; color: var(--muted-2); }

.ofr-table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
.ofr-table th { padding: 8px 14px; text-align: left; font-size: 9.5px; font-weight: 800;
  letter-spacing: .05em; color: var(--muted); background: var(--panel-2); border-bottom: 1px solid var(--line); }
.ofr-table th.r, .ofr-table td.r { text-align: right; }
.ofr-table td { padding: 8px 14px; border-bottom: 1px solid var(--panel-3); vertical-align: middle; }
.ofr-table tr.hasReward { background: var(--primary-bg); }
.ofr-name { font-weight: 650; color: var(--text); }
.ofr-name small { display: block; font-size: 10.5px; font-weight: 500; color: var(--muted-2); }
.ofr-doc { display: inline-block; min-width: 26px; text-align: center; font-size: 9.5px; font-weight: 800;
  color: var(--primary); background: var(--primary-bg); border: 1px solid var(--primary-border);
  border-radius: 6px; padding: 1px 6px; margin-right: 7px; }
.ofr-doc.ruc { color: var(--yape); background: var(--yape-bg); border-color: var(--yape-border); }
.ofr-doc.other { color: var(--text-2); background: var(--panel-3); border-color: var(--line); }
.ofr-docnum { font-family: ui-monospace, monospace; font-size: 12px; color: var(--text-2); }
.ofr-pts { font-size: 14px; font-weight: 800; font-variant-numeric: tabular-nums; }
.ofr-badge { display: inline-flex; align-items: center; gap: 6px; font-size: 10.5px; font-weight: 800;
  color: var(--success); background: var(--success-bg); border: 1px solid var(--success-border);
  border-radius: 99px; padding: 2px 10px; }
.ofr-badge i { font-style: normal; font-weight: 650; color: var(--muted); }
.ofr-falta { font-size: 11.5px; color: var(--muted); }
.ofr-falta b { color: var(--text); }
.ofr-falta span { color: var(--muted-2); }
.ofr-wa { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line);
  background: var(--panel); color: var(--text-2); border-radius: 8px; padding: 5px 11px;
  font-family: inherit; font-size: 11.5px; font-weight: 700; cursor: pointer; }
.ofr-wa.hi { border: 1.5px solid rgba(6,122,111,.35); background: var(--primary-bg); color: var(--primary); font-weight: 750; }
.ofr-wa:disabled { cursor: not-allowed; opacity: .8; }
.ofr-wa.off { border-style: dashed; background: var(--panel-2); color: var(--muted-2); font-weight: 650; }
.ofr-cell-act { display: flex; justify-content: flex-end; }
.ofr-foot { padding: 10px 16px; background: var(--panel-2); font-size: 11px; color: var(--muted); }
.ofr-empty { padding: 34px 16px; text-align: center; color: var(--muted-2); font-size: 12.5px; line-height: 1.6; }

.ofr-err { background: var(--panel); border: 1px solid var(--warning-border); border-radius: var(--radius);
  padding: 18px; display: flex; flex-direction: column; gap: 8px; box-shadow: var(--shadow-sm); }
.ofr-err strong { font-size: 13px; font-weight: 750; color: var(--warning); }
.ofr-err span { font-size: 12px; color: var(--muted); line-height: 1.5; }
.ofr-err button { align-self: flex-start; border: 1px solid var(--line); background: var(--panel);
  border-radius: 9px; padding: 7px 14px; font-family: inherit; font-size: 12px; font-weight: 700;
  color: var(--text-2); cursor: pointer; }
.ofr-skel { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  padding: 30px 18px; text-align: center; color: var(--muted-2); font-size: 12.5px; box-shadow: var(--shadow-sm); }

@media (max-width: 1080px) {
  .ofr { flex-direction: column; }
  .ofr-col-cfg { width: 100%; }
}
`;

const WA_ICON = (
  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
    <path d="M13.6 2.4A7.9 7.9 0 0 0 2.1 12.7L1 15l2.4-1A7.9 7.9 0 1 0 13.6 2.4z" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

const DEFAULT_RULE = { sol_per_point: 10, reward_points: 25, reward_discount: 5, enabled: true };

const num = (v) => {
  const n = Number(String(v ?? '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};

// La frase de la regla se lee mejor sin decimales de relleno («S/ 10», no
// «S/ 10.00»); en cualquier otro sitio manda money() del design system.
const soles = (v) => (Number.isInteger(Number(v)) ? `S/ ${Number(v)}` : money(v));

function docKind(document) {
  const d = String(document || '').replace(/\D+/g, '');
  if (d.length === 11) return { label: 'RUC', cls: 'ruc' };
  if (d.length === 8) return { label: 'DNI', cls: '' };
  return { label: 'DOC', cls: 'other' };
}

function fmtFecha(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/* ── Sección ⭐ Programa de puntos ─────────────────────────────────────────── */
function PuntosSection({ toast }) {
  const { dialog, dialogEl } = useDialog();

  // Configuración (la regla)
  const [cfgState, setCfgState] = useState('loading'); // loading | ready | error
  const [cfgError, setCfgError] = useState('');
  const [defaults, setDefaults] = useState(DEFAULT_RULE);
  const [saved, setSaved] = useState(null);            // última regla confirmada por el backend
  const [form, setForm] = useState({ sol_per_point: '', reward_points: '', reward_discount: '', enabled: true });
  const [saving, setSaving] = useState(false);

  // Clientes con puntos
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [rows, setRows] = useState(null);              // null = aún no cargó
  const [summary, setSummary] = useState(null);
  const [listState, setListState] = useState('loading'); // loading | ready | error
  const [listError, setListError] = useState('');
  const [waBusyId, setWaBusyId] = useState(null);
  const searchRef = useRef('');

  const applyConfig = useCallback((cfg) => {
    if (!cfg) return;
    const rule = {
      sol_per_point: cfg.sol_per_point ?? DEFAULT_RULE.sol_per_point,
      reward_points: cfg.reward_points ?? DEFAULT_RULE.reward_points,
      reward_discount: cfg.reward_discount ?? DEFAULT_RULE.reward_discount,
      enabled: cfg.enabled !== false,
    };
    setSaved(rule);
    setForm({
      sol_per_point: String(rule.sol_per_point),
      reward_points: String(rule.reward_points),
      reward_discount: String(rule.reward_discount),
      enabled: rule.enabled,
    });
    if (cfg.defaults && typeof cfg.defaults === 'object') {
      setDefaults({ ...DEFAULT_RULE, ...cfg.defaults });
    }
  }, []);

  const loadConfig = useCallback(async () => {
    setCfgState('loading');
    setCfgError('');
    try {
      const res = await apiFetch('/loyalty/config');
      applyConfig(res);
      setCfgState('ready');
    } catch (err) {
      setCfgError(err?.message || 'No se pudo cargar la configuración del programa.');
      setCfgState('error');
    }
  }, [applyConfig]);

  useEffect(() => { loadConfig(); }, [loadConfig]);

  // Buscador con retardo: no una petición por tecla.
  useEffect(() => {
    const t = setTimeout(() => setSearch(query.trim()), 300);
    return () => clearTimeout(t);
  }, [query]);

  const loadCustomers = useCallback(async (term) => {
    searchRef.current = term;
    setListState('loading');
    setListError('');
    try {
      const qs = new URLSearchParams({ limit: '50' });
      if (term) qs.set('search', term);
      const res = await apiFetch(`/loyalty/customers?${qs.toString()}`);
      if (searchRef.current !== term) return; // llegó tarde: ya hay otra búsqueda
      setRows(Array.isArray(res?.items) ? res.items : []);
      setSummary(res?.summary || null);
      setListState('ready');
    } catch (err) {
      if (searchRef.current !== term) return;
      setListError(err?.message || 'No se pudo cargar la lista de clientes con puntos.');
      setListState('error');
    }
  }, []);

  useEffect(() => { loadCustomers(search); }, [loadCustomers, search]);

  // ── Vista previa en vivo de la regla ──────────────────────────────────────
  const preview = useMemo(() => {
    const sol = num(form.sol_per_point);
    const pts = Math.round(num(form.reward_points));
    const desc = num(form.reward_discount);
    const gasto = sol > 0 && pts > 0 ? sol * pts : 0;
    const retorno = gasto > 0 ? (desc / gasto) * 100 : null;
    return { sol, pts, desc, gasto, retorno, valid: sol > 0 && pts > 0 && desc > 0 };
  }, [form.sol_per_point, form.reward_points, form.reward_discount]);

  const dirty = !!saved && (
    num(form.sol_per_point) !== num(saved.sol_per_point)
    || Math.round(num(form.reward_points)) !== Math.round(num(saved.reward_points))
    || num(form.reward_discount) !== num(saved.reward_discount)
    || !!form.enabled !== !!saved.enabled
  );

  const setField = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const guardar = async () => {
    if (saving) return;
    if (!preview.valid) {
      toast('Completa la regla: soles por punto, puntos para el premio y descuento deben ser mayores que cero.', 'warning');
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch('/loyalty/config', {
        method: 'PUT',
        body: JSON.stringify({
          sol_per_point: preview.sol,
          reward_points: preview.pts,
          reward_discount: preview.desc,
          enabled: !!form.enabled,
        }),
      });
      applyConfig(res);
      toast('✓ Regla guardada · el POS ya la usa');
      loadCustomers(searchRef.current); // los saldos se recalculan con la regla nueva
    } catch (err) {
      // 422 del backend: mensaje en español, se muestra tal cual.
      toast(err?.message || 'No se pudo guardar la regla.', 'warning');
    } finally {
      setSaving(false);
    }
  };

  const restaurar = async () => {
    const ok = await dialog.confirm({
      title: 'Volver a los valores por defecto',
      text: `La regla quedará en ${soles(defaults.sol_per_point)} = 1 punto · ${defaults.reward_points} puntos = ${soles(defaults.reward_discount)} de descuento. Todavía tendrás que guardar para aplicarla.`,
    });
    if (!ok) return;
    setForm((f) => ({
      ...f,
      sol_per_point: String(defaults.sol_per_point),
      reward_points: String(defaults.reward_points),
      reward_discount: String(defaults.reward_discount),
    }));
  };

  const enviarWa = async (row) => {
    if (waBusyId) return;
    setWaBusyId(row.id);
    try {
      const res = await apiFetch(`/loyalty/wa-link/${row.id}`);
      if (res?.url) window.open(res.url, '_blank', 'noopener');
      else toast('No se pudo armar el enlace de WhatsApp.', 'warning');
    } catch (err) {
      toast(err?.message || 'No se pudo armar el enlace de WhatsApp.', 'warning');
    } finally {
      setWaBusyId(null);
    }
  };

  const puntosCirculando = summary?.points_outstanding ?? null;
  // Cuánto valen esos puntos con la regla YA guardada (no con la que se edita).
  const valorCirculando = (saved && puntosCirculando != null && num(saved.reward_points) > 0)
    ? (puntosCirculando / num(saved.reward_points)) * num(saved.reward_discount)
    : null;

  const retornoAlto = preview.retorno != null && preview.retorno > 5;

  return (
    <div className="ofr">
      {dialogEl}

      {/* ── La regla ── */}
      <div className="ofr-col-cfg">
        <div className="ofr-context">
          <strong>La regla del programa</strong>
          <span>la define la botica</span>
        </div>

        {cfgState === 'loading' && <div className="ofr-skel">Cargando la configuración del programa…</div>}

        {cfgState === 'error' && (
          <div className="ofr-err">
            <strong>No se pudo cargar la configuración</strong>
            <span>{cfgError}</span>
            <button type="button" onClick={loadConfig}>Reintentar</button>
          </div>
        )}

        {cfgState === 'ready' && (
          <div className="ofr-card">
            <button
              type="button"
              className={`ofr-switch${form.enabled ? ' on' : ''}`}
              onClick={() => setField('enabled', !form.enabled)}
              aria-pressed={!!form.enabled}
            >
              <span className="ofr-switch-knob"><i /></span>
              <span className="ofr-switch-txt">
                <strong>{form.enabled ? 'Programa activo' : 'Programa apagado'}</strong>
                <span>Apagarlo oculta los puntos en el POS · no borra los saldos</span>
              </span>
            </button>

            <div className="ofr-nums">
              <div className="ofr-field">
                <span className="ofr-lab">SOLES POR PUNTO</span>
                <div className="ofr-input">
                  <i>S/</i>
                  <input
                    type="number" min="0.1" step="0.5" inputMode="decimal"
                    value={form.sol_per_point}
                    onChange={(e) => setField('sol_per_point', e.target.value)}
                    aria-label="Soles de compra que equivalen a un punto"
                  />
                </div>
                <span className="ofr-hint">de compra dan 1 punto</span>
              </div>
              <div className="ofr-field">
                <span className="ofr-lab">PUNTOS PARA PREMIO</span>
                <div className="ofr-input">
                  <input
                    type="number" min="1" step="1" inputMode="numeric"
                    value={form.reward_points}
                    onChange={(e) => setField('reward_points', e.target.value)}
                    aria-label="Puntos necesarios para el premio"
                  />
                </div>
                <span className="ofr-hint">se canjean de golpe</span>
              </div>
              <div className="ofr-field">
                <span className="ofr-lab">DESCUENTO S/</span>
                <div className="ofr-input key">
                  <i>S/</i>
                  <input
                    type="number" min="0.1" step="0.5" inputMode="decimal"
                    value={form.reward_discount}
                    onChange={(e) => setField('reward_discount', e.target.value)}
                    aria-label="Descuento del premio en soles"
                  />
                </div>
                <span className="ofr-hint">al llegar a la meta</span>
              </div>
            </div>

            {/* Vista previa EN VIVO: la regla en cristiano + su costo real */}
            <div className="ofr-prev" aria-live="polite">
              <span className="ofr-prev-lab">ASÍ QUEDA LA REGLA</span>
              {preview.valid ? (
                <>
                  <span className="ofr-prev-txt">
                    Cada <b>{soles(preview.sol)}</b> de compra = <b>1 punto</b> · a los{' '}
                    <b>{preview.pts} puntos</b>, <b className="hi">{soles(preview.desc)}</b> de descuento.
                  </span>
                  <div className="ofr-prev-foot">
                    <small>El cliente gasta <b>{soles(preview.gasto)}</b> para ganar <b>{soles(preview.desc)}</b></small>
                    <span className={`ofr-ret${retornoAlto ? ' warn' : ''}`}>
                      {preview.retorno.toFixed(1)}% de retorno
                    </span>
                  </div>
                </>
              ) : (
                <span className="ofr-prev-txt">
                  Escribe los tres valores y aquí verás la regla y cuánto le cuesta a la botica.
                </span>
              )}
            </div>

            {retornoAlto && (
              <div className="ofr-warn">
                <span aria-hidden="true">⚠️</span>
                <span>
                  Sobre 5% de retorno el premio se come el margen de la botica: estás devolviendo{' '}
                  {money(preview.desc)} por cada {money(preview.gasto)} de compra.
                </span>
              </div>
            )}

            {!form.enabled && (
              <span className="ofr-note">
                Con el programa apagado el POS deja de mostrar puntos y de ofrecer canjes. Los saldos se
                conservan y vuelven a aparecer al encenderlo.
              </span>
            )}

            <div className="ofr-actions">
              <button type="button" className="ofr-save" onClick={guardar} disabled={saving || !preview.valid || !dirty}>
                {saving ? 'Guardando…' : (dirty ? 'Guardar la regla' : 'Regla guardada')}
                {preview.valid && (
                  <small>{soles(preview.sol)} = 1 pt · {preview.pts} pts = {soles(preview.desc)}</small>
                )}
              </button>
              <button type="button" className="ofr-reset" onClick={restaurar} disabled={saving}>
                valores por defecto
              </button>
            </div>

            <span className="ofr-note">
              Cambiar la regla <b>no reescribe el pasado</b>: los puntos se derivan de las ventas no
              anuladas, así que el saldo de cada cliente se recalcula con la regla vigente.
            </span>
          </div>
        )}
      </div>

      {/* ── Clientes con puntos ── */}
      <div className="ofr-col-list">
        <div className="ofr-search">
          <div className="ofr-search-box">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="6.8" cy="6.8" r="4.2" stroke="currentColor" strokeWidth="1.5" opacity=".55" />
              <path d="M10 10l4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" opacity=".55" />
            </svg>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Buscar cliente por nombre o documento…"
              aria-label="Buscar cliente con puntos"
            />
          </div>
          <span className="ofr-search-meta">
            {listState === 'ready' && rows ? `${rows.length} en lista` : 'clientes con puntos'}
          </span>
        </div>

        <div className="ofr-list">
          <div className="ofr-strip">
            <span><b>{summary?.customers_with_points ?? '—'}</b> clientes con puntos</span>
            <hr />
            <span><b className="ok">{summary?.with_reward ?? '—'}</b> con premio disponible</span>
            <hr />
            <span><b>{puntosCirculando ?? '—'}</b> puntos en circulación</span>
            {valorCirculando != null && valorCirculando > 0 && (
              <span className="last">equivalen a <b>{money(valorCirculando)}</b> de descuento por canjear</span>
            )}
          </div>

          {listState === 'loading' && (
            <div className="ofr-empty">Cargando clientes con puntos…</div>
          )}

          {listState === 'error' && (
            <div className="ofr-empty">
              {listError}
              <br />
              <button type="button" className="ofr-wa" style={{ marginTop: 12 }} onClick={() => loadCustomers(search)}>
                Reintentar
              </button>
            </div>
          )}

          {listState === 'ready' && rows && rows.length === 0 && (
            <div className="ofr-empty">
              {search
                ? <>Ningún cliente con puntos coincide con «{search}».</>
                : <>Todavía nadie acumula puntos.<br />Se suman solos al identificar al cliente en el POS.</>}
            </div>
          )}

          {listState === 'ready' && rows && rows.length > 0 && (
            <table className="ofr-table">
              <thead>
                <tr>
                  <th>CLIENTE</th>
                  <th>DOCUMENTO</th>
                  <th className="r">PUNTOS</th>
                  <th>ESTADO</th>
                  <th className="r">COMPRAS</th>
                  <th aria-label="Acciones" />
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const dk = docKind(row.document);
                  const conPremio = !!row.reward_available;
                  const canjes = Number(row.rewards_available || 0);
                  const falta = row.next_reward || null;
                  const tieneCelular = String(row.phone || '').replace(/\D+/g, '').length >= 9;
                  const ultima = fmtFecha(row.last_sale_at);
                  return (
                    <tr key={row.id} className={conPremio ? 'hasReward' : ''}>
                      <td>
                        <span className="ofr-name">
                          {row.name || 'Cliente sin nombre'}
                          {ultima && <small>últ. compra {ultima}</small>}
                        </span>
                      </td>
                      <td>
                        {row.document
                          ? (<><span className={`ofr-doc ${dk.cls}`}>{dk.label}</span><span className="ofr-docnum">{row.document}</span></>)
                          : <span className="ofr-falta"><span>sin documento</span></span>}
                      </td>
                      <td className="r"><b className="ofr-pts">{row.points ?? 0}</b></td>
                      <td>
                        {conPremio ? (
                          <span className="ofr-badge">
                            ⭐ {money(Number(falta?.discount ?? saved?.reward_discount ?? 0) * Math.max(1, canjes || 1))} disponible
                            {canjes > 1 && <i>({canjes} canjes)</i>}
                          </span>
                        ) : falta && falta.points_needed != null ? (
                          <span className="ofr-falta">
                            le faltan <b>{falta.points_needed}</b> pts
                            {saved && num(saved.sol_per_point) > 0 && (
                              <span> · {money(falta.points_needed * num(saved.sol_per_point))} de compra</span>
                            )}
                          </span>
                        ) : (
                          <span className="ofr-falta"><span>—</span></span>
                        )}
                      </td>
                      <td className="r">
                        <b style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
                          {money(row.total_spent || 0)}
                        </b>
                      </td>
                      <td>
                        <div className="ofr-cell-act">
                          {tieneCelular ? (
                            <button
                              type="button"
                              className={`ofr-wa${conPremio ? ' hi' : ''}`}
                              onClick={() => enviarWa(row)}
                              disabled={waBusyId === row.id}
                              title="Enviar su saldo de puntos por WhatsApp"
                            >
                              {waBusyId === row.id ? '…' : <>{WA_ICON} WhatsApp</>}
                            </button>
                          ) : (
                            <span className="ofr-wa off" title="Sin celular en la ficha del cliente">sin celular</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          <div className="ofr-foot">
            El saldo se <b>deriva de las ventas</b> no anuladas — no hay que cargarlo a mano. El canje se
            hace en el POS al identificar al cliente; aquí solo se configura la regla y se avisa.
          </div>
        </div>
      </div>
    </div>
  );
}

/* ── Contenedor: los dos tipos de oferta ──────────────────────────────────── */
export function MicroOfertasView(props) {
  const { toast = () => {} } = props;
  const [tab, setTab] = useState(() => {
    try {
      const saved = localStorage.getItem(TAB_KEY);
      return saved === 'puntos' ? 'puntos' : 'combos';
    } catch { return 'combos'; }
  });

  const cambiar = (next) => {
    setTab(next);
    try { localStorage.setItem(TAB_KEY, next); } catch { /* sin storage: solo esta sesión */ }
  };

  return (
    <div>
      <style>{CSS}</style>

      <div className="ofr-head">
        <div className="ofr-seg" role="tablist" aria-label="Tipo de oferta">
          <button
            type="button" role="tab" aria-selected={tab === 'combos'}
            className={tab === 'combos' ? 'on' : ''}
            onClick={() => cambiar('combos')}
          >
            🎁 Combos y promociones
          </button>
          <button
            type="button" role="tab" aria-selected={tab === 'puntos'}
            className={tab === 'puntos' ? 'on' : ''}
            onClick={() => cambiar('puntos')}
          >
            ⭐ Programa de puntos
          </button>
        </div>
        <span className="ofr-head-hint">
          El combo baja el precio <b>hoy</b>; el punto hace <b>volver</b> al cliente. Se acumulan sin pisarse.
        </span>
      </div>

      {tab === 'combos'
        ? <MicroCombosView {...props} />
        : <PuntosSection toast={toast} />}
    </div>
  );
}
