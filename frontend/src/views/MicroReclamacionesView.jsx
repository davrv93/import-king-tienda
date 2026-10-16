import React, { useCallback, useEffect, useMemo, useState } from 'react';
import * as Shared from '../core/shared.jsx';
import { qrSvg } from '../core/impresion.js';
import { MICRO_TENANT_SLUG } from '../core/microSlug.js';
import { brandTheme } from '../core/branding.js';

const { apiFetch, money, useDialog } = Shared;

/* ════════════════════════════════════════════════════════════════════════════
 * Libro de Reclamaciones digital (Indecopi) — fiel a Reclamaciones.dc.html.
 *
 * Esta vista es la BANDEJA del boticario. El formulario que llena el cliente
 * es PÚBLICO y vive fuera de la sesión (GET/POST /public/reclamaciones[/{slug}]);
 * acá se genera el enlace/QR para pegarlo en el mostrador, se leen los
 * reclamos recibidos y se registra la respuesta.
 *
 * SOBRE EL PLAZO. El reglamento del Libro de Reclamaciones fija hoy 15 días
 * hábiles no prorrogables para responder. El sistema lo trae por defecto y lo
 * deja EDITABLE por empresa: si la norma cambia, la botica lo ajusta sin
 * esperar un despliegue. El contador cuenta lunes a viernes y NO descuenta
 * feriados —no existe esa tabla en el sistema e inventarla sería peor—, así
 * que va adelantado respecto del cómputo legal: avisa antes, nunca después.
 * Ambas cosas están dichas en la UI, no escondidas en el código.
 *
 * El QR usa el generador propio del repo (qrSvg en core/shared.jsx, el mismo
 * del ticket térmico): no hace falta instalar ninguna librería.
 * ══════════════════════════════════════════════════════════════════════════ */

const TABS = [
  { id: 'pendiente',  label: 'Pendientes' },
  { id: 'respondido', label: 'Respondidos' },
  { id: '',           label: 'Todos' },
];

const CSS = `
/* La operación manda: la lista se queda con el ancho útil y el material de
   mostrador (QR, plazo, notas legales) se va a un rail de 296px que se
   consulta una vez y se deja de mirar. En pantalla angosta el rail cae
   DEBAJO, nunca encima: nadie entra aquí a mirar un QR. */
.rec { display: grid; grid-template-columns: minmax(0, 1fr) 296px; gap: 16px; align-items: start; }
.rec-main { min-width: 0; display: flex; flex-direction: column; gap: 14px; }
.rec-rail { display: flex; flex-direction: column; gap: 12px; }

/* Indicadores: cuatro tarjetas del MISMO peso. Solo se tiñen cuando hay algo
   que atender; en cero la cifra va apagada y el borde queda neutro. */
.rec-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.rec-kpi { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); padding: 12px 14px; display: flex; flex-direction: column; gap: 1px; }
.rec-kpi .lab { font-size: 10px; font-weight: 800; letter-spacing: .6px; color: var(--muted); }
.rec-kpi b { font-size: 24px; font-weight: 800; line-height: 1.15; font-variant-numeric: tabular-nums; }
.rec-kpi small { font-size: 10.5px; color: var(--muted-2); }
.rec-kpi.cero b { color: var(--muted-2); }
.rec-kpi.warn { border-color: rgba(194,120,10,.30); }
.rec-kpi.warn .lab, .rec-kpi.warn b, .rec-kpi.warn small { color: #c2780a; }
.rec-kpi.bad { border-color: rgba(179,18,46,.30); }
.rec-kpi.bad .lab, .rec-kpi.bad b, .rec-kpi.bad small { color: #b3122e; }

/* Rail: QR de mostrador y plazo */
.rec-side { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); padding: 14px; display: flex; flex-direction: column; gap: 11px; }
.rec-qr-top { display: flex; align-items: flex-start; gap: 11px; }
.rec-qr-img { width: 74px; height: 74px; flex-shrink: 0; background: #fff; border: 1px solid var(--line);
  border-radius: 10px; padding: 5px; box-sizing: border-box; display: grid; place-items: center; }
.rec-qr-img svg { width: 100%; height: 100%; display: block; }
.rec-qr-txt { min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.rec-qr-txt b { font-size: 12.5px; font-weight: 750; }
.rec-qr-txt span { font-size: 10.5px; color: var(--muted); line-height: 1.45; }
.rec-qr-url { border: 1px solid var(--line); border-radius: var(--radius-sm); background: var(--panel-2);
  padding: 6px 10px; font-size: 10.5px; font-weight: 600; color: var(--primary);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rec-qr-btns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 7px; }
.rec-qr-btns button { justify-content: center; padding: 7px 0; font-size: 11.5px; }
.rec-btn-p { display: inline-flex; align-items: center; gap: 5px; border: 0; border-radius: var(--radius-sm);
  background: var(--primary); color: #fff; font-family: inherit; font-size: 12px; font-weight: 700;
  padding: 7px 14px; cursor: pointer; }
.rec-btn-p:disabled, .rec-btn-s:disabled { opacity: .45; cursor: not-allowed; }
.rec-btn-s { display: inline-flex; align-items: center; gap: 5px; border: 1.5px solid var(--line);
  border-radius: var(--radius-sm); background: var(--panel); color: var(--text-2); font-family: inherit;
  font-size: 12px; font-weight: 600; padding: 6px 14px; cursor: pointer; }
.rec-btn-s svg { stroke: var(--muted); }
.rec-btn-s:hover:not(:disabled) { border-color: var(--primary); color: var(--primary); }
.rec-btn-s:hover:not(:disabled) svg { stroke: var(--primary); }

.rec-plz { gap: 8px; }
.rec-plz-hd { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
.rec-plz-hd .lab { font-size: 10px; font-weight: 800; letter-spacing: .6px; color: var(--muted); }
.rec-plz-hd button { border: 0; background: none; padding: 0; font-family: inherit; font-size: 11.5px;
  font-weight: 700; color: var(--primary); cursor: pointer; }
.rec-plz-n { display: flex; align-items: baseline; gap: 7px; }
.rec-plz-n b { font-size: 21px; font-weight: 800; font-variant-numeric: tabular-nums; }
.rec-plz-n span { font-size: 12.5px; font-weight: 650; color: var(--text-2); }
.rec-plz p { margin: 0; font-size: 10.5px; color: var(--muted); line-height: 1.5; }
.rec-plz p.dim { color: var(--muted-2); }
.rec-plz hr { border: 0; height: 1px; background: var(--line); margin: 2px 0; width: 100%; }

/* Listado: filtros y filas en UNA sola tarjeta */
.rec-card { background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius);
  box-shadow: var(--shadow-sm); overflow: hidden; display: flex; flex-direction: column; }
.rec-head { padding: 11px 14px; border-bottom: 1px solid var(--line); display: flex; align-items: center;
  gap: 10px; flex-wrap: wrap; }
.rec-seg { display: flex; background: var(--panel-2); border: 1px solid var(--line);
  border-radius: var(--radius-sm); padding: 2px; }
.rec-seg button { border: 0; background: none; padding: 5px 13px; border-radius: 7px; font-family: inherit;
  font-size: 12px; font-weight: 600; color: var(--muted); cursor: pointer; }
.rec-seg button.on { background: var(--panel); color: var(--primary); font-weight: 700;
  box-shadow: 0 1px 3px rgba(15,23,42,.08); }
.rec-find { flex: 1 1 190px; min-width: 0; display: flex; align-items: center; gap: 7px;
  border: 1px solid var(--line); border-radius: var(--radius-sm); background: var(--panel-2); padding: 6px 11px; }
.rec-find:focus-within { border-color: var(--primary); }
.rec-find svg { flex-shrink: 0; stroke: var(--muted-2); }
.rec-find input { flex: 1; min-width: 0; border: 0; background: none; font: inherit; font-size: 12px;
  color: var(--text); outline: none; padding: 0; }
.rec-find input::placeholder { color: var(--muted-2); }

.rec-bar2 { padding: 9px 14px; border-bottom: 1px solid var(--line); background: var(--panel-2);
  display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.rec-bar2 .lab { font-size: 10px; font-weight: 800; letter-spacing: .5px; color: var(--muted); }
.rec-bar2-sp { flex: 1; }
.rec-chips { display: flex; gap: 5px; }
.rec-chip { padding: 4px 11px; border-radius: 999px; border: 1px solid var(--line); background: var(--panel);
  font-family: inherit; font-size: 11.5px; font-weight: 600; color: var(--text-2); cursor: pointer; }
.rec-chip.on { border: 1.5px solid var(--primary); background: var(--primary-bg); color: var(--primary);
  font-weight: 700; }
.rec-range { display: flex; align-items: center; gap: 6px; margin-left: 2px; }
.rec-range .sep { font-size: 11.5px; color: var(--muted-2); }
.rec-dt { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--line);
  border-radius: var(--radius-sm); background: var(--panel); padding: 4px 10px; }
.rec-dt:focus-within { border-color: var(--primary); }
.rec-dt svg { flex-shrink: 0; stroke: var(--muted-2); }
.rec-dt input { width: 108px; border: 0; background: none; padding: 0; font: inherit; font-size: 11.5px;
  font-weight: 600; color: var(--text); outline: none; font-variant-numeric: tabular-nums; }
.rec-exp { display: flex; align-items: center; gap: 6px; }
.rec-exp .k { font-size: 10.5px; color: var(--muted-2); }
.rec-xbtn { display: inline-flex; align-items: center; gap: 5px; border: 1.5px solid var(--line);
  border-radius: var(--radius-sm); background: var(--panel); padding: 5px 11px; font-family: inherit;
  font-size: 12px; font-weight: 600; color: var(--text-2); cursor: pointer; }
.rec-xbtn:hover:not(:disabled) { border-color: var(--primary); }
.rec-xbtn:disabled { opacity: .45; cursor: not-allowed; }
.rec-xbtn.xls svg { stroke: #047857; }
.rec-xbtn.pdf svg { stroke: #b3122e; }
.rec-xbtn:disabled svg { stroke: var(--muted-2); }

.rec-row { padding: 13px 14px; border-bottom: 1px solid var(--line); display: flex; align-items: flex-start;
  gap: 13px; }
.rec-row:last-child { border-bottom: 0; }
.rec-row.urgente { border-left: 3px solid #c2780a; background: rgba(194,120,10,.03); }
.rec-row.vencido { border-left: 3px solid #b3122e; background: rgba(179,18,46,.04); }
.rec-row.done { opacity: .62; }
.rec-num { width: 92px; flex-shrink: 0; display: flex; flex-direction: column; gap: 5px; }
.rec-num b { font-size: 12px; font-weight: 800; font-variant-numeric: tabular-nums; }
.rec-kind { font-size: 9.5px; font-weight: 800; letter-spacing: .4px; border-radius: 5px; padding: 2px 6px;
  align-self: flex-start; }
.rec-kind.reclamo { color: #b3122e; background: rgba(179,18,46,.08); border: 1px solid rgba(179,18,46,.2); }
.rec-kind.queja { color: #6d28d9; background: rgba(109,40,217,.08); border: 1px solid rgba(109,40,217,.2); }
.rec-body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.rec-who { font-size: 12.5px; font-weight: 700; }
.rec-meta { font-size: 11px; color: var(--muted); }
.rec-txt { font-size: 11.5px; color: var(--text-2); line-height: 1.5; }
.rec-plazo { width: 122px; flex-shrink: 0; display: flex; flex-direction: column; gap: 4px; align-items: flex-end; }
.rec-plazo.ok { flex-direction: row; align-items: center; justify-content: flex-end; }
.rec-plazo .big { font-size: 11.5px; font-weight: 750; color: var(--text-2); }
.rec-plazo .big.warn { color: #c2780a; font-weight: 800; }
.rec-plazo .big.bad { color: #b3122e; font-weight: 800; }
.rec-plazo small { font-size: 10.5px; color: var(--muted-2); }
.rec-bar { width: 100%; height: 4px; border-radius: 999px; background: var(--panel-3); overflow: hidden; display: block; }
.rec-bar i { display: block; height: 100%; background: var(--primary); }
.rec-bar i.warn { background: #c2780a; }
.rec-bar i.bad { background: #b3122e; }
.rec-done { font-size: 10.5px; font-weight: 750; color: var(--success, #047857); background: rgba(4,120,87,.09);
  border: 1px solid rgba(4,120,87,.22); border-radius: 999px; padding: 3px 10px; white-space: nowrap; }
.rec-done.tarde { color: #c2780a; background: rgba(194,120,10,.08); border-color: rgba(194,120,10,.22); }

/* Vacío que explica en vez de disculparse: dice qué hacer y deja el
   siguiente paso ahí mismo. */
.rec-empty { padding: 44px 24px; display: flex; flex-direction: column; align-items: center; gap: 9px; }
.rec-empty > svg { stroke: var(--line-strong); }
.rec-empty b { font-size: 13.5px; font-weight: 750; }
.rec-empty p { margin: 0; max-width: 380px; text-align: center; font-size: 11.5px; color: var(--muted);
  line-height: 1.55; }
.rec-empty button { margin-top: 3px; padding: 7px 14px; }
.rec-loading { padding: 34px 16px; text-align: center; font-size: 12px; color: var(--muted); }

/* Detalle */
.rec-det { display: flex; flex-direction: column; gap: 12px; }
.rec-det-grid { display: grid; grid-template-columns: 128px 1fr; gap: 7px 12px; }
.rec-det-grid dt { font-size: 11.5px; color: var(--muted); }
.rec-det-grid dd { margin: 0; font-size: 12.5px; font-weight: 650; color: var(--text); word-break: break-word; }
.rec-det-block { background: var(--panel-2); border: 1px solid var(--line); border-radius: 10px;
  padding: 11px 13px; font-size: 12.5px; line-height: 1.6; white-space: pre-line; }
.rec-det textarea { width: 100%; box-sizing: border-box; border: 1.5px solid var(--line-strong);
  border-radius: 10px; padding: 10px 12px; background: var(--panel-2); font: inherit; font-size: 13px;
  color: var(--text); outline: none; resize: vertical; min-height: 110px; }
.rec-det textarea:focus { border-color: var(--primary); box-shadow: var(--focus); }
.rec-chk { display: flex; align-items: center; gap: 8px; font-size: 12px; color: var(--text-2); }

/* El rail cae DEBAJO de la lista, no encima: la operación primero. */
@media (max-width: 1180px) {
  .rec { grid-template-columns: minmax(0, 1fr); }
  .rec-rail { flex-direction: row; flex-wrap: wrap; align-items: flex-start; }
  .rec-rail > * { flex: 1 1 280px; }
}
@media (max-width: 900px) {
  .rec-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rec-rail { flex-direction: column; }
  .rec-row { flex-wrap: wrap; }
  .rec-plazo { width: 100%; align-items: flex-start; }
  .rec-plazo.ok { justify-content: flex-start; }
  .rec-num { width: 100%; flex-direction: row; align-items: center; }
}
`;

/* ── Iconografía en línea (SVG, nunca emoji). El color lo pone el CSS. ── */
const svgBase = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2,
  strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' };

const IcoBuscar = (
  <svg {...svgBase} width="14" height="14">
    <circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" />
  </svg>
);
const IcoFecha = (
  <svg {...svgBase} width="13" height="13">
    <rect x="3" y="5" width="18" height="16" rx="2" /><path d="M3 10h18M8 3v4M16 3v4" />
  </svg>
);
const IcoExcel = (
  <svg {...svgBase} width="13" height="13">
    <path d="M14 3H6a2 2 0 00-2 2v14a2 2 0 002 2h12a2 2 0 002-2V9z" />
    <path d="M14 3v6h6" /><path d="M9 13l6 5M15 13l-6 5" />
  </svg>
);
const IcoPdf = (
  <svg {...svgBase} width="13" height="13">
    <path d="M14 3H6a2 2 0 00-2 2v14a2 2 0 002 2h12a2 2 0 002-2V9z" />
    <path d="M14 3v6h6" /><path d="M8 17v-4h1.6a1.4 1.4 0 010 2.8H8" />
  </svg>
);
const IcoImprimir = (
  <svg {...svgBase} width="13" height="13">
    <path d="M6 9V3h12v6M6 18H4v-6h16v6h-2" /><rect x="8" y="15" width="8" height="6" />
  </svg>
);
const IcoCopiar = (
  <svg {...svgBase} width="13" height="13">
    <rect x="9" y="9" width="12" height="12" rx="2" />
    <path d="M5 15H4a2 2 0 01-2-2V4a2 2 0 012-2h9a2 2 0 012 2v1" />
  </svg>
);
const IcoLibro = (
  <svg {...svgBase} width="34" height="34" strokeWidth="1.5">
    <path d="M4 19.5A2.5 2.5 0 016.5 17H20" />
    <path d="M6.5 2H20v20H6.5A2.5 2.5 0 014 19.5v-15A2.5 2.5 0 016.5 2z" />
    <path d="M9 7h7M9 11h5" />
  </svg>
);

/* ── Atajos de periodo ─────────────────────────────────────────────────────
 * Calculan el rango y lo dejan en el MISMO estado desde/hasta que usan los
 * dos campos de fecha: el atajo no es un filtro paralelo, es una forma rápida
 * de escribir el rango. Por eso se marca activo el que coincide con lo que
 * hay puesto, aunque se haya tecleado a mano. */
const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function atajosPeriodo(hoy = new Date()) {
  const y = hoy.getFullYear();
  const m = hoy.getMonth();
  return [
    { id: 'mes',  label: 'Este mes', desde: isoLocal(new Date(y, m, 1)), hasta: isoLocal(new Date(y, m + 1, 0)) },
    { id: 'anio', label: 'Este año', desde: `${y}-01-01`, hasta: `${y}-12-31` },
    { id: 'todo', label: 'Todo',     desde: '', hasta: '' },
  ];
}

function fmtFecha(ts) {
  if (!ts) return '';
  const d = new Date(String(ts).replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleDateString('es-PE', { day: '2-digit', month: 'short', year: 'numeric' });
}

/**
 * Enlace público completo (el del QR del mostrador). El origen y el base los
 * sabe el navegador.
 *
 * OJO con el hash: `#/reclamo` es el FORMULARIO del cliente; `#/reclamaciones`
 * es la BANDEJA del boticario. El QR apuntaba a la bandeja, así que un cajero
 * con la sesión abierta que escaneara el cartel se veía su propia bandeja en
 * vez del formulario que iba a mostrarle al cliente.
 */
function publicUrl(slug) {
  try {
    const base = (import.meta.env && import.meta.env.BASE_URL) || '/';
    const normBase = base.endsWith('/') ? base : `${base}/`;
    // Instancia con subdominio propio (boticalima.pjgfactsalud.com.pe): el
    // dominio YA identifica a la botica, así que el enlace es la dirección a
    // secas. Meterle un slug haría el cartel más largo y más fácil de teclear
    // mal, y el servidor resuelve igual por dominio.
    if (normBase === '/') return `${window.location.origin}/#/reclamo`;
    // Pod micro (/micro/<slug>/): ahí el slug SÍ hace falta, porque una sola
    // aplicación atiende a muchas boticas.
    if (!slug) return '';
    return `${window.location.origin}${normBase}${slug}/#/reclamo`;
  } catch {
    return slug ? `/${slug}/#/reclamo` : '';
  }
}

export function MicroReclamacionesView({ toast = () => {} }) {
  const { dialog, dialogEl } = useDialog();

  const [data, setData] = useState({ items: [], summary: {}, config: {} });
  const [tab, setTab] = useState('pendiente');
  const [search, setSearch] = useState('');
  // Rango de fechas del reporte. Vacío = todo el libro; es el estado con el
  // que abre, porque lo normal al entrar es querer ver lo pendiente, no un mes.
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  const [loading, setLoading] = useState(true);
  const [cfg, setCfg] = useState(null);
  const [detalle, setDetalle] = useState(null);
  const [respuesta, setRespuesta] = useState('');
  const [avisar, setAvisar] = useState(true);
  const [saving, setSaving] = useState(false);

  // Un solo sitio arma el filtro: la lista, el Excel y el PDF tienen que
  // mirar exactamente lo mismo. Si cada uno lo armara por su cuenta, un día
  // el Excel diría otra cosa que la pantalla y nadie sabría a cuál creerle.
  const filtro = useCallback((status = tab, q = search) => {
    const qs = new URLSearchParams();
    if (status) qs.set('status', status);
    if (q.trim()) qs.set('search', q.trim());
    if (desde) qs.set('desde', desde);
    if (hasta) qs.set('hasta', hasta);
    return qs;
  }, [tab, search, desde, hasta]);

  const load = useCallback(async (status = tab, q = search) => {
    const qs = filtro(status, q);
    const res = await apiFetch(`/reclamaciones${qs.toString() ? `?${qs}` : ''}`);
    setData(res && Array.isArray(res.items) ? res : { items: [], summary: {}, config: {} });
  }, [tab, search, filtro]);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [, c] = await Promise.all([
          load(tab, search),
          apiFetch('/reclamaciones/config').catch(() => null),
        ]);
        if (alive && c) setCfg(c);
      } catch (err) {
        if (alive) toast(err.message || 'No se pudieron cargar los reclamos.', 'warning');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, desde, hasta]);

  const buscar = async (q) => {
    setSearch(q);
    try { await load(tab, q); } catch { /* el toast del load inicial ya avisó */ }
  };

  // ── Exportaciones ─────────────────────────────────────────────────────────
  // El Excel lo arma el servidor (misma técnica que el resto del sistema) y el
  // PDF sale de una ventana imprimible: el navegador ya sabe imprimir a PDF y
  // así el boticario elige guardar o mandar a la impresora, sin instalar nada.
  const marcaBandeja = useMemo(() => brandTheme(cfg?.company?.accent_color), [cfg]);

  const exportarExcel = async () => {
    try {
      const qs = filtro();
      const nombre = `libro_reclamaciones_${desde || 'inicio'}_${hasta || 'hoy'}.xls`;
      await Shared.downloadApiFile(`/reclamaciones/export${qs.toString() ? `?${qs}` : ''}`, nombre);
    } catch (e) {
      toast(e?.message || 'No se pudo exportar a Excel.', 'warning');
    }
  };

  const esc = (x) => String(x ?? '').replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));
  const fecha = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('/') : '');

  // El plazo se redacta igual que en la lista: el PDF no puede decir una cosa
  // distinta de lo que el boticario tiene a la vista.
  const plazoTexto = (r) => {
    if (r.status === 'respondido') return r.level === 'respondido_tarde' ? 'Respondido tarde' : 'Respondido';
    const n = Math.abs(r.days_left ?? 0);
    return (r.days_left ?? 0) < 0
      ? `Vencido hace ${n} día${n === 1 ? '' : 's'}`
      : `Quedan ${n} día${n === 1 ? '' : 's'}`;
  };

  /** Cabecera con la marca del establecimiento, común a los dos PDF. */
  const cabeceraPdf = (subtitulo) => {
    const co = cfg?.company || {};
    const logo = co.logo_data ? `<img class="logo" src="${co.logo_data}" alt="">` : '';
    return `<div class="hd">
      ${logo}
      <div class="hd-txt">
        <div class="k">LIBRO DE RECLAMACIONES</div>
        <div class="n">${esc(co.name || '')}</div>
        <div class="r">${co.ruc ? `RUC ${esc(co.ruc)}` : ''}${co.ruc && co.address ? ' · ' : ''}${esc(co.address || '')}</div>
      </div>
    </div>
    <div class="sub">${esc(subtitulo)}</div>`;
  };

  const estilosPdf = () => `
    @page { margin: 14mm; }
    * { box-sizing: border-box; }
    body { font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; color: #0f172a;
      margin: 0; font-size: 12px; }
    .hd { display: flex; align-items: center; gap: 14px; background: ${marcaBandeja.accent};
      color: ${marcaBandeja.onAccent}; padding: 14px 16px; border-radius: 10px;
      border: ${marcaBandeja.needsEdge ? '1px solid #dde4ec' : '0'}; }
    .hd .logo { width: 48px; height: 48px; object-fit: contain; background: #fff; border-radius: 9px;
      padding: 4px; flex-shrink: 0; }
    .hd .k { font-size: 9px; font-weight: 800; letter-spacing: .8px; opacity: .78; }
    .hd .n { font-size: 15px; font-weight: 800; }
    .hd .r { font-size: 10px; opacity: .85; }
    .sub { margin: 10px 0 14px; font-size: 11px; color: #475569; }
    table { width: 100%; border-collapse: collapse; }
    th { text-align: left; font-size: 9.5px; text-transform: uppercase; letter-spacing: .4px;
      color: #64748b; border-bottom: 1.5px solid #cbd5e1; padding: 6px 5px; }
    td { font-size: 10.5px; padding: 6px 5px; border-bottom: 1px solid #eef2f6; vertical-align: top; }
    tr { page-break-inside: avoid; }
    .num { font-variant-numeric: tabular-nums; white-space: nowrap; }
    .tag { font-size: 9px; font-weight: 800; padding: 1px 5px; border-radius: 4px;
      border: 1px solid #cbd5e1; white-space: nowrap; }
    dl { display: grid; grid-template-columns: 150px 1fr; gap: 5px 12px; margin: 0 0 14px; }
    dt { font-size: 10px; color: #64748b; }
    dd { margin: 0; font-size: 11px; font-weight: 600; }
    .blk { background: #f4f7fa; border: 1px solid #e2e8f0; border-radius: 8px; padding: 9px 11px;
      font-size: 11px; line-height: 1.55; white-space: pre-wrap; margin-bottom: 12px; }
    h2 { font-size: 11px; text-transform: uppercase; letter-spacing: .5px; color: ${marcaBandeja.ink};
      margin: 14px 0 6px; }
    .pie { margin-top: 16px; font-size: 9.5px; color: #64748b; line-height: 1.5;
      border-top: 1px solid #e2e8f0; padding-top: 8px; }
  `;

  const abrirPdf = (titulo, cuerpo) => {
    const w = window.open('', '_blank');
    if (!w) { toast('El navegador bloqueó la ventana. Permite las ventanas emergentes.', 'warning'); return; }
    w.document.write(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8">
      <title>${esc(titulo)}</title><style>${estilosPdf()}</style></head><body>${cuerpo}
      <script>window.onload=function(){setTimeout(function(){window.print();},250);};<\/script>
      </body></html>`);
    w.document.close();
  };

  /** PDF del listado tal como está filtrado en pantalla. */
  const exportarPdfListado = () => {
    const items = data.items || [];
    if (!items.length) { toast('No hay hojas que exportar con este filtro.', 'warning'); return; }
    const periodo = desde || hasta
      ? `Del ${fecha(desde) || 'inicio'} al ${fecha(hasta) || 'hoy'}`
      : 'Todo el libro';
    const filas = items.map(r => `<tr>
      <td class="num">${esc(r.number)}</td>
      <td class="num">${fecha(r.created_at)}</td>
      <td><span class="tag">${esc(r.kind_label || '')}</span></td>
      <td>${esc(r.consumer_name)}<br><span style="color:#64748b;font-size:9.5px;">${esc(r.consumer_doc || '')}</span></td>
      <td>${esc(r.item_description || r.item_type || '')}</td>
      <td>${esc((r.detail || '').slice(0, 220))}</td>
      <td class="num">${esc(plazoTexto(r))}</td>
    </tr>`).join('');
    abrirPdf(`Libro de Reclamaciones — ${periodo}`, `
      ${cabeceraPdf(`${periodo} · ${items.length} hoja(s) · Generado el ${new Date().toLocaleDateString('es-PE')}`)}
      <table><thead><tr>
        <th>N.° de hoja</th><th>Fecha</th><th>Tipo</th><th>Consumidor</th>
        <th>Bien contratado</th><th>Detalle</th><th>Estado</th>
      </tr></thead><tbody>${filas}</tbody></table>
      <div class="pie">Documento generado desde el Libro de Reclamaciones digital del establecimiento.
      Conforme al Código de Protección y Defensa del Consumidor (Ley 29571).</div>`);
  };

  /** PDF de UNA hoja con todo su hilo: lo presentado y lo respondido. */
  const exportarPdfHoja = (r) => {
    if (!r) return;
    const fila = (t, v) => (String(v ?? '').trim() === '' ? '' : `<dt>${esc(t)}</dt><dd>${esc(v)}</dd>`);
    abrirPdf(`${r.kind_label} N.° ${r.number}`, `
      ${cabeceraPdf(`${esc(r.kind_label)} N.° ${esc(r.number)} · Presentado el ${fecha(r.created_at)}`)}
      <h2>Identificación del consumidor</h2>
      <dl>
        ${fila('Nombre', r.consumer_name)}
        ${fila('Documento', r.consumer_doc)}
        ${fila('Teléfono', r.consumer_phone)}
        ${fila('Correo', r.consumer_email)}
        ${fila('Dirección', r.consumer_address)}
        ${r.is_minor ? fila('Menor de edad', 'Sí') : ''}
        ${fila('Apoderado', r.guardian_name)}
      </dl>
      <h2>Bien contratado</h2>
      <dl>
        ${fila('Tipo', r.item_type)}
        ${fila('Descripción', r.item_description)}
        ${r.claimed_amount != null ? fila('Monto reclamado', `S/ ${Number(r.claimed_amount).toFixed(2)}`) : ''}
        ${fila('Comprobante', r.document_ref)}
      </dl>
      <h2>Detalle de la ${esc(String(r.kind_label || '').toLowerCase())}</h2>
      <div class="blk">${esc(r.detail || '')}</div>
      ${r.request ? `<h2>Pedido del consumidor</h2><div class="blk">${esc(r.request)}</div>` : ''}
      <h2>Respuesta del establecimiento</h2>
      ${r.response
        ? `<div class="blk">${esc(r.response)}</div>
           <dl>${fila('Respondido el', r.responded_at ? `${fecha(r.responded_at)}` : '')}
               ${fila('Registrado por', r.responded_by_name)}</dl>`
        : `<div class="blk" style="color:#b45309;">Pendiente de respuesta al ${new Date().toLocaleDateString('es-PE')}.</div>`}
      <div class="pie">Conforme al Código de Protección y Defensa del Consumidor (Ley 29571).
      La formulación del reclamo no impide acudir a otras vías de solución de controversias
      ni es requisito previo para denunciar ante el Indecopi.</div>`);
  };

  const url = useMemo(() => publicUrl(cfg?.slug), [cfg]);
  const qr = useMemo(() => (url ? qrSvg(url, 200) : ''), [url]);

  const copiar = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      toast('Enlace copiado.', 'success');
    } catch {
      await dialog.alert({ icon: '🔗', title: 'Copia el enlace a mano', text: url });
    }
  };

  /** Aviso imprimible para el mostrador: QR grande + texto de la norma. */
  const imprimir = () => {
    if (!url) return;
    const nombre = cfg?.company?.name || '';
    const ruc = cfg?.company?.ruc || '';
    const win = window.open('', '_blank');
    if (!win) {
      toast('Tu navegador bloqueó la ventana de impresión.', 'warning');
      return;
    }
    win.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8">
<title>Libro de Reclamaciones — ${Shared.htmlEscape(nombre)}</title>
<style>
  @page { margin: 14mm; }
  body { margin:0; font-family: Arial, Helvetica, sans-serif; color:#0f172a; text-align:center; }
  .w { max-width: 150mm; margin: 0 auto; }
  h1 { font-size: 26px; margin: 0 0 4px; letter-spacing: .5px; }
  h2 { font-size: 16px; margin: 0 0 18px; font-weight: normal; color:#475569; }
  .qr { width: 62mm; height: 62mm; margin: 0 auto 14px; }
  .qr svg { width: 100%; height: 100%; }
  .url { font-size: 12px; color:#067a6f; word-break: break-all; margin-bottom: 16px; }
  p { font-size: 12px; line-height: 1.6; color:#475569; margin: 0 0 8px; }
  .box { border: 2px solid #067a6f; border-radius: 10px; padding: 16px; }
</style></head><body><div class="w"><div class="box">
<h1>LIBRO DE RECLAMACIONES</h1>
<h2>${nombre}${ruc ? ` · RUC ${ruc}` : ''}</h2>
<div class="qr">${qr}</div>
<div class="url">${url}</div>
<p><b>Escanea el código con la cámara de tu celular</b> y registra tu reclamo o queja.</p>
<p>Conforme al Código de Protección y Defensa del Consumidor (Ley 29571).
Este establecimiento cuenta con Libro de Reclamaciones. La formulación del reclamo
no impide acudir a otras vías de solución de controversias ni es requisito previo
para denunciar ante el Indecopi.</p>
</div></div></body></html>`);
    win.document.close();
    win.focus();
    setTimeout(() => { try { win.print(); } catch { /* el usuario imprime a mano */ } }, 350);
  };

  const cambiarPlazo = async () => {
    const val = await dialog.prompt({
      title: 'Plazo de respuesta',
      label: 'Días hábiles',
      type: 'number',
      text: cfg?.legal_note || '',
      hint: cfg?.business_days_note || '',
      defaultValue: String(cfg?.deadline_days ?? 15),
    });
    if (val === null) return;
    const n = parseInt(val, 10);
    if (!Number.isFinite(n)) { toast('Escribe un número de días.', 'warning'); return; }
    try {
      const res = await apiFetch('/reclamaciones/config', {
        method: 'PUT',
        body: JSON.stringify({ deadline_days: n }),
      });
      setCfg(res);
      await load();
      toast(`Plazo fijado en ${res.deadline_days} días hábiles.`, 'success');
    } catch (err) {
      toast(err.message || 'No se pudo guardar el plazo.', 'warning');
    }
  };

  const abrir = async (row) => {
    try {
      const full = await apiFetch(`/reclamaciones/${row.id}`);
      setDetalle(full);
      setRespuesta(full.response || '');
      setAvisar(!!full.consumer_email);
    } catch (err) {
      toast(err.message || 'No se pudo abrir el reclamo.', 'warning');
    }
  };

  const responder = async () => {
    if (!detalle) return;
    if (!respuesta.trim()) { toast('Escribe la respuesta para el consumidor.', 'warning'); return; }

    setSaving(true);
    try {
      const res = await apiFetch(`/reclamaciones/${detalle.id}/respond`, {
        method: 'POST',
        body: JSON.stringify({ response: respuesta.trim(), notify: avisar }),
      });
      setDetalle(null);
      await load();
      if (avisar && !res.notified && detalle.consumer_email) {
        await dialog.alert({
          icon: '⚠️',
          title: 'La respuesta quedó guardada, pero el correo no salió',
          text: res.notify_error || 'No se pudo enviar el aviso al consumidor. Comunícate con él por otro medio.',
        });
      } else {
        toast(res.notified ? 'Respuesta registrada y enviada al consumidor.' : 'Respuesta registrada.', 'success');
      }
    } catch (err) {
      toast(err.message || 'No se pudo guardar la respuesta.', 'warning');
    } finally {
      setSaving(false);
    }
  };

  const s = data.summary || {};
  const plazo = data.config?.deadline_days || cfg?.deadline_days || 15;
  const hayItems = (data.items || []).length > 0;

  // El atajo activo se deduce del rango puesto, no de un estado aparte: así
  // «Todo» sigue marcado al entrar (desde/hasta vacíos) y se desmarca solo si
  // alguien teclea fechas a mano.
  const atajos = useMemo(() => atajosPeriodo(), []);

  return (
    <div>
      <style>{CSS}</style>
      {dialogEl}

      <div className="rec">

        {/* ══════════ Columna operativa ══════════ */}
        <div className="rec-main">

          {/* Indicadores: mismo peso los cuatro; el color aparece solo cuando
              hay algo que atender. */}
          <div className="rec-kpis">
            <div className={`rec-kpi${(s.pendientes ?? 0) === 0 ? ' cero' : ''}`}>
              <span className="lab">PENDIENTES</span>
              <b>{s.pendientes ?? 0}</b>
              <small>sin respuesta</small>
            </div>
            <div className={`rec-kpi${(s.por_vencer ?? 0) > 0 ? ' warn' : ' cero'}`}>
              <span className="lab">POR VENCER</span>
              <b>{s.por_vencer ?? 0}</b>
              <small>quedan {data.config?.warn_days_left ?? 3} días o menos</small>
            </div>
            <div className={`rec-kpi${(s.vencidos ?? 0) > 0 ? ' bad' : ' cero'}`}>
              <span className="lab">VENCIDOS</span>
              <b>{s.vencidos ?? 0}</b>
              <small>fuera de plazo</small>
            </div>
            <div className={`rec-kpi${(s.respondidos ?? 0) === 0 ? ' cero' : ''}`}>
              <span className="lab">RESPONDIDOS</span>
              <b>{s.respondidos ?? 0}</b>
              <small>de {s.total ?? 0} en total</small>
            </div>
          </div>

          {/* ── Tarjeta única: filtros + lista ── */}
          <div className="rec-card">

            {/* Fila 1: estado + búsqueda, en una sola línea. */}
            <div className="rec-head">
              <div className="rec-seg">
                {TABS.map(t => (
                  <button
                    key={t.id || 'todos'}
                    type="button"
                    className={tab === t.id ? 'on' : ''}
                    onClick={() => setTab(t.id)}
                  >{t.label}</button>
                ))}
              </div>
              <label className="rec-find">
                {IcoBuscar}
                <input
                  placeholder="Buscar por número, nombre o DNI…"
                  value={search}
                  onChange={e => buscar(e.target.value)}
                  aria-label="Buscar por número, nombre o DNI"
                />
              </label>
            </div>

            {/* Fila 2: el periodo en UNA línea con atajos, y las exportaciones
                al extremo. Dos campos de fecha apilados a todo el ancho
                ocupaban más alto que tres reclamos juntos. */}
            <div className="rec-bar2">
              <span className="lab">PERIODO</span>

              <div className="rec-chips">
                {atajos.map(a => (
                  <button
                    key={a.id}
                    type="button"
                    className={`rec-chip${desde === a.desde && hasta === a.hasta ? ' on' : ''}`}
                    onClick={() => { setDesde(a.desde); setHasta(a.hasta); }}
                  >{a.label}</button>
                ))}
              </div>

              <div className="rec-range">
                <span className="rec-dt">
                  {IcoFecha}
                  <input type="date" value={desde} max={hasta || undefined}
                    onChange={e => setDesde(e.target.value)} aria-label="Desde" />
                </span>
                <span className="sep">–</span>
                <span className="rec-dt">
                  {IcoFecha}
                  <input type="date" value={hasta} min={desde || undefined}
                    onChange={e => setHasta(e.target.value)} aria-label="Hasta" />
                </span>
              </div>

              <span className="rec-bar2-sp" />

              <div className="rec-exp">
                <span className="k">Exportar</span>
                <button type="button" className="rec-xbtn xls" disabled={!hayItems} onClick={exportarExcel}
                  title="Descargar en Excel el libro con este filtro">{IcoExcel}Excel</button>
                <button type="button" className="rec-xbtn pdf" disabled={!hayItems} onClick={exportarPdfListado}
                  title="PDF del listado con este filtro">{IcoPdf}PDF</button>
              </div>
            </div>

            {/* ── Filas del libro ── */}
            {loading && !hayItems ? (
              <div className="rec-loading">Cargando…</div>
            ) : !hayItems ? (
              <div className="rec-empty">
                {IcoLibro}
                <b>Ningún reclamo pendiente</b>
                <p>
                  Cuando un cliente escanee el código del mostrador, su hoja aparecerá aquí con el
                  plazo corriendo.
                </p>
                <button type="button" className="rec-btn-s" disabled={!url} onClick={imprimir}>
                  {IcoImprimir}Imprimir el aviso del mostrador
                </button>
              </div>
            ) : data.items.map(r => {
              const done = r.status === 'respondido';
              const pct = Math.max(0, Math.min(100, Math.round((r.elapsed_business_days / Math.max(1, r.deadline_days)) * 100)));
              const cls = r.level === 'vencido' ? 'vencido' : (r.level === 'por_vencer' ? 'urgente' : '');
              const tipo = r.item_type === 'servicio' ? 'Servicio' : 'Producto';
              const ficha = [
                r.consumer_doc,
                r.item_description ? `${tipo}: ${r.item_description}` : tipo,
                r.claimed_amount != null ? money(r.claimed_amount) : '',
                r.document_ref,
              ].filter(Boolean).join(' · ');
              const extracto = r.detail
                ? `${String(r.detail).slice(0, 110)}${String(r.detail).length > 110 ? '…' : ''}`
                : '';
              return (
                <div className={`rec-row ${done ? 'done' : cls}`} key={r.id}>
                  <div className="rec-num">
                    <b>{r.number}</b>
                    <span className={`rec-kind ${r.kind}`}>{r.kind_label}</span>
                  </div>
                  <div className="rec-body">
                    <span className="rec-who">{r.consumer_name}</span>
                    <span className="rec-meta">{ficha}</span>
                    {extracto && <span className="rec-txt">{extracto}</span>}
                  </div>
                  <div className={`rec-plazo${done ? ' ok' : ''}`}>
                    {done ? (
                      <span className={`rec-done${r.level === 'respondido_tarde' ? ' tarde' : ''}`}>
                        {r.level === 'respondido_tarde' ? '✓ Respondido tarde' : '✓ Respondido'}
                      </span>
                    ) : (
                      <>
                        <span className={`big${r.level === 'vencido' ? ' bad' : (r.level === 'por_vencer' ? ' warn' : '')}`}>
                          {r.days_left < 0
                            ? `Vencido hace ${Math.abs(r.days_left)} día${Math.abs(r.days_left) === 1 ? '' : 's'}`
                            : `Quedan ${r.days_left} día${r.days_left === 1 ? '' : 's'}`}
                        </span>
                        <small>
                          {r.elapsed_business_days === 0
                            ? 'recibido hoy'
                            : `día ${r.elapsed_business_days} de ${r.deadline_days}`}
                        </small>
                        <span className="rec-bar">
                          <i
                            className={r.level === 'vencido' ? 'bad' : (r.level === 'por_vencer' ? 'warn' : '')}
                            style={{ width: `${pct}%` }}
                          />
                        </span>
                      </>
                    )}
                  </div>
                  <button
                    type="button"
                    className={r.level === 'por_vencer' || r.level === 'vencido' ? 'rec-btn-p' : 'rec-btn-s'}
                    onClick={() => abrir(r)}
                  >{done ? 'Ver hoja' : 'Responder'}</button>
                </div>
              );
            })}
          </div>
        </div>

        {/* ══════════ Rail: material de mostrador y ajustes ══════════
            El QR y el plazo se consultan una vez y se dejan de mirar: salen
            del camino de la operación diaria sin esconderse, y le devuelven a
            la lista la mitad superior de la pantalla. */}
        <div className="rec-rail">

          <div className="rec-side">
            <div className="rec-qr-top">
              {qr
                ? <div className="rec-qr-img" dangerouslySetInnerHTML={{ __html: qr }} />
                : <div className="rec-qr-img" style={{ fontSize: 10, color: 'var(--muted)', textAlign: 'center', padding: 6 }}>Sin enlace</div>}
              <div className="rec-qr-txt">
                <b>Pégalo en el mostrador</b>
                <span>El cliente lo escanea y llena el formulario en su celular. Sin app, sin cuenta.</span>
              </div>
            </div>

            {url
              ? <div className="rec-qr-url" title={url}>{url}</div>
              : <div className="rec-qr-url" style={{ color: 'var(--muted)', whiteSpace: 'normal' }}>
                  Esta botica no tiene alias público configurado; pide que se le asigne uno.
                </div>}

            <div className="rec-qr-btns">
              <button type="button" className="rec-btn-p" disabled={!url} onClick={imprimir}>
                {IcoImprimir}Imprimir
              </button>
              <button type="button" className="rec-btn-s" disabled={!url} onClick={copiar}>
                {IcoCopiar}Copiar
              </button>
            </div>
          </div>

          <div className="rec-side rec-plz">
            <div className="rec-plz-hd">
              <span className="lab">PLAZO DE RESPUESTA</span>
              <button type="button" onClick={cambiarPlazo}>Cambiar</button>
            </div>
            <div className="rec-plz-n">
              <b>{plazo}</b>
              <span>días hábiles</span>
            </div>
            <p>
              {cfg?.legal_note || 'No prorrogables. El reglamento del Indecopi fija hoy este plazo; el sistema lo trae por defecto y lo deja editable por si la norma cambia.'}
            </p>
            <hr />
            <p className="dim">
              {cfg?.business_days_note || 'Los días se cuentan de lunes a viernes y los feriados no se descuentan: el contador avisa antes, nunca después.'}
            </p>
          </div>
        </div>
      </div>

      {/* ── Detalle y respuesta ── */}
      <Shared.Modal
        open={!!detalle}
        title={detalle ? `${detalle.kind_label} N.° ${detalle.number}` : ''}
        width="md"
        onClose={() => setDetalle(null)}
        footer={
          <>
            <Shared.Button onClick={() => setDetalle(null)}>Cerrar</Shared.Button>
            <Shared.Button onClick={() => exportarPdfHoja(detalle)}
              title="PDF de esta hoja con todo el hilo del caso">PDF de la hoja</Shared.Button>
            <Shared.Button variant="primary" disabled={saving} onClick={responder}>
              {saving ? 'Guardando…' : (detalle?.status === 'respondido' ? 'Actualizar respuesta' : 'Registrar respuesta')}
            </Shared.Button>
          </>
        }
      >
        {detalle && (
          <div className="rec-det">
            <dl className="rec-det-grid">
              <dt>Consumidor</dt><dd>{detalle.consumer_name}</dd>
              {detalle.consumer_doc && (<><dt>Documento</dt><dd>{detalle.consumer_doc}</dd></>)}
              {detalle.consumer_address && (<><dt>Domicilio</dt><dd>{detalle.consumer_address}</dd></>)}
              {detalle.consumer_phone && (<><dt>Teléfono</dt><dd>{detalle.consumer_phone}</dd></>)}
              {detalle.consumer_email && (<><dt>Correo</dt><dd>{detalle.consumer_email}</dd></>)}
              {detalle.is_minor && (
                <><dt>Apoderado</dt><dd>
                  {[detalle.guardian_name, detalle.guardian_doc, detalle.guardian_phone].filter(Boolean).join(' · ')}
                </dd></>
              )}
              <dt>Bien contratado</dt>
              <dd>
                {detalle.item_type === 'servicio' ? 'Servicio' : 'Producto'}
                {detalle.item_description ? `: ${detalle.item_description}` : ''}
              </dd>
              {detalle.claimed_amount != null && (<><dt>Monto reclamado</dt><dd>{money(detalle.claimed_amount)}</dd></>)}
              {detalle.document_ref && (<><dt>Comprobante</dt><dd>{detalle.document_ref}</dd></>)}
              <dt>Registrado</dt>
              <dd>
                {fmtFecha(detalle.created_at)}
                {' · '}
                {detalle.status === 'respondido'
                  ? `respondido el ${fmtFecha(detalle.responded_at)}${detalle.responded_by_name ? ` por ${detalle.responded_by_name}` : ''}`
                  : (detalle.days_left < 0
                      ? `vencido hace ${Math.abs(detalle.days_left)} día(s) hábiles`
                      : `quedan ${detalle.days_left} día(s) hábiles`)}
              </dd>
            </dl>

            <div>
              <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.5px', color: 'var(--muted)' }}>DETALLE</span>
              <div className="rec-det-block" style={{ marginTop: 6 }}>{detalle.detail}</div>
            </div>

            {detalle.request && (
              <div>
                <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.5px', color: 'var(--muted)' }}>PEDIDO DEL CONSUMIDOR</span>
                <div className="rec-det-block" style={{ marginTop: 6 }}>{detalle.request}</div>
              </div>
            )}

            <div>
              <span style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.5px', color: 'var(--muted)' }}>TU RESPUESTA</span>
              <textarea
                style={{ marginTop: 6 }}
                value={respuesta}
                placeholder="Explica qué se hizo o qué se ofrece. El consumidor recibirá este texto tal cual."
                onChange={e => setRespuesta(e.target.value)}
              />
            </div>

            <label className="rec-chk">
              <input
                type="checkbox"
                checked={avisar}
                disabled={!detalle.consumer_email}
                onChange={e => setAvisar(e.target.checked)}
              />
              {detalle.consumer_email
                ? <span>Enviar la respuesta por correo a {detalle.consumer_email}</span>
                : <span>El consumidor no dejó correo; comunícate por teléfono.</span>}
            </label>

            {detalle.notify_error && (
              <span style={{ fontSize: 11.5, color: '#b45309', lineHeight: 1.5 }}>
                Al registrarse, alguna copia no se pudo enviar: {detalle.notify_error}
              </span>
            )}
          </div>
        )}
      </Shared.Modal>
    </div>
  );
}

/* ════════════════════════════════════════════════════════════════════════════
 * PublicReclamacionesView — lo que ve el CLIENTE en su celular.
 *
 * PÚBLICA: sin sesión, sin token, sin cuenta. La empresa se resuelve por el
 * slug de la URL (mismo criterio que /public/company), así que esta vista se
 * cablea en la rama PRE-LOGIN del orquestador, no dentro del layout con
 * sidebar. Si se monta detrás del login, el cliente no podría llegar nunca.
 * ══════════════════════════════════════════════════════════════════════════ */

const PUB_CSS = `
.rpb { min-height: 100%; background: var(--bg, #f2f6f9); padding: 0 0 40px; }
.rpb-wrap { max-width: 440px; margin: 0 auto; background: var(--panel, #fff); min-height: 100vh;
  display: flex; flex-direction: column; }
/* La cabecera se pinta con el color de la empresa. --marca/--marca-2 y
   --sobre-marca los calcula brandTheme() y los inyecta la vista: el color lo
   elige el cliente y puede ser blanco puro, asi que el texto NO puede ir
   fijo en blanco. --borde-marca solo aparece cuando el color es tan claro
   que la cabecera se confundiria con el papel. */
.rpb-hd { background: linear-gradient(135deg, var(--marca-2, #0e9384), var(--marca, #067a6f));
  padding: 20px 20px 18px; display: flex; align-items: center; gap: 14px;
  border-bottom: var(--borde-marca, 0) solid var(--line, #dde4ec); }
.rpb-hd-txt { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.rpb-logo { width: 54px; height: 54px; flex-shrink: 0; border-radius: 12px; background: #fff;
  border: 1px solid rgba(0,0,0,.08); padding: 5px; box-sizing: border-box;
  display: grid; place-items: center; overflow: hidden; }
.rpb-logo img { max-width: 100%; max-height: 100%; object-fit: contain; display: block; }
.rpb-hd .k { font-size: 10.5px; font-weight: 800; letter-spacing: .6px;
  color: var(--sobre-marca, #fff); opacity: .75; }
.rpb-hd .n { font-size: 17px; font-weight: 800; color: var(--sobre-marca, #fff);
  overflow: hidden; text-overflow: ellipsis; }
.rpb-hd .r { font-size: 11px; color: var(--sobre-marca, #fff); opacity: .85; line-height: 1.45; }
.rpb-legal { padding: 12px 20px; background: var(--panel-2, #f4f7fa); border-bottom: 1px solid var(--line, #eef2f6);
  font-size: 10.5px; color: var(--text-2, #475569); line-height: 1.55; }
.rpb-body { padding: 18px 20px; display: flex; flex-direction: column; gap: 16px; }
.rpb-f { display: flex; flex-direction: column; gap: 7px; }
.rpb-lab { font-size: 10.5px; font-weight: 800; letter-spacing: .4px; color: var(--muted, #64748b); }
.rpb-f input, .rpb-f select, .rpb-f textarea { width: 100%; box-sizing: border-box;
  border: 1.5px solid var(--line-strong, #b4c1cf); border-radius: 10px; padding: 10px 12px;
  background: var(--panel-2, #f4f7fa); font: inherit; font-size: 13px; font-weight: 600;
  color: var(--text, #0f172a); outline: none; }
.rpb-f textarea { resize: vertical; min-height: 78px; font-weight: 500; line-height: 1.55; }
.rpb-f input:focus, .rpb-f select:focus, .rpb-f textarea:focus { border-color: var(--marca, #067a6f); }
.rpb-f input::placeholder, .rpb-f textarea::placeholder { color: var(--muted-2, #94a3b8); font-weight: 400; }
.rpb-row { display: flex; gap: 8px; }
.rpb-pick { display: flex; gap: 8px; }
.rpb-pick button { flex: 1; text-align: left; border: 1px solid var(--line, #dde4ec); border-radius: 11px;
  padding: 10px 11px; background: var(--panel, #fff); font-family: inherit; cursor: pointer;
  display: flex; flex-direction: column; gap: 2px; }
.rpb-pick button.on { border: 1.5px solid var(--marca-tinta, #067a6f); background: var(--marca-suave, rgba(6,122,111,.07)); }
.rpb-pick b { font-size: 12px; font-weight: 800; color: var(--text-2, #334155); }
.rpb-pick button.on b { color: var(--marca-tinta, #067a6f); }
.rpb-pick small { font-size: 10px; color: var(--text-2, #475569); line-height: 1.4; }
.rpb-pick.flat button { flex-direction: row; justify-content: center; padding: 9px 0; }
.rpb-chk { display: flex; align-items: center; gap: 8px; font-size: 11.5px; color: var(--text-2, #475569); padding-top: 2px; }
.rpb-go { border: var(--borde-marca, 0) solid var(--line, #dde4ec); border-radius: 12px;
  background: linear-gradient(135deg, var(--marca-2, #0e9384), var(--marca, #067a6f));
  color: var(--sobre-marca, #fff); font-family: inherit; font-size: 14px; font-weight: 800;
  padding: 14px 0; cursor: pointer; }
.rpb-go:disabled { opacity: .55; cursor: not-allowed; box-shadow: none; }
.rpb-note { font-size: 10.5px; color: var(--muted, #64748b); text-align: center; line-height: 1.5; }
.rpb-err { background: rgba(179,18,46,.06); border: 1px solid rgba(179,18,46,.25); border-radius: 10px;
  padding: 10px 13px; font-size: 12px; color: #b3122e; line-height: 1.5; }
.rpb-ok { padding: 40px 24px; text-align: center; display: flex; flex-direction: column; gap: 12px; align-items: center; }
.rpb-ok .ic { width: 58px; height: 58px; border-radius: 99px; background: rgba(4,120,87,.09);
  border: 1px solid rgba(4,120,87,.22); display: grid; place-items: center; font-size: 26px; }
.rpb-ok .num { font-size: 22px; font-weight: 800; color: var(--marca-tinta, #067a6f); font-variant-numeric: tabular-nums; }
.rpb-state { padding: 60px 24px; text-align: center; font-size: 13px; color: var(--muted, #64748b); line-height: 1.6; }
`;

const EMPTY_FORM = {
  kind: 'reclamo',
  consumer_name: '', consumer_doc_type: 'DNI', consumer_doc: '',
  consumer_address: '', consumer_phone: '', consumer_email: '',
  is_minor: false, guardian_name: '', guardian_doc: '', guardian_phone: '',
  item_type: 'producto', item_description: '', claimed_amount: '', document_ref: '',
  detail: '', request: '',
};

export function PublicReclamacionesView({ slug: slugProp }) {
  const slug = slugProp || MICRO_TENANT_SLUG || '';

  // Sin slug NO es un error: en las instancias con subdominio propio la empresa
  // la resuelve el servidor por el dominio. El slug solo hace falta en el pod
  // micro, donde una sola aplicación atiende a muchas boticas.
  const endpoint = slug
    ? `/public/reclamaciones/${encodeURIComponent(slug)}`
    : '/public/reclamaciones';

  const [meta, setMeta] = useState(null);
  const [loading, setLoading] = useState(true);
  const [fatal, setFatal] = useState('');
  const [form, setForm] = useState({ ...EMPTY_FORM });
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(null);

  const set = (k, v) => setForm(prev => ({ ...prev, [k]: v }));

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await apiFetch(endpoint);
        if (alive) setMeta(res);
      } catch (err) {
        if (alive) setFatal(err.message || 'No pudimos abrir el libro de reclamaciones de este establecimiento.');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, [endpoint]);

  const enviar = async () => {
    setError('');
    if (!form.consumer_name.trim()) { setError('Escribe tu nombre completo.'); return; }
    if (!form.detail.trim()) { setError('Cuéntanos qué pasó.'); return; }
    if (form.is_minor && !form.guardian_name.trim()) {
      setError('Si el consumidor es menor de edad, indica el nombre del padre, madre o apoderado.');
      return;
    }

    const payload = { ...form };
    payload.claimed_amount = String(form.claimed_amount).trim() === '' ? null : Number(form.claimed_amount);
    if (payload.claimed_amount !== null && !Number.isFinite(payload.claimed_amount)) {
      setError('El monto reclamado debe ser un número.');
      return;
    }

    setSending(true);
    try {
      const res = await apiFetch(endpoint, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setDone(res);
    } catch (err) {
      setError(err.message || 'No pudimos registrar tu reclamo. Inténtalo otra vez.');
    } finally {
      setSending(false);
    }
  };

  if (loading) {
    return (<div className="rpb"><style>{PUB_CSS}</style><div className="rpb-wrap"><div className="rpb-state">Cargando…</div></div></div>);
  }
  if (fatal || !meta) {
    return (
      <div className="rpb"><style>{PUB_CSS}</style><div className="rpb-wrap">
        <div className="rpb-state">{fatal || 'No encontramos este establecimiento.'}</div>
      </div></div>
    );
  }

  const co = meta.company || {};

  // Marca de la empresa. El color viene de Configuración y puede ser
  // cualquiera —Botica Lima lo tiene en blanco puro—, así que brandTheme()
  // deriva un texto que SÍ se lea encima y una tinta legible sobre el papel.
  const marca = brandTheme(co.accent_color);
  const varsMarca = {
    '--marca': marca.accent,
    '--marca-2': marca.accentDeep,
    '--marca-tinta': marca.ink,
    '--marca-suave': marca.soft,
    '--sobre-marca': marca.onAccent,
    '--borde-marca': marca.needsEdge ? '1px' : '0',
  };

  // Cabecera con el logo del establecimiento. Si la empresa no cargó ninguno
  // no se deja un hueco ni un ícono genérico: simplemente no va.
  const cabecera = (
    <div className="rpb-hd">
      {co.logo_data ? (
        <span className="rpb-logo"><img src={co.logo_data} alt={co.name || 'Logo'} /></span>
      ) : null}
      <span className="rpb-hd-txt">
        <span className="k">LIBRO DE RECLAMACIONES</span>
        <span className="n">{co.name}</span>
        <span className="r">
          {co.ruc ? `RUC ${co.ruc}` : ''}{co.ruc && co.address ? ' · ' : ''}{co.address || ''}
        </span>
      </span>
    </div>
  );

  if (done) {
    return (
      <div className="rpb" style={varsMarca}><style>{PUB_CSS}</style><div className="rpb-wrap">
        {cabecera}
        <div className="rpb-ok">
          <span className="ic">✓</span>
          <span style={{ fontSize: 15, fontWeight: 800 }}>Tu {String(done.kind_label || '').toLowerCase()} quedó registrado</span>
          <span className="num">Hoja N.° {done.number}</span>
          <span className="rpb-note">
            {done.notified?.consumer
              ? 'Te enviamos una copia a tu correo. Guárdala: es tu constancia.'
              : 'Anota o toma captura de este número: es tu constancia.'}
          </span>
          <span className="rpb-note">
            El establecimiento debe darte respuesta en un plazo de <b>{done.deadline_days} días hábiles</b>.
            Este registro no impide acudir a otras vías de solución de controversias ni denunciar ante el Indecopi.
          </span>
        </div>
      </div></div>
    );
  }

  return (
    <div className="rpb" style={varsMarca}>
      <style>{PUB_CSS}</style>
      <div className="rpb-wrap">

        {cabecera}

        <div className="rpb-legal">{meta.legal_note}</div>

        <div className="rpb-body">

          <div className="rpb-f">
            <span className="rpb-lab">1 · TIPO DE REGISTRO</span>
            <div className="rpb-pick">
              {(meta.kinds || []).map(k => (
                <button
                  key={k.value}
                  type="button"
                  className={form.kind === k.value ? 'on' : ''}
                  onClick={() => set('kind', k.value)}
                >
                  <b>{k.label}</b>
                  <small>{k.hint}</small>
                </button>
              ))}
            </div>
          </div>

          <div className="rpb-f">
            <span className="rpb-lab">2 · TUS DATOS</span>
            <input
              placeholder="Nombre y apellidos"
              value={form.consumer_name}
              onChange={e => set('consumer_name', e.target.value)}
            />
            <div className="rpb-row">
              <select
                style={{ width: 92, flexShrink: 0 }}
                value={form.consumer_doc_type}
                onChange={e => set('consumer_doc_type', e.target.value)}
              >
                {(meta.doc_types || ['DNI']).map(d => <option key={d} value={d}>{d}</option>)}
              </select>
              <input
                placeholder="Número de documento"
                value={form.consumer_doc}
                onChange={e => set('consumer_doc', e.target.value)}
              />
            </div>
            <input
              placeholder="Domicilio"
              value={form.consumer_address}
              onChange={e => set('consumer_address', e.target.value)}
            />
            <div className="rpb-row">
              <input
                placeholder="Teléfono"
                inputMode="tel"
                value={form.consumer_phone}
                onChange={e => set('consumer_phone', e.target.value)}
              />
              <input
                placeholder="Correo"
                type="email"
                inputMode="email"
                value={form.consumer_email}
                onChange={e => set('consumer_email', e.target.value)}
              />
            </div>
            <label className="rpb-chk">
              <input
                type="checkbox"
                checked={form.is_minor}
                onChange={e => set('is_minor', e.target.checked)}
              />
              Soy menor de edad
            </label>
            {form.is_minor && (
              <>
                <input
                  placeholder="Nombre del padre, madre o apoderado"
                  value={form.guardian_name}
                  onChange={e => set('guardian_name', e.target.value)}
                />
                <div className="rpb-row">
                  <input
                    placeholder="Documento del apoderado"
                    value={form.guardian_doc}
                    onChange={e => set('guardian_doc', e.target.value)}
                  />
                  <input
                    placeholder="Teléfono del apoderado"
                    inputMode="tel"
                    value={form.guardian_phone}
                    onChange={e => set('guardian_phone', e.target.value)}
                  />
                </div>
              </>
            )}
          </div>

          <div className="rpb-f">
            <span className="rpb-lab">3 · ¿QUÉ COMPRASTE?</span>
            <div className="rpb-pick flat">
              {(meta.item_types || ['producto', 'servicio']).map(t => (
                <button
                  key={t}
                  type="button"
                  className={form.item_type === t ? 'on' : ''}
                  onClick={() => set('item_type', t)}
                ><b>{t === 'servicio' ? 'Servicio' : 'Producto'}</b></button>
              ))}
            </div>
            <input
              placeholder={form.item_type === 'servicio' ? 'Qué servicio recibiste' : 'Qué producto compraste'}
              value={form.item_description}
              onChange={e => set('item_description', e.target.value)}
            />
            <div className="rpb-row">
              <input
                placeholder="Monto S/"
                inputMode="decimal"
                value={form.claimed_amount}
                onChange={e => set('claimed_amount', e.target.value)}
              />
              <input
                placeholder="N.° de boleta"
                value={form.document_ref}
                onChange={e => set('document_ref', e.target.value)}
              />
            </div>
          </div>

          <div className="rpb-f">
            <span className="rpb-lab">4 · CUÉNTANOS QUÉ PASÓ</span>
            <textarea
              placeholder="Describe con tus palabras lo ocurrido."
              value={form.detail}
              onChange={e => set('detail', e.target.value)}
            />
            <span className="rpb-lab" style={{ paddingTop: 4 }}>5 · ¿QUÉ PIDES?</span>
            <textarea
              style={{ minHeight: 58 }}
              placeholder="Qué esperas que haga el establecimiento."
              value={form.request}
              onChange={e => set('request', e.target.value)}
            />
          </div>

          {error && <div className="rpb-err">{error}</div>}

          <button type="button" className="rpb-go" disabled={sending} onClick={enviar}>
            {sending ? 'Enviando…' : `Enviar mi ${form.kind}`}
          </button>

          <span className="rpb-note">
            Si dejas tu correo recibirás una copia con tu número de registro. El establecimiento debe
            responderte en un plazo de <b>{meta.deadline_days} días hábiles</b>.
          </span>
        </div>
      </div>
    </div>
  );
}
