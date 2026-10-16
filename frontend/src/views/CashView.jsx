import '../styles/vistas/comun-cash--personal.css';
import '../styles/vistas/cash.css';
import * as Shared from '../core/shared.jsx';
import { openCashClosureTicket } from '../core/impresion.js';
import { getActiveVertical } from '../verticals/index.js';
import { getQueueCounts } from '../core/offlineSales.js';
import { MICRO_MODE } from '../core/microMode.js';
import { envVal } from '../core/runtimeEnv.js';
import { usePermission } from '../core/permissions.js';
import { navigateTo } from '../core/router.js';
import { useRouteQuery } from '../core/routeState.js';
import { useEsMovil } from '../core/movil.js';
import { CajaMovil } from '../components/movil/CajaMovil.jsx';
import NavIcon from '../components/NavIcon.jsx';

// ── Pantalla de caja recompuesta: encendida SOLO donde se enciende la variable
//
// El rediseño del 15-09-2026 salió a TODAS las instancias por error y hubo que
// revertirlo (0ddd028). Boticalima2 vende: a sus cajeros les cambió de un día
// para otro la pantalla donde cuadran el dinero, sin avisar y sin pedirlo.
//
// Ahora vive detrás de esta puerta. `envVal` mira primero `/env.js` —que el
// entrypoint del contenedor compartido (40-pjg-env.sh) escribe al arrancar con
// las variables de esa instancia— y si no hay nada, lo horneado en el build:
// Vite compila `import.meta.env` como un objeto literal con TODAS las VITE_*
// presentes al compilar (comprobado en el bundle servido). O sea:
//
//   · motortest se compila con VITE_CAJA_NUEVA=1  → pantalla nueva;
//   · las imágenes de GitHub Actions no la llevan → pantalla de siempre;
//   · para encenderla en una instancia compartida basta añadir la variable a
//     su entorno y reiniciar: no hace falta recompilar.
//
// El camino por defecto es el de antes, línea por línea. No lo borres, no lo
// «limpies» y no lo refactorices de paso: es el que siguen viendo las boticas
// que venden, y su corrección está probada con dinero real.
const CAJA_NUEVA = envVal('VITE_CAJA_NUEVA') === '1';
const {
  React,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  NAV_IDS,
  NAV_ITEMS,
  PURCHASE_VIEW_TABS,
  SALES_VIEW_TABS,
  asArray,
  cartLineKey,
  fmtDate,
  IGV,
  intFmt,
  money,
  promoRewardLabel,
  promoScopeLabel,
  today,
  Badge,
  Button,
  DataTable,
  Drawer,
  Field,
  Kpi,
  Modal,
  SearchableSelect,
  ToastContainer,
  UxFlowGuide,
  UxQuickFilters,
  UxTabGroups,
  useToast,
  euleMascot,
  loadCompanies,
  loadActiveCompanyId,
  getActiveCompany,
  getTicketCfgFromCompany,
  readCertMetadata,
  getStoredAuth,
  setStoredAuth,
  computeEffectiveStock,
  normalizeProductRow,
  normalizeProductRows,
  productToApiPayload,
  normalizeSalePayload,
  apiFetch,
  downloadApiFile,
  splitTax,
  normalizeInventoryPayload,
  normalizeSalesAdvancedPayload,
  compactCode,
  currentDateTime,
  htmlEscape,
  getTicketCfg,
  setTicketCfg,
  ticketCSS,
  formatComprobante,
  tipoComprobante,
  codigoTipoDoc,
  labelPago,
  safeStableJson,
  usePersistentState,
  useHashRoute,
  Breadcrumbs,
  CashStatusTicker,
  CompanySwitcher,
  TopbarMoreMenu,
  AppShell,
  API_BASE,
  OAUTH_CLIENT_ID,
  OAUTH_CLIENT_SECRET,
  FULL_ONBOARDING_KEY,
  POS_LAYOUT_KEY,
  POS_BESTSELLERS_CONFIG_KEY,
  POS_BESTSELLERS_DEFAULT_CONFIG,
  POS_PROMO_CONTEXT_DEFAULT,
  COMPANIES_KEY,
  ACTIVE_COMPANY_KEY,
  COMPANY_TEMPLATE,
  COMPANY_DEMO,
  DEMO_USERS,
  AUTH_STORAGE_KEY,
  inflightApiGetRequests,
  DOC_SERIES_TYPES,
  posDocTypeToSeriesType,
  seriesPreview,
  seriesMatchesDoc,
  TICKET_CFG_KEY,
  DEFAULT_TICKET_CFG,
  DIGEMID_ALERTS_INITIAL,
  PURCHASES_INITIAL,
  SALES_RUNTIME_SEED,
  DELIVERY_STATUSES,
  productSelectLabel,
  productSelectMeta,
  providerSelectLabel,
  providerSelectMeta,
  poSelectLabel,
  poSelectMeta,
  BOTTOM_NAV
} = Shared;

// Etiquetas legibles para cash_movements.type — incluye los tipos que registra
// AgentServiceController (servicio_ingreso/servicio_egreso) al cobrar
// Recargas Yape / Recarga Celular con "afecta caja" activado.
const MOVEMENT_TYPE_LABELS = {
  retiro: 'Retiro parcial',
  ingreso: 'Ingreso adicional',
  gasto: 'Gasto menor',
  deposito_banco: 'Depósito bancario',
  ajuste: 'Ajuste sustentado',
  servicio_ingreso: 'Servicio (ingreso)',
  servicio_egreso: 'Servicio (egreso)',
  // Lo inserta ReceivablesController al cobrar una deuda. Sin esta entrada la
  // tabla imprimía la clave cruda `abono_fiado`: el cajero veía el nombre
  // interno de la columna en vez de qué fue ese dinero.
  abono_fiado: 'Abono a crédito',
};

// Estados de aprobación y de sesión, legibles. La tabla imprimía la clave
// cruda («none», «open»): el nombre interno de la columna en vez de qué pasó.
const APROBACION_LABELS = {
  none: 'No requiere', pending: 'Espera aprobación', approved: 'Aprobado', rejected: 'Rechazado',
};
const ESTADO_SESION_LABELS = { open: 'Abierta', closed: 'Cerrada' };

// Nombres de los medios de pago, en un solo sitio. Viven FUERA de CashView
// porque el arqueo guiado (CajaArqueoGuiado, más abajo) también los usa:
// mismos valores, mismas claves, ninguna cuenta paralela.
const METHOD_LABELS = {
  efectivo: 'Efectivo', yape: 'Yape', plin: 'Plin',
  tarjeta: 'Tarjeta', transferencia: 'Transferencia',
};

// El color va como estilo en línea y no como clase `caja-color-${metodo}`.
//
// No es una preferencia: el build purga el CSS que no encuentra escrito
// literal en los fuentes, y una clase armada con plantilla no aparece en
// ningún fichero. Se la lleva, la barra se queda gris y no falla nada — el
// mismo silencio que ya costó media tarde en el menú y en el POS.
// Los valores son las variables que el sistema ya define para Yape y Plin.
const METHOD_COLORS = {
  efectivo: 'var(--success)', yape: 'var(--yape)', plin: 'var(--plin)',
  tarjeta: 'var(--info)', transferencia: 'var(--muted)',
};

// Denominaciones de billetes y monedas del sol, en el orden en que se
// cuentan. La clave es la del estado `denoms` de CashView y la que viaja al
// backend en /cash/{id}/close (campo `denominations`).
const DENOM_VALOR = { b200: 200, b100: 100, b50: 50, b20: 20, b10: 10, m5: 5, m2: 2, m1: 1, c050: 0.5, c020: 0.2, c010: 0.1 };
const DENOMS_PEN = [
  ['b200', 'S/ 200'], ['b100', 'S/ 100'], ['b50', 'S/ 50'], ['b20', 'S/ 20'], ['b10', 'S/ 10'],
  ['m5', 'S/ 5'], ['m2', 'S/ 2'], ['m1', 'S/ 1'], ['c050', 'S/ 0,50'], ['c020', 'S/ 0,20'], ['c010', 'S/ 0,10'],
];

/* ════════════════════════════════════════════════════════════════════════════
 * Arqueo guiado — SOLO se monta detrás de la puerta (VITE_CAJA_NUEVA=1,
 * hoy solo motortest). La pestaña «Arqueo» era un formulario; contar un
 * cajón de verdad va al revés: primero billetes y monedas, y de ahí CAE el
 * contado. Boceto: caja-rediseno/Cierre.dc.html.
 *
 * Aritmética: NINGUNA propia. El esperado viene de arqueoSesion.conciliation
 * (la misma fuente del backend, expectedByMethod) y el contado del estado
 * `counted` de la vista. El conteo por denominación es OPCIONAL: si no se
 * pulsa «Usar como contado», el cierre viaja igual que siempre.
 * ══════════════════════════════════════════════════════════════════════════ */
function CajaArqueoGuiado({
  arqueoSesion, rows, counted, denoms, setDenoms, setCounted,
  creditSummary, closing, onClose, onExtraer,
}) {
  const [expandido, setExpandido] = useState(true);
  const denomTotal = useMemo(() => Number(DENOMS_PEN.reduce(
    (a, [k]) => a + Number(denoms[k] || 0) * DENOM_VALOR[k], 0
  ).toFixed(2)), [denoms]);

  const filaDenom = ([k, label]) => {
    const sub = Number(denoms[k] || 0) * DENOM_VALOR[k];
    return (
      <div key={k} className="caja-den">
        <strong className="caja-den-nombre">{label}</strong>
        <input
          type="number" min="0" step="1" inputMode="numeric"
          className="caja-num"
          value={denoms[k]}
          onChange={e => setDenoms(d => ({ ...d, [k]: e.target.value }))}
        />
        <strong className="caja-den-sub">{money(Number(sub.toFixed(2)))}</strong>
      </div>
    );
  };

  const electronicos = rows.filter(r => r.id !== 'efectivo');

  // El bloque del veredicto habla SOLO del efectivo, que es lo que se acaba de
  // contar; los demás medios tienen su propio bloque abajo.
  //
  // Antes enseñaba `totalExpected` y `totalCounted`, que suman TODOS los
  // métodos, bajo el rótulo «(efectivo)»: el cajero contaba S/ 1 248 en el
  // cajón y leía «Contaste: S/ 2 264». La diferencia sí salía bien —los medios
  // electrónicos se precargan con su esperado y se anulan entre sí— pero las
  // dos cifras de encima no eran las que decían ser. Una pantalla donde un
  // número contradice a otro no se cree, aunque el resultado sea correcto.
  //
  // `rows` ya trae por método el esperado (del backend), el contado y su
  // diferencia: aquí no se calcula nada aparte.
  const efectivo = rows.find(r => r.id === 'efectivo') || { expected: 0, counted: 0, diff: 0 };
  const difEfectivo = Number(efectivo.diff || 0);
  const conDiferencia = Math.abs(difEfectivo) > 0.05;

  return (
    <section className="panel caja-arqueo">
      <header className="caja-arqueo-cab">
        <div>
          <span className="caja-eti">Arqueo · cuenta lo que hay en el cajón</span>
          <h3>Cerrar turno de {arqueoSesion.terminal_code || getActiveVertical().defaultTerminal}</h3>
          <p className="muted">
            {arqueoSesion.opened_by_name || 'Cajero'} · turno {String(arqueoSesion.shift || '').toLowerCase()} · abierto a las {String(arqueoSesion.opened_at || '').slice(11, 16) || '—'} · caja {arqueoSesion.code}
          </p>
        </div>
        <Button size="sm" onClick={onClose}>Seguir vendiendo</Button>
      </header>

      {/* 1 · El conteo. Llena el contado él solo. */}
      <div className="panel caja-arqueo-bloque caja-conteo">
        <div className="caja-bloque-cab">
          <span className="caja-eti">1 · Conteo del efectivo</span>
          <button type="button" className="caja-denom-toggle" onClick={() => setExpandido(v => !v)} aria-expanded={expandido}>
            {expandido ? 'Escribir el total a mano' : 'Contar por denominación'}
          </button>
        </div>
        {expandido ? (
          <div className="caja-denom-doscol">
            <div className="caja-denom-col">
              <span className="caja-denom-titulo">Billetes</span>
              {DENOMS_PEN.slice(0, 5).map(filaDenom)}
            </div>
            <div className="caja-denom-col">
              <span className="caja-denom-titulo">Monedas</span>
              {DENOMS_PEN.slice(5).map(filaDenom)}
            </div>
          </div>
        ) : (
          <Field label="Efectivo contado S/">
            <input type="number" step="0.01" value={counted.efectivo}
              onChange={e => setCounted(c => ({ ...c, efectivo: Number(e.target.value) || 0 }))} />
          </Field>
        )}
        <div className="caja-denom-pie">
          <span>Contado en el cajón</span>
          <strong>{money(denomTotal)}</strong>
        </div>
        <div className="btn-row">
          <Button size="sm" disabled={denomTotal === 0}
            onClick={() => setCounted(c => ({ ...c, efectivo: denomTotal }))}
            title="Pasa el total contado al arqueo; el backend recibe también las cantidades por denominación">
            Usar como contado
          </Button>
          {denomTotal === 0 && <small className="caja-pista">Cuenta billetes y monedas, o escribe el total a mano.</small>}
        </div>
      </div>

      {/* 2 · El veredicto: la única tarjeta con color propio. */}
      <div className={`panel caja-arqueo-bloque caja-veredicto${conDiferencia ? ' con-dif' : ''}`}>
        <span className="caja-eti">2 · Resultado del arqueo</span>
        <div className="caja-ver-linea"><span>Debería haber en el cajón</span><strong>{money(Number(efectivo.expected || 0))}</strong></div>
        <div className="caja-ver-linea"><span>Contaste</span><strong>{money(Number(efectivo.counted || 0))}</strong></div>
        <div className="caja-ver-dif">
          <span>
            <strong>{difEfectivo > 0.05 ? 'Sobra' : difEfectivo < -0.05 ? 'Falta' : 'Cuadra'}</strong>
            <small>Tolerancia ± S/ 0,05</small>
          </span>
          <strong className="caja-ver-cifra">{!conDiferencia ? money(0) : `${difEfectivo > 0 ? '+' : '−'} ${money(Math.abs(difEfectivo))}`}</strong>
        </div>
        {conDiferencia && (
          <p className="caja-ver-nota">
            Queda en la bitácora del turno con tu nombre y la hora. Si supera S/ 5, pasa a aprobación del administrador.
          </p>
        )}
      </div>

      {/* 3 · Los otros medios no se cuentan: se confirman. */}
      <div className="panel caja-arqueo-bloque caja-medios">
        <div className="caja-bloque-cab">
          <span className="caja-eti">3 · Medios electrónicos</span>
          <small className="caja-pista">no se cuentan, se confirman</small>
        </div>
        {electronicos.map(r => {
          const cuadra = Math.abs(r.diff) <= 0.05;
          return (
            <div key={r.id} className="caja-conf-fila">
              <span className="caja-conf-punto" style={{ background: METHOD_COLORS[r.method] || 'var(--muted)' }} />
              <span className="caja-conf-nombre">{METHOD_LABELS[r.method] || r.method}</span>
              <strong className="caja-conf-monto">{money(r.expected)}</strong>
              {cuadra
                ? <Badge type="success">confirmado</Badge>
                : <Badge type={r.diff > 0 ? 'info' : 'danger'}>{r.diff > 0 ? '+' : ''}{money(r.diff)}</Badge>}
            </div>
          );
        })}
        {electronicos.some(r => Math.abs(r.diff) > 0.05) && (
          <p className="caja-ver-nota">
            Hay una diferencia contra el sistema. Si el cobro existe en el terminal y no aquí, regístralo como movimiento en la pestaña Turno.
          </p>
        )}
      </div>

      {/* Cierre: NC a la vista, acciones a la derecha. */}
      <div className="panel caja-arqueo-bloque caja-arqueo-cierre">
        <div className="caja-cierre-col">
          <span className="caja-eti">Notas de crédito del turno</span>
          <strong>{intFmt(creditSummary.credit_note_count || 0)} · {money(creditSummary.credit_note_total || 0)}</strong>
          <small className="caja-pista">devolución en caja {money(creditSummary.credit_note_refund_total || 0)}</small>
        </div>
        <div className="btn-row">
          <Button size="sm" onClick={onExtraer} title="Registrar un retiro parcial del cajón antes de cerrar">Extraer efectivo</Button>
          <Button variant="primary" onClick={onClose} disabled={closing}>{closing ? 'Cerrando...' : 'Cerrar turno e imprimir ticket'}</Button>
        </div>
      </div>
    </section>
  );
}

/* ════════════════════════════════════════════════════════════════════════════
 * Skin MICRO (VITE_MICRO_MODE=1) — solo estética, fiel a Caja.dc.html.
 *
 * Misma vista, mismos handlers/endpoints/validaciones y los mismos 2 tabs ×
 * 4 sub-tabs: únicamente se agrega la clase raíz `cash-micro` + este CSS, y
 * los botones anchos pasan a iconos (el texto original se conserva en
 * title/aria-label). En el build normal MICRO_MODE es false y NADA de esto
 * se monta: cero cambios fuera de micro.
 * ══════════════════════════════════════════════════════════════════════════ */

// Iconos decorativos del modo micro (la semántica viaja en title/aria-label).
const CASH_MICRO_ICON_PATHS = {
  refresh: ["M2.5 8a5.5 5.5 0 0 1 9.4-3.9l1.6 1.6", "M13.5 2.5v3.2h-3.2", "M13.5 8a5.5 5.5 0 0 1-9.4 3.9l-1.6-1.6", "M2.5 13.5v-3.2h3.2"],
  ticket: ["M4 2h8v12l-2-1.3L8 14l-2-1.3L4 14z", "M6 5.5h4M6 8h4"],
  check: ["M2.8 8.6l3.4 3.4 7-7.6"],
  clip: ["M10.8 6.2l-4 4a1.7 1.7 0 0 1-2.4-2.4l4.8-4.8a2.8 2.8 0 0 1 4 4l-5.2 5.2a4 4 0 0 1-5.6-5.6l4.4-4.4"],
};
function CashMIcon({ name }) {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
      {CASH_MICRO_ICON_PATHS[name].map((d, i) => (
        <path key={i} d={d} stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" fill="none" />
      ))}
    </svg>
  );
}
// Props extra SOLO en micro (icono compacto + tooltip con el texto original).
// En el build normal devuelve {} → el DOM queda byte a byte como hoy.
const cashMicroBtn = (label, ariaLabel = label) =>
  (MICRO_MODE ? { className: 'sm-ico', title: label, 'aria-label': ariaLabel } : {});

const CASH_MICRO_CSS = `
.cash-v87.cash-micro{gap:10px}

/* Cabecera compacta: tarjeta blanca fina, sin gradientes ni radios gordos */
.cash-v87.cash-micro .cash-compact-hero{padding:12px 16px!important;border-radius:14px!important;border:1px solid var(--line);background:var(--panel);box-shadow:var(--shadow-sm)!important}
.cash-v87.cash-micro .cash-hero-top{align-items:center;margin-bottom:8px}
.cash-v87.cash-micro .cash-kicker{border:0;background:transparent;padding:0;border-radius:0;font-size:9.5px;letter-spacing:.06em;text-transform:uppercase}
.cash-v87.cash-micro .cash-hero-panel h2{font-size:17px!important;letter-spacing:-.02em;margin:2px 0 0!important}
.cash-v87.cash-micro .cash-hero-panel p{font-size:11.5px!important}

/* Tira de KPIs (monitor y NC del arqueo): chips finos con números tabulares */
.cash-v87.cash-micro .cash-micro-strip{gap:8px;margin:6px 0 8px}
.cash-v87.cash-micro .cash-micro-strip span{border-radius:10px;padding:7px 10px;background:var(--panel)}
.cash-v87.cash-micro .cash-micro-strip b{font-size:9.5px;font-weight:800}
.cash-v87.cash-micro .cash-micro-strip strong{font-size:14px;font-weight:800;font-variant-numeric:tabular-nums}

/* Alertas del monitor: chips finos */
.cash-v87.cash-micro .cash-alert-strip.compact{margin-top:8px;gap:6px}
.cash-v87.cash-micro .badge{font-size:10px;padding:2px 8px;border-width:1px}

/* Tabs principales (Caja | Caja chica) → segmentado fino */
.cash-v87.cash-micro .cash-main-tabs{display:flex;gap:2px;background:var(--panel-3);border:1px solid var(--line);border-radius:10px;padding:3px;margin-top:10px}
.cash-v87.cash-micro .cash-main-tabs button{flex:1;justify-content:center;padding:6px 10px;border:0;border-radius:7px;background:transparent;gap:7px;align-items:center}
.cash-v87.cash-micro .cash-main-tabs button.active{background:var(--panel);box-shadow:var(--shadow-sm)}
.cash-v87.cash-micro .cash-main-tabs .cmt-ico{width:auto;height:auto;font-size:13px;border-radius:0;background:transparent!important}
.cash-v87.cash-micro .cash-main-tabs .cmt-txt{flex-direction:row;align-items:baseline;gap:6px}
.cash-v87.cash-micro .cash-main-tabs .cmt-txt strong{font-size:12.5px}
.cash-v87.cash-micro .cash-main-tabs .cmt-txt small{font-size:9.5px;margin-top:0}

/* Sub-tabs → pills finas, activa en teal */
.cash-v87.cash-micro .cash-tabs{gap:5px;border-top:1px solid var(--line);padding-top:8px;margin-top:8px}
.cash-v87.cash-micro .cash-tabs button{min-height:26px!important;padding:4px 12px!important;font-size:11.5px!important;font-weight:700!important;background:var(--panel);border:1px solid var(--line);color:var(--text-2);box-shadow:none}
.cash-v87.cash-micro .cash-tabs button.active{background:var(--primary);border-color:var(--primary);color:#fff;box-shadow:none}

/* Tarjetas de contenido */
.cash-v87.cash-micro .cash-clean-grid.two-cols{gap:10px}
.cash-v87.cash-micro .cash-focus-card{padding:12px 14px!important;border-radius:14px!important;border:1px solid var(--line);box-shadow:var(--shadow-sm)!important}
.cash-v87.cash-micro .cash-focus-card h3,.cash-v87.cash-micro .module-head h3{font-size:13px!important;font-weight:750;margin:0 0 2px!important}
.cash-v87.cash-micro .module-head p,.cash-v87.cash-micro .cash-focus-card p{font-size:11.5px!important}

/* State-cards compactas (incluye «Sin cajas abiertas») */
.cash-v87.cash-micro .state-card{border-width:1px;border-radius:10px;padding:9px 12px;gap:2px;margin:6px 0}
.cash-v87.cash-micro .state-card>strong{font-size:12.5px}
.cash-v87.cash-micro .state-card>p{font-size:11px;margin:0}

/* Héroe del turno (solo monitor): cada caja abierta como tarjeta oscura */
.cash-v87.cash-micro .cash-clean-grid .state-card.success{background:linear-gradient(135deg,#0e9384,#067a6f);border-color:rgba(255,255,255,.15);border-radius:12px;padding:10px 14px}
.cash-v87.cash-micro .cash-clean-grid .state-card.success strong{color:#d7f7f1}
.cash-v87.cash-micro .cash-clean-grid .state-card.success>p{color:rgba(255,255,255,.8)}
.cash-v87.cash-micro .cash-clean-grid .state-card.success>p strong{color:#fff}
.cash-v87.cash-micro .cash-clean-grid .state-card.success .btn.primary{background:#fff;border-color:#fff;color:#067a6f}

/* Formularios densos */
.cash-v87.cash-micro .form-grid{gap:7px 10px}
.cash-v87.cash-micro .compact-form{margin-top:10px}
.cash-v87.cash-micro .field>label{font-size:9.5px}
.cash-v87.cash-micro .field input,.cash-v87.cash-micro .field select,.cash-v87.cash-micro .field textarea{padding:6px 9px;font-size:12px;border-radius:8px;border-width:1px}
.cash-v87.cash-micro .field textarea{min-height:48px}
.cash-v87.cash-micro .field input[type=file]{font-size:11px}
.cash-v87.cash-micro .field small{font-size:10.5px}

/* Botones compactos + iconos con tooltip */
.cash-v87.cash-micro .btn{padding:7px 12px;font-size:11.5px;border-radius:9px;border-width:1px}
.cash-v87.cash-micro .btn.sm{padding:5px 9px;font-size:11px}
.cash-v87.cash-micro .btn.sm-ico{width:30px;height:30px;padding:0;border-radius:8px;flex:0 0 auto}
.cash-v87.cash-micro .row-actions{display:flex;gap:4px;justify-content:flex-end;align-items:center}
.cash-v87.cash-micro .row-actions .btn.sm-ico{width:26px;height:26px;border-radius:7px}

/* Arqueo: montos por método en fila densa */
.cash-v87.cash-micro .cash-payment-grid{grid-template-columns:repeat(5,minmax(0,1fr));gap:8px}
.cash-v87.cash-micro .cash-denom-box{margin:10px 0;border-radius:10px;padding:8px 12px;border-style:dashed}
.cash-v87.cash-micro .cash-denom-box summary{font-size:11.5px;font-weight:700}
.cash-v87.cash-micro .cash-denom-grid{gap:8px;margin-top:8px}
.cash-v87.cash-micro .concil-total{margin-top:10px;border-radius:12px;padding:9px 14px;font-size:12px;font-weight:650;align-items:center}
.cash-v87.cash-micro .concil-total strong{font-size:13px;font-weight:800;font-variant-numeric:tabular-nums}
.cash-v87.cash-micro .cash-close-box{border-radius:12px;padding:10px 12px;gap:8px;margin-top:10px}

/* Historial: filtros y tablas densas */
.cash-v87.cash-micro .cash-filter-grid{border-radius:12px;padding:9px 10px;gap:8px;margin-bottom:10px}
.cash-v87.cash-micro .table-card{border-width:1px;border-radius:12px;box-shadow:var(--shadow-sm)}
.cash-v87.cash-micro .table-toolbar{padding:8px 14px 7px}
.cash-v87.cash-micro .table-toolbar h3{font-size:13px;margin:0}
.cash-v87.cash-micro .std-table th{font-size:9.5px;padding:6px 10px;border-bottom-width:1px}
.cash-v87.cash-micro .std-table td{padding:6px 10px;border-bottom-width:1px}
.cash-v87.cash-micro .std-table td small{font-size:10.5px}
.cash-v87.cash-micro .pagination-bar{min-height:36px;padding:5px 12px}
.cash-v87.cash-micro .pagination-bar .btn.sm{padding:3px 7px}

/* Caja chica */
.cash-v87.cash-micro .cc-kpis{gap:8px;margin-top:10px}
.cash-v87.cash-micro .cc-kpi{padding:9px 11px;border-radius:12px;background:var(--panel)}
.cash-v87.cash-micro .cc-kpi-ico{width:30px;height:30px;border-radius:9px;font-size:13px}
.cash-v87.cash-micro .cc-kpi small{font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase}
.cash-v87.cash-micro .cc-kpi strong{font-size:15px;margin-top:0;font-variant-numeric:tabular-nums}
.cash-v87.cash-micro .cc-note{margin-top:10px;padding:9px 12px;border-radius:10px}
.cash-v87.cash-micro .cc-note p{font-size:11.5px!important}

/* Modal de cierre (portal a body: selectores propios, montados solo en micro) */
.cash-close-confirm{display:grid;gap:10px}
.cash-close-confirm-summary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.cash-close-confirm-summary .state-card{margin:0;border-radius:10px;padding:9px 12px;border-width:1px;gap:2px}
.cash-close-confirm-summary .state-card>strong{font-size:10px;font-weight:800;letter-spacing:.05em;text-transform:uppercase}
.cash-close-confirm-summary .state-card>p{font-size:15px;font-weight:800;color:var(--text);font-variant-numeric:tabular-nums;margin:0}
.cash-close-confirm textarea{min-height:96px;font-size:12px;border-radius:8px}
@media (max-width:680px){.cash-close-confirm-summary{grid-template-columns:1fr}}

/* ── Cambio de turno express (solo micro) ──
   Botón «⇄ Cambiar turno» en la tarjeta héroe teal del turno abierto. */
.cash-v87.cash-micro .cash-clean-grid .state-card.success .btn.cash-handover-btn{background:transparent;border:1px solid rgba(255,255,255,.55);color:#fff}

/* Modal de 2 pasos (portal a body: selectores propios, montados solo en micro).
   Paso 1 = arqueo ciego (declarar sin ver el esperado) · Paso 2 = confirmación. */
.cash-handover{display:grid;gap:11px}
.cash-handover-blind{display:flex;gap:8px;align-items:flex-start;border:1px dashed #b4c1cf;border-radius:10px;background:var(--panel-3,#f8fafc);padding:8px 11px;font-size:11.5px;color:var(--text-2,#64748b);line-height:1.5;margin:0}
.cash-handover-blind svg{flex:0 0 auto;margin-top:2px}
.cash-handover-blind b{color:var(--text,#334155)}
.cash-handover .field>label{font-size:9.5px;font-weight:700;letter-spacing:.05em;text-transform:uppercase}
.cash-handover .field input,.cash-handover .field select{font-size:12.5px;border-radius:8px}
.cash-handover .field small{font-size:10.5px;color:var(--text-2,#64748b)}
.cash-handover input.cash-handover-amount{font-size:24px;font-weight:800;text-align:right;font-variant-numeric:tabular-nums;padding:10px 14px;border:1.5px solid #067a6f;border-radius:10px}
.cash-handover-done{display:flex;align-items:center;gap:9px;border:1px solid rgba(4,120,87,.22);background:rgba(4,120,87,.06);border-radius:10px;padding:8px 11px;font-size:12px;color:var(--text,#334155)}
.cash-handover-done b{font-variant-numeric:tabular-nums}
.cash-handover-check{width:26px;height:26px;border-radius:99px;background:#047857;color:#fff;display:grid;place-items:center;font-weight:800;flex:0 0 auto}
.cash-handover-result{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.cash-handover-result .state-card{margin:0;border-radius:10px;padding:8px 11px;border-width:1px;gap:2px}
.cash-handover-result .state-card>strong{font-size:9.5px;font-weight:800;letter-spacing:.06em;text-transform:uppercase}
.cash-handover-result .state-card>p{font-size:15px;font-weight:800;color:var(--text);font-variant-numeric:tabular-nums;margin:0}
.cash-handover-note{font-size:10.5px;color:var(--text-2,#64748b);margin:0;line-height:1.5}
.cash-handover-next{display:flex;align-items:center;gap:10px;border:1px solid rgba(6,122,111,.28);background:rgba(6,122,111,.06);border-radius:10px;padding:9px 11px}
.cash-handover-next>span:first-child{font-size:14px;color:#067a6f}
.cash-handover-next div{display:flex;flex-direction:column;gap:1px;min-width:0}
.cash-handover-next strong{font-size:12px;font-weight:800;color:#067a6f}
.cash-handover-next div>span{font-size:11px;color:var(--text,#334155)}
@media (max-width:680px){.cash-handover-result{grid-template-columns:1fr}}
`;

function CashView({ toast, cashSession, setCashSession, sales, currentUser, setView, activeCompany, routeParams, navigate }) {
  // Cerrar la caja de OTRO exige la acción cash:close_any (admin/supervisor
  // por defecto; el backend la re-verifica con 403). El botón de cada fila
  // solo aparece si la sesión es tuya o tienes esa acción.
  const puedeCerrarAjena = usePermission(currentUser).can('cash:close_any');
  // Ver las cajas de OTROS exige cash:view_any (admin/supervisor/contador por
  // defecto). Sin ella el backend ya devuelve solo las propias; con ella se
  // puede alternar «Todas» / «Solo mis cajas» (own=1).
  const puedeVerTodas = usePermission(currentUser).can('cash:view_any');
  // Por debajo de 640px la pestaña «Turno» se sirve como CajaMovil (la mesa
  // «Caja» del lienzo). Las demás pestañas y el micro-modo no cambian.
  const esMovil = useEsMovil();
  const { dialog, dialogEl } = Shared.useDialog();
  const _caps = getActiveVertical(typeof activeCompany !== 'undefined' ? activeCompany : undefined).capabilities || {};
  const showPharma = _caps.digemid !== false;       // catálogo pharma: DCI/IFA/RS/DIGEMID/ATC/patología
  const showRx = _caps.prescriptions !== false;      // receta / controlado / condición de venta
  const showSanitary = _caps.sanitaryFields !== false; // Registro Sanitario (RS) en líneas/tickets
  const [data, setData] = useState({ current: { status: 'closed' }, kpis: {}, alerts: [], recent_sessions: [] });
  const [sessions, setSessions] = useState([]);
  const [loading, setLoading] = useState(false);
  // Dos tabs principales: "Caja" (operación normal del turno) y "Caja chica"
  // (movimientos y comisiones de Recargas Yape / Recarga Celular). Caja NO
  // muestra los movimientos de servicio — viven solo en Caja chica.
  // Pestaña en la ruta: 'cash' (monitoreo), 'cash/arqueo', 'cash/movimientos',
  // 'cash/historial', 'cash/caja_chica'. F5 y atrás/adelante la conservan.
  const CASH_TABS = ['monitor', 'arqueo', 'movimientos', 'historial'];
  const routeTab = routeParams?.id;
  const [mainTab, setMainTab] = useState(() => (routeTab === 'caja_chica' ? 'caja_chica' : 'caja'));
  const [cashTab, setCashTab] = useState(() => (CASH_TABS.includes(routeTab) ? routeTab : 'monitor'));
  useEffect(() => {
    if (typeof navigate !== 'function') return;
    if (routeTab === 'caja_chica') { setMainTab('caja_chica'); return; }
    setMainTab('caja');
    setCashTab(CASH_TABS.includes(routeTab) ? routeTab : 'monitor');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeTab]);
  const goTab = (id) => {
    setMainTab('caja'); setCashTab(id);
    if (typeof navigate === 'function') navigate('cash', id === 'monitor' ? undefined : { id });
  };
  const goMain = (m) => {
    setMainTab(m);
    if (m === 'caja') setCashTab('monitor');
    if (typeof navigate === 'function') navigate('cash', m === 'caja_chica' ? { id: 'caja_chica' } : undefined);
  };
  const [focusArqueoSummary, setFocusArqueoSummary] = useState(false);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [closeObservation, setCloseObservation] = useState('');
  const [closingCash, setClosingCash] = useState(false);
  const [openingCash, setOpeningCash] = useState(false);
  // El fondo inicial arranca SIEMPRE en 0: cada apertura declara el suyo
  // (antes venía 250 precargado y se colaba a cajas reales).
  const [openingAmount, setOpeningAmount] = useState('0');
  const [shift, setShift] = useState('Mañana');
  const [terminalCode, setTerminalCode] = useState(() => getActiveVertical().defaultTerminal);
  const [storeCode, setStoreCode] = useState('MATRIZ');
  const [counted, setCounted] = useState({ efectivo: 0, yape: 0, plin: 0, tarjeta: 0, transferencia: 0 });
  const [denoms, setDenoms] = useState({ b200:0,b100:0,b50:0,b20:0,b10:0,m5:0,m2:0,m1:0,c050:0,c020:0,c010:0 });
  const [notes, setNotes] = useState('');
  const [movement, setMovement] = useState({ type:'retiro', method:'efectivo', amount:'', reason:'', reference:'' });
  // El formulario de movimiento vive en un panel lateral: se usa dos veces por
  // turno y ocupaba el bloque más alto de una pantalla que se mira veinte.
  const [movDrawerOpen, setMovDrawerOpen] = useState(false);
  // El desglose de comprobantes del turno nace CERRADO: se mira de reojo, se
  // abre dos veces por turno.
  const [ventasTurnoAbierto, setVentasTurnoAbierto] = useState(false);
  // Filtros en la URL ('cash/historial?status=closed&date_from=…&own=1'): F5 y atrás los conservan.
  const [filters, setFilters] = useRouteQuery({ routeParams, navigate, view: 'cash', defaults: { status:'', date_from:'', date_to:'', search:'', own:'', user_id:'' } });
  const [file, setFile] = useState(null);
  const [agentTx, setAgentTx] = useState([]); // comisiones de Recargas Yape/Celular de esta sesión (Caja Chica)
  // ── Cambio de turno express (solo MICRO_MODE monta el botón y el modal) ──
  // Paso 1: arqueo parcial CIEGO (declarar el efectivo del cajón sin ver el
  // esperado) + cajero entrante. Paso 2: confirmación con ticket parcial
  // emitido y el turno del entrante ya abierto. En build normal nada se monta.
  const [hoSession, setHoSession] = useState(null);   // caja saliente (fila del monitor)
  const [hoStep, setHoStep] = useState(1);            // 1 = declarar · 2 = confirmación
  const [hoCash, setHoCash] = useState('');           // efectivo declarado en el cajón
  const [hoWho, setHoWho] = useState('');             // 'u:<id>' | '__otro__' | ''
  const [hoWhoName, setHoWhoName] = useState('');     // nombre libre del entrante
  const [hoBusy, setHoBusy] = useState(false);
  const [hoResult, setHoResult] = useState(null);     // { closed_session, new_session }
  const [hoUsers, setHoUsers] = useState(null);       // null = sin cargar · [] = sin lista → input libre
  const tenantKey = `${activeCompany?.id || ''}:${activeCompany?.slug || ''}`;
  const arqueoSummaryRef = useRef(null);
  const arqueoCloseBoxRef = useRef(null);
  const current = data.current || { status:'closed' };
  const isOpen = current.status === 'open';

  // ── QUE CAJA ESTOY ARQUEANDO ────────────────────────────────────────────
  // `current` lo decide el SERVIDOR y es «la ultima caja abierta»
  // (CashSessionController@monitor: $latestOpen). Con una sola caja da igual;
  // con varias, no: los botones «Cerrar caja» se pintan uno por fila pero
  // TODOS cerraban `current`, asi que hacer clic en la fila de una caja cerraba
  // otra. Paso el 12-09-2026: con la 55, la 57 y la 58 abiertas, tres clics las
  // cerraron en orden inverso de id en vez de la que se miraba.
  //
  // Peor aun: la comprobacion de permiso se hacia contra la fila `s` y el
  // cierre contra `current`, asi que se podia tener permiso sobre la propia y
  // acabar cerrando la de otro.
  //
  // `cajaArqueo` es la caja elegida de verdad. Null = la que traiga el servidor.
  const [cajaArqueo, setCajaArqueo] = useState(null);
  const arqueoSesion = cajaArqueo || current;
  // Las comisiones de Recargas de ESTA caja. Va DESPUÉS de `arqueoSesion` a
  // propósito: el 12-09-2026 el efecto quedó por encima de la declaración y
  // el array de dependencias `[arqueoSesion.id]` se evaluaba en cada render
  // antes de existir la const → «Cannot access 'v' before initialization» en
  // producción, y la vista de caja entera caía al paracaídas (13-09-2026,
  // emanuelpharma). Un `const` no se puede leer antes de su línea aunque
  // esté en el mismo componente.
  useEffect(() => {
    if (!arqueoSesion.id) { setAgentTx([]); return; }
    apiFetch(`/agent/transactions?cash_session_id=${arqueoSesion.id}`)
      .then(res => setAgentTx(res?.rows || []))
      .catch(() => setAgentTx([]));
  }, [arqueoSesion.id]);
  const openSessionsList = data.open_sessions || (isOpen ? [current] : []);

  // Alternador «Todas / Solo mis cajas»: cambia el filtro own y recarga. El
  // primer render no recarga (ya lo hace el efecto de montaje).
  const ownFirstRun = useRef(true);
  useEffect(() => {
    if (ownFirstRun.current) { ownFirstRun.current = false; return; }
    loadCash();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.own, filters.user_id]);
  // Lista de cajeros para el filtro (misma lista que usa el cambio de turno):
  // se carga una vez, solo para quien puede ver las cajas de todos.
  useEffect(() => {
    if (!puedeVerTodas || hoUsers !== null) return;
    apiFetch('/company/users')
      .then(list => setHoUsers(asArray(list).filter(u => u.is_active !== false)))
      .catch(() => setHoUsers([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [puedeVerTodas]);
  const cajeros = asArray(hoUsers);
  const cajeroSelect = (
    <select className="cash-scope-select" value={filters.user_id} disabled={filters.own === '1'}
      onChange={e => setFilters(f => ({ ...f, user_id: e.target.value }))} aria-label="Cajero"
      title={filters.own === '1' ? 'Con «Solo mis cajas» no aplica el filtro por cajero' : 'Ver solo las cajas de este cajero'}>
      <option value="">Todos los cajeros</option>
      {cajeros.map(u => <option key={u.id} value={u.id}>{u.name || u.email}</option>)}
    </select>
  );
  const scopeBar = (
    <div className="cash-scope-bar" role="group" aria-label="Alcance de cajas">
      <span className="cash-scope-label">Cajas</span>
      <button type="button" className={`cash-scope-btn${filters.own !== '1' ? ' on' : ''}`} onClick={() => setFilters(f => ({ ...f, own: '' }))}>Todas</button>
      <button type="button" className={`cash-scope-btn${filters.own === '1' ? ' on' : ''}`} onClick={() => setFilters(f => ({ ...f, own: '1', user_id: '' }))}>Solo mis cajas</button>
      {cajeroSelect}
    </div>
  );
  const openCount = openSessionsList.length;

  const loadCash = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams(Object.entries(filters).filter(([,v]) => v !== '' && v != null)).toString();
      const separator = qs ? '&' : '';
      const [monitor, list] = await Promise.all([
        apiFetch(`/cash/monitor${qs ? `?${qs}` : '?'}${separator}_fresh=${Date.now()}`, {
          cache: 'no-store',
          headers: {
            'Cache-Control': 'no-cache, no-store, max-age=0',
            Pragma: 'no-cache',
          },
        }),
        apiFetch(`/cash/sessions${qs ? `?${qs}` : '?'}${separator}_fresh=${Date.now()}`, {
          cache: 'no-store',
          headers: {
            'Cache-Control': 'no-cache, no-store, max-age=0',
            Pragma: 'no-cache',
          },
        }),
      ]);
      setData(monitor);
      setSessions(Array.isArray(list) ? list : []);
      const openRows = Array.isArray(monitor.open_sessions) ? monitor.open_sessions : [];
      // Si la caja que se estaba arqueando ya no figura abierta (la cerro otro,
      // o la acabamos de cerrar nosotros), se suelta la seleccion: mantenerla
      // dejaria la pantalla mostrando el arqueo de una caja muerta.
      setCajaArqueo(prev => (prev && openRows.some(r => String(r.id) === String(prev.id)) ? prev : null));
      const activeCashId = cashSession?.status === 'open' ? String(cashSession.id || '') : '';
      const currentIsStillOpen = activeCashId && openRows.some(row => String(row.id) === activeCashId);
      // Multi-caja: respeta la caja que ya esté activa si sigue abierta;
      // si no hay una selección válida, cae a la última abierta por compatibilidad.
      if (monitor.current?.status === 'open' && currentIsStillOpen) {
        setCashSession({ ...cashSession, openingAmount: cashSession.openingAmount ?? cashSession.opening_amount, openedAt: cashSession.openedAt ?? cashSession.opened_at, openedBy: cashSession.openedBy ?? cashSession.opened_by_name });
      } else if (monitor.current?.status === 'open') {
        setCashSession({ ...monitor.current, openingAmount: monitor.current.opening_amount, openedAt: monitor.current.opened_at, openedBy: monitor.current.opened_by_name });
      } else if (openRows.length > 0) {
        const last = openRows[openRows.length - 1];
        setCashSession({ ...last, openingAmount: last.opening_amount, openedAt: last.opened_at, openedBy: last.opened_by_name });
      } else {
        setCashSession({ status:'closed' });
      }
      const c = monitor.current || {};
      if (Array.isArray(c.conciliation)) {
        const next = { efectivo:0, yape:0, plin:0, tarjeta:0, transferencia:0 };
        c.conciliation.forEach(r => { next[r.method] = Number(r.expected || 0); });
        setCounted(next);
      }
    } catch (e) {
      toast(e.message || 'No se pudo cargar caja', 'warning');
    } finally { setLoading(false); }
  }, [cashSession, filters, setCashSession, toast]);

  const openArqueoAndFocusSummary = useCallback(() => {
    goTab('arqueo');
    setFocusArqueoSummary(true);
  }, []);

  useEffect(() => {
    if (cashTab !== 'arqueo' || !focusArqueoSummary) return;
    const raf = window.requestAnimationFrame(() => {
      arqueoSummaryRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      arqueoSummaryRef.current?.focus?.();
      arqueoCloseBoxRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    setFocusArqueoSummary(false);
    return () => window.cancelAnimationFrame(raf);
  }, [cashTab, focusArqueoSummary]);

  useEffect(() => { loadCash(); }, [tenantKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const openCash = async () => {
    if (openingCash) return;
    setOpeningCash(true);
    try {
      const payload = await apiFetch('/cash/open', { method:'POST', body: JSON.stringify({ opening_amount: Number(openingAmount || 0), shift, terminal_code: terminalCode, store_code: storeCode }) });
      setCashSession({ ...payload, openingAmount: payload.opening_amount, openedAt: payload.opened_at, openedBy: payload.opened_by_name });
      toast(`Caja abierta: ${payload.code}`);
      await loadCash();
    } catch (e) { toast(e.message, 'warning'); }
    finally {
      setOpeningCash(false);
    }
  };

  const addMovement = async () => {
    if (!isOpen) return toast('No hay caja abierta.', 'warning');
    try {
      await apiFetch(`/cash/${arqueoSesion.id}/movements`, { method:'POST', body: JSON.stringify({ ...movement, amount:Number(movement.amount || 0) }) });
      setMovDrawerOpen(false);
      toast('Movimiento de caja registrado');
      setMovement({ type:'retiro', method:'efectivo', amount:'', reason:'', reference:'' });
      await loadCash();
    } catch (e) { toast(e.message, 'warning'); }
  };

  const countedFromDenominations = () => {
    const total = Number(denoms.b200||0)*200 + Number(denoms.b100||0)*100 + Number(denoms.b50||0)*50 + Number(denoms.b20||0)*20 + Number(denoms.b10||0)*10 + Number(denoms.m5||0)*5 + Number(denoms.m2||0)*2 + Number(denoms.m1||0)*1 + Number(denoms.c050||0)*0.5 + Number(denoms.c020||0)*0.2 + Number(denoms.c010||0)*0.1;
    setCounted(c => ({ ...c, efectivo: Number(total.toFixed(2)) }));
  };

  const closeCash = async (finalNotes = closeObservation) => {
    if (!isOpen) return toast('No hay caja abierta.', 'warning');
    if (closingCash) return;
    // POS offline: cerrar caja con ventas aún en la cola local descuadra el
    // arqueo — el servidor no las tiene y el esperado del sistema saldría
    // menor que lo contado. Pendientes = bloqueo duro (se sincronizan solas
    // al volver internet); rechazadas = confirmación explícita.
    const offlineCounts = await getQueueCounts().catch(() => ({ pending: 0, error: 0 }));
    if (offlineCounts.pending > 0) {
      toast(`Hay ${offlineCounts.pending} venta(s) offline sin sincronizar. Conéctate y usa "Sincronizar ahora" en el chip del POS antes de cerrar caja.`, 'warning');
      return;
    }
    // Diálogo del sistema, no el nativo: misma pregunta, misma respuesta
    // (true sigue, false sale), pero con el estilo de la app.
    if (offlineCounts.error > 0 && !(await dialog.confirm({
      title: 'Ventas offline rechazadas',
      text: `Hay ${offlineCounts.error} venta(s) offline RECHAZADAS sin resolver (no están registradas en el sistema). ¿Cerrar caja de todos modos?`,
      confirmText: 'Cerrar de todos modos',
      danger: true,
    }))) {
      return;
    }
    const resolvedNotes = String(finalNotes || '').trim() || buildCloseObservation(notes);
    setClosingCash(true);
    try {
      const payload = await apiFetch(`/cash/${arqueoSesion.id}/close`, { method:'POST', body: JSON.stringify({ counted, denominations: denoms, notes: resolvedNotes }) });
      setCashSession({ ...payload, openingAmount: payload.opening_amount, openedAt: payload.opened_at, openedBy: payload.opened_by_name });
      setNotes(resolvedNotes);
      setCloseObservation(resolvedNotes);
      setCloseConfirmOpen(false);
        setCajaArqueo(null);
      toast(Math.abs(Number(payload.difference || 0)) > 5 ? 'Caja cerrada con diferencia pendiente de aprobación' : 'Caja cerrada y conciliada');
      await openCashClosureTicket(payload?.id || arqueoSesion.id, toast);
      await loadCash();
    } catch (e) { toast(e.message, 'warning'); }
    finally {
      setClosingCash(false);
    }
  };

  /* ── Cambio de turno express (MICRO_MODE) ──
     Clic 1: «⇄ Cambiar turno» abre el paso 1 y carga (una vez) la lista de
     usuarios de la empresa para el selector del entrante; si no hay lista,
     queda el input de nombre libre. Clic 2: confirmHandover → un solo POST
     /cash/{id}/handover transaccional que cierra con lo declarado (ciego),
     emite el ticket parcial y deja abierta la caja del entrante. */
  const openHandover = (s) => {
    setHoSession(s); setHoStep(1); setHoCash(''); setHoWho(''); setHoWhoName(''); setHoResult(null);
    if (hoUsers === null) {
      apiFetch('/company/users')
        .then(list => setHoUsers(asArray(list).filter(u => u.is_active !== false)))
        .catch(() => setHoUsers([]));
    }
  };

  const hoNextUser = (typeof hoWho === 'string' && hoWho.startsWith('u:'))
    ? asArray(hoUsers).find(u => String(u.id) === hoWho.slice(2)) || null
    : null;
  const hoNextName = hoNextUser ? hoNextUser.name : hoWhoName.trim();

  const confirmHandover = async () => {
    if (!hoSession || hoBusy) return;
    if (hoCash === '' || Number.isNaN(Number(hoCash)) || Number(hoCash) < 0) {
      return toast('Declara el efectivo contado en el cajón (puede ser 0).', 'warning');
    }
    if (!hoNextName) return toast('Indica quién recibe la caja (cajero entrante).', 'warning');
    // Misma protección que el cierre normal: ventas offline sin sincronizar
    // descuadran el arqueo (el servidor aún no las tiene).
    const offlineCounts = await getQueueCounts().catch(() => ({ pending: 0, error: 0 }));
    if (offlineCounts.pending > 0) {
      return toast(`Hay ${offlineCounts.pending} venta(s) offline sin sincronizar. Conéctate y sincroniza antes de cambiar el turno.`, 'warning');
    }
    if (offlineCounts.error > 0) {
      return toast(`Hay ${offlineCounts.error} venta(s) offline RECHAZADAS sin resolver. Resuélvelas antes de cambiar el turno.`, 'warning');
    }
    setHoBusy(true);
    try {
      const res = await apiFetch(`/cash/${hoSession.id}/handover`, {
        method: 'POST',
        body: JSON.stringify({
          declared_cash: Number(hoCash),
          next_cashier_name: hoNextName,
          ...(hoNextUser ? { next_user_id: hoNextUser.id } : {}),
        }),
      });
      const ns = res?.new_session;
      if (ns) setCashSession({ ...ns, openingAmount: ns.opening_amount, openedAt: ns.opened_at, openedBy: ns.opened_by_name });
      setHoResult(res);
      setHoStep(2);
      toast(`Turno cambiado: ${res?.closed_session?.code || hoSession.code} → ${ns?.code || 'nueva caja'}`);
      // Ticket de cierre parcial: mismo mecanismo que el cierre normal.
      await openCashClosureTicket(res?.closed_session?.id || hoSession.id, toast);
      await loadCash();
    } catch (e) { toast(e.message, 'warning'); }
    finally { setHoBusy(false); }
  };

  const approveCash = async (row) => {
    try { await apiFetch(`/cash/${row.id}/approve`, { method:'POST', body: JSON.stringify({ reason:'Aprobación administrativa de diferencia de caja' }) }); toast('Caja aprobada'); await loadCash(); } catch(e){ toast(e.message, 'warning'); }
  };

  const viewCloseTicket = async (row) => {
    await openCashClosureTicket(row?.id, toast);
  };

  const uploadAttachment = async () => {
    if (!isOpen) return toast('No hay caja abierta.', 'warning');
    if (!file) return toast('Selecciona voucher, reporte POS, Yape/Plin o documento.', 'warning');
    const fd = new FormData();
    fd.append('cash_session_id', arqueoSesion.id);
    fd.append('file', file);
    fd.append('notes', 'Adjunto de caja peruana: voucher, POS, QR, depósito o sustento');
    try { await apiFetch('/cash/attachments', { method:'POST', body:fd }); toast('Adjunto guardado'); setFile(null); await loadCash(); } catch(e){ toast(e.message, 'warning'); }
  };

  const conciliation = Array.isArray(arqueoSesion.conciliation) ? arqueoSesion.conciliation : [];
  const rows = ['efectivo','yape','plin','tarjeta','transferencia'].map(method => {
    const r = asArray(conciliation).find(x => x.method === method) || { expected:0, transactions:0 };
    const countedAmount = Number(counted[method] || 0);
    return { id:method, method, expected:Number(r.expected || 0), counted:countedAmount, diff:countedAmount - Number(r.expected || 0), transactions:r.transactions || 0 };
  });
  // ── Desglose del efectivo esperado ────────────────────────────────────────
  //
  // El número grande no puede ser una cifra sin origen: se muestra la resta que
  // lo produce. Los sumandos se derivan de la MISMA fuente que el esperado
  // (expectedByMethod del backend), no de una cuenta paralela, así que la suma
  // cierra siempre aunque el backend cambie de criterio.
  //
  // Los movimientos PENDIENTES de aprobación no entran en el esperado (regla
  // del backend: >= S/500 espera visto bueno). Se filtran igual aquí o la
  // aritmética no cuadraría y parecería un error de caja.
  const movsDelTurno = asArray(arqueoSesion.movements);
  const movsEfectivoNeto = movsDelTurno
    .filter(m => String(m.method || 'efectivo') === 'efectivo')
    .filter(m => !['pending', 'rejected'].includes(String(m.approval_status || '')))
    .reduce((a, m) => a + Number(m.amount || 0), 0);
  const fondoInicial = Number(arqueoSesion.opening_amount || 0);
  const efectivoEsperado = Number((rows.find(r => r.id === 'efectivo') || {}).expected || 0);
  const ventasEfectivo = efectivoEsperado - fondoInicial - movsEfectivoNeto;

  // Último turno cerrado, para que el estado vacío diga qué pasó antes en vez
  // de obligar a ir al historial.
  const ultimoCierre = asArray(data.recent_sessions).find(s => s.status === 'closed') || null;

  const totalExpected = rows.reduce((a,b)=>a+b.expected,0);
  const totalCounted = rows.reduce((a,b)=>a+b.counted,0);
  const totalDiff = totalCounted - totalExpected;
  // Qué le va a pasar al efectivo esperado si se guarda este movimiento.
  //
  // Se dice ANTES de pulsar. Un retiro mal tecleado descuadra el arqueo y el
  // cajero se entera al cerrar, cuando ya no recuerda qué escribió.
  //
  // Solo se muestra para efectivo: es el único medio que se cuenta a mano y
  // por tanto el único donde la cifra esperada le sirve al cajero de verdad.
  const efectoDelMovimiento = (() => {
    const monto = Number(movement.amount || 0);
    if (!isOpen || !monto || String(movement.method) !== 'efectivo') return null;
    const suma = ['ingreso'].includes(String(movement.type)) ? monto : -monto;
    const despues = efectivoEsperado + suma;
    return suma < 0
      ? `El efectivo esperado bajará a ${money(despues)}.`
      : `El efectivo esperado subirá a ${money(despues)}.`;
  })();

  const buildCloseObservation = useCallback((extraNotes = '') => {
    const diffLabel = `${totalDiff > 0 ? '+' : ''}${money(totalDiff)}`;
    const summary = `Cierre de caja con diferencia final ${diffLabel}.`;
    const normalized = String(extraNotes || '').trim();
    return normalized ? `${summary}\n${normalized}` : summary;
  }, [totalDiff]);
  // Recibe la caja de la fila pulsada. Si no es la que trae el servidor, se
  // carga SU arqueo antes de abrir el modal: cerrar una caja con los importes
  // contados de OTRA seria peor que el fallo que esto arregla.
  //
  // ⚠ Los dos botones generales la llaman envueltos —`() => openCloseConfirmModal()`—
  // y no por referencia: si no, React le pasa el EVENTO del clic, que no es una
  // caja, y acabaria pidiendo /cash/undefined/report.
  const openCloseConfirmModal = useCallback(async (s = null) => {
    goTab('arqueo');
    if (s && s.id && String(s.id) !== String(current.id)) {
      try {
        const ficha = await apiFetch(`/cash/${s.id}/report`);
        setCajaArqueo(ficha);
        const next = { efectivo:0, yape:0, plin:0, tarjeta:0, transferencia:0 };
        asArray(ficha?.conciliation).forEach(r => { next[r.method] = Number(r.expected || 0); });
        setCounted(next);
      } catch (e) {
        toast(`No pude cargar el arqueo de ${s.code || 'esa caja'}: ${e.message}`, 'warning');
        return;
      }
    } else {
      setCajaArqueo(null);
    }
    setFocusArqueoSummary(true);
    setCloseObservation(buildCloseObservation(notes));
    setCloseConfirmOpen(true);
  }, [buildCloseObservation, notes, current.id, toast]);
  const kpis = data.kpis || {};
  // La pestaña «Turno» en el celular es CajaMovil. Sólo esa pestaña, sólo
  // fuera del micro-modo: el arqueo, los movimientos y el historial siguen
  // con su pantalla (en columna) para no duplicar flujos probados.
  const cajaMovilActiva = esMovil && !MICRO_MODE && mainTab === 'caja' && cashTab === 'monitor';
  const alerts = data.alerts || [];
  // Comprobantes del turno. Se excluyen los MISMOS estados que el backend deja
  // fuera del arqueo (CashSessionController::ESTADOS_FUERA_DEL_ARQUEO); si
  // entraran, este total no cuadraría con el «cobrado en el turno» de la banda
  // y la pantalla se contradiría a sí misma.
  const ventasTurnoValidas = asArray(current.sales)
    .filter(v => !['anulado', 'devuelto', 'nota_credito_total'].includes(String(v.status || '')));
  const ventasTurnoCount = ventasTurnoValidas.length;
  const ventasTurnoTotal = ventasTurnoValidas.reduce((a, v) => a + Number(v.total || 0), 0);

  const creditSummary = current.credit_note_summary || {};
  const creditNotes = asArray(current.credit_notes);
  const tabs = [
    // «Monitoreo» no es lo que se hace aquí: aquí se lleva el turno.
    // y «Reportes» era el historial de cierres: se llama por lo que es.
    ['monitor', MICRO_MODE ? 'Monitoreo' : 'Turno'], ['arqueo','Arqueo'], ['movimientos','Movimientos'], ['historial', MICRO_MODE ? 'Reportes' : 'Historial']
  ];

  // Caja Chica: réplica de "servicio_ingreso/servicio_egreso" (Recargas Yape
  // y Recarga Celular) — el pase de dinero completo (efectivo + Yape, las
  // dos patas del ida-y-vuelta) MÁS la comisión de cada operación (agentTx),
  // que no es un cash_movement — es una venta real (Nota de Venta) por otro
  // camino, así que sin esto no se veía acá. La venta del día sigue sin
  // tocarse por esto: la comisión ya suma ahí igual (flujo normal de venta).
  const cajaChicaComisiones = agentTx.map(t => ({
    code: `AGT-COM-${t.id}`,
    reason: `${t.service_name}${t.reference ? ' · ' + t.reference : ''}`,
    method: 'comision',
    amount: Number(t.commission || 0),
    created_at: t.created_at,
  }));
  // Caja = todo lo del turno MENOS los movimientos de servicio (esos son
  // pase de dinero de Yape/recargas y solo se ven en Caja chica).
  const cajaMovs = (current.movements || []).filter(m => !(m.type || '').startsWith('servicio_'));
  const cajaChicaMovs = [
    ...(current.movements || []).filter(m => (m.type || '').startsWith('servicio_')),
    ...cajaChicaComisiones,
  ].sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
  const cajaChicaTotals = cajaChicaMovs.reduce((acc, m) => {
    const col = m.method === 'yape' ? 'yape' : m.method === 'comision' ? 'comision' : 'efectivo';
    acc[col] += Number(m.amount || 0);
    return acc;
  }, { efectivo: 0, yape: 0, comision: 0 });

  // ── Solo presentación ─────────────────────────────────────────────────────
  //
  // Nada de lo que sigue entra al arqueo ni viaja al backend: arma etiquetas y
  // pinta las cifras que ya salen de `rows`, `efectivoEsperado`,
  // `fondoInicial`, `ventasEfectivo` y `movsEfectivoNeto`.
  const horaDe = (ts) => String(ts || '').slice(11, 16);
  const terminalDe = (s) => s?.terminal_code || getActiveVertical().defaultTerminal;
  const firmado = (n) => `${Number(n) < 0 ? '−' : '+'} ${money(Math.abs(Number(n) || 0))}`;
  // Los movimientos en efectivo que esperan visto bueno NO están dentro del
  // esperado (regla del backend). Se nombran aparte para que la resta cuadre
  // a ojo y el cajero no los busque dentro de la cifra grande.
  const movsPendientesEfectivo = movsDelTurno.filter(m => String(m.method || 'efectivo') === 'efectivo' && String(m.approval_status || '') === 'pending');
  const montoPendienteEfectivo = movsPendientesEfectivo.reduce((a, m) => a + Number(m.amount || 0), 0);
  // La barra reparte solo lo positivo: un medio en negativo (un Yape que salió
  // por una recarga) no ocupa espacio, pero sí sale en la lista con su signo.
  const sumaPositiva = rows.reduce((a, r) => a + (r.expected > 0 ? r.expected : 0), 0);
  // Suma de la tabla de billetes y monedas, para leerla ANTES de pasarla al
  // contado. Misma tabla de valores que countedFromDenominations.
  const sumaDenominaciones = Number(Object.keys(DENOM_VALOR).reduce((a, k) => a + Number(denoms[k] || 0) * DENOM_VALOR[k], 0).toFixed(2));
  const turnosRecientes = asArray(data.recent_sessions);
  const conFiltroDeFecha = Boolean(filters.date_from || filters.date_to);
  // Con varias cajas abiertas, cada fila lleva su «Cerrar»; con una sola, el
  // botón vive en la cabecera y la fila no lo repite.
  const cierrePorFila = openCount > 1;
  const cierreEnCabecera = isOpen && cashTab !== 'arqueo' && !(mainTab === 'caja' && cashTab === 'monitor' && cierrePorFila);
  // En escritorio la pestaña cabe en una pantalla y las listas se desplazan
  // dentro de su panel. Las tablas largas (historial, notas de crédito) sí
  // dejan bajar la página.
  const unaPantalla = !MICRO_MODE && !CAJA_NUEVA && mainTab === 'caja'
    && (cashTab === 'monitor' || (cashTab === 'arqueo' && creditNotes.length === 0));

  // Mismo cuerpo que el onClick de cada fila de siempre: el dueño cierra la
  // suya; la de otro exige cash:close_any (el backend responde 403 igual).
  const pedirCierre = (s) => {
    const esMia = Number(s.user_id) === Number(currentUser?.id);
    if (!esMia && !puedeCerrarAjena) {
      dialog.alert({
        icon: <NavIcon name="lock" size={28} />,
        title: 'Esta caja no es tuya',
        text: `La abrió ${s.opened_by_name || 'otro usuario'}. Solo su dueño — o un supervisor con el permiso de cerrar cajas ajenas — puede cerrarla.`,
      });
      return;
    }
    openCloseConfirmModal(s);
  };

  // «Todas / Solo mis cajas / un cajero»: el mismo filtro de siempre (own y
  // user_id en la URL), en un solo selector para que quepa en la cabecera de
  // un panel. «Solo mis cajas» limpia el cajero, como antes.
  const alcanceValor = filters.own === '1' ? 'mias' : (filters.user_id ? `u:${filters.user_id}` : '');
  const alcance = puedeVerTodas ? (
    <select className="cj-alcance" aria-label="Qué cajas ver" value={alcanceValor}
      onChange={e => {
        const v = e.target.value;
        setFilters(f => (v === 'mias' ? { ...f, own: '1', user_id: '' }
          : v.startsWith('u:') ? { ...f, own: '', user_id: v.slice(2) }
          : { ...f, own: '', user_id: '' }));
      }}>
      <option value="">Todas las cajas</option>
      <option value="mias">Solo mis cajas</option>
      {cajeros.length > 0 && (
        <optgroup label="De un cajero">
          {cajeros.map(u => <option key={u.id} value={`u:${u.id}`}>{u.name || u.email}</option>)}
        </optgroup>
      )}
    </select>
  ) : null;

  // Las cinco secciones en un solo control. «Caja chica» sigue siendo su
  // propio módulo (goMain), separado por una raya.
  const navTabs = (
    <nav className="cj-tabs" aria-label="Secciones de caja">
      {tabs.map(([id, label]) => (
        <button key={id} type="button" className={mainTab === 'caja' && cashTab === id ? 'is-on' : ''}
          aria-current={mainTab === 'caja' && cashTab === id ? 'page' : undefined} onClick={() => goTab(id)}>{label}</button>
      ))}
      <span className="cj-tabs-sep" aria-hidden="true" />
      <button type="button" className={mainTab === 'caja_chica' ? 'is-on' : ''}
        aria-current={mainTab === 'caja_chica' ? 'page' : undefined} onClick={() => goMain('caja_chica')}>Caja chica</button>
    </nav>
  );

  // Los cuatro datos de apertura. Mismos estados y setters en los dos sitios
  // donde se abre una caja (sin turno y «abrir otra»).
  const camposApertura = (
    <>
      <label className="cj-campo cj-campo-fondo">
        <span>Fondo inicial S/</span>
        <input type="number" step="0.01" inputMode="decimal" value={openingAmount} onChange={e=>setOpeningAmount(e.target.value)} />
      </label>
      <label className="cj-campo">
        <span>Turno</span>
        <select value={shift} onChange={e=>setShift(e.target.value)}><option>Mañana</option><option>Tarde</option><option>Noche</option><option>24 horas</option></select>
      </label>
      <label className="cj-campo">
        <span>Sede</span>
        <input value={storeCode} onChange={e=>setStoreCode(e.target.value)} />
      </label>
      <label className="cj-campo">
        <span>Terminal (único por caja)</span>
        <input value={terminalCode} onChange={e=>setTerminalCode(e.target.value)} placeholder={showPharma ? 'BOTICA-01, BOTICA-02…' : 'CAJA-01, CAJA-02…'} />
      </label>
    </>
  );

  return (
    <div className={`cj${unaPantalla ? ' cj-on' : ''}${MICRO_MODE ? ' cash-v87 cash-micro' : ''}${CAJA_NUEVA ? ' caja-nueva' : ''}`}
      data-caja={isOpen ? 'abierta' : 'cerrada'}>
      {dialogEl}
      {MICRO_MODE && <style>{CASH_MICRO_CSS}</style>}

      {/* ── Cabecera: en qué estado está la caja y su acción principal ── */}
      {!cajaMovilActiva && (
        <header className="cj-head">
          <div className="cj-head-txt">
            <h1>Caja</h1>
            <p>
              {isOpen ? (
                <><span className="cj-estado is-abierta"><i aria-hidden="true" />Abierta</span>{current.code} en {terminalDe(current)} · {current.shift || 'Turno'} de {current.opened_by_name || 'un cajero'}{horaDe(current.opened_at) ? ` desde las ${horaDe(current.opened_at)}` : ''}</>
              ) : (
                <><span className="cj-estado"><i aria-hidden="true" />Cerrada</span>Ninguna caja abierta: el punto de venta no puede cobrar.</>
              )}
            </p>
          </div>
          <div className="cj-acciones">
            <Button title="Volver a pedir las cajas al servidor" {...cashMicroBtn(loading ? 'Actualizando...' : 'Actualizar')} onClick={loadCash} disabled={loading}>
              {MICRO_MODE ? <CashMIcon name="refresh" /> : <><NavIcon name="refresh" size={15} className={loading ? 'is-girando' : ''} /> {loading ? 'Actualizando…' : 'Actualizar'}</>}
            </Button>
            {cierreEnCabecera && (
              <Button variant="primary" onClick={() => openCloseConfirmModal()} title="Ir al arqueo para cerrar caja">
                <NavIcon name="lock" size={15} /> Cerrar caja
              </Button>
            )}
          </div>
        </header>
      )}

      {/* ── Secciones + cifras del DÍA (no del turno: por eso lo dicen) ── */}
      {!cajaMovilActiva ? (
        <div className="cj-barra">
          {navTabs}
          <dl className="cj-dia" aria-label="Cifras del día">
            {/* En Turno el panel «Cajas abiertas» ya da la cuenta: no se repite. */}
            {!(mainTab === 'caja' && cashTab === 'monitor') && <div><dt>Cajas abiertas</dt><dd>{intFmt(kpis.open_sessions ?? 0)}</dd></div>}
            <div><dt>Ventas del día</dt><dd>{money(kpis.sales_today || 0)}</dd></div>
            <div><dt>Pendientes SUNAT</dt><dd>{intFmt(kpis.sunat_pending ?? 0)}</dd></div>
            <div><dt>Diferencia del día</dt><dd>{Number(kpis.diff_today || 0) ? firmado(kpis.diff_today) : money(0)}</dd></div>
          </dl>
        </div>
      ) : (
        <div className="cj-barra cj-barra-movil">{navTabs}{alcance}</div>
      )}

      {!cajaMovilActiva && alerts.length > 0 && (
        <ul className="cj-avisos">
          {alerts.slice(0, 3).map((a, i) => (
            <li key={i} className={a.type === 'danger' ? 'is-peligro' : 'is-aviso'}>
              <NavIcon name="alert" size={14} /><span>{a.message}</span>
            </li>
          ))}
        </ul>
      )}

      {cajaMovilActiva && (
        <CajaMovil
          isOpen={isOpen}
          current={current}
          loading={loading}
          fondoInicial={fondoInicial}
          ventasEfectivo={ventasEfectivo}
          movsEfectivoNeto={movsEfectivoNeto}
          efectivoEsperado={efectivoEsperado}
          rows={rows}
          movsDelTurno={movsDelTurno}
          ventas={asArray(current.sales)}
          ultimoCierre={ultimoCierre}
          tipos={MOVEMENT_TYPE_LABELS}
          medios={METHOD_LABELS}
          abrir={{ shift, setShift, terminalCode, setTerminalCode, storeCode, setStoreCode, openingAmount, setOpeningAmount, openCash, openingCash }}
          onRetiro={() => { setMovement(m => ({ ...m, type: 'retiro', method: 'efectivo' })); setMovDrawerOpen(true); }}
          onCerrar={() => pedirCierre(current)}
          onHistorial={() => goTab('historial')}
        />
      )}

      {/* Filtrar entre cajas solo significa algo si hay varias (pantalla
          recompuesta). En la de siempre el filtro vive en su panel. */}
      {CAJA_NUEVA && mainTab==='caja' && cashTab==='monitor' && puedeVerTodas
        && (data.open_sessions || []).length > 1 && scopeBar}

      {/* ══ Turno (camino por defecto) ════════════════════════════════════
          Con caja abierta manda el efectivo que debe haber, con su resta a
          la vista; sin caja manda abrirla. Mismos estados, mismos handlers:
          solo cambia cómo se ve. */}
      {mainTab==='caja' && cashTab==='monitor' && !CAJA_NUEVA && !cajaMovilActiva && <div className="cash-clean-grid two-cols">
        {isOpen ? (
          <>
            <section className="cj-panel cj-a-efe" aria-label="Efectivo en el cajón">
              <div className="cj-efe">
                <span className="cj-etq">Debe haber en el cajón · {arqueoSesion.code}</span>
                <strong className="cj-monto">{money(efectivoEsperado)}</strong>
                <dl className="cj-cuenta">
                  <div><dt>Fondo inicial</dt><dd>{money(fondoInicial)}</dd></div>
                  <div><dt>Ventas en efectivo</dt><dd className={ventasEfectivo < 0 ? 'is-sale' : 'is-entra'}>{firmado(ventasEfectivo)}</dd></div>
                  <div><dt>Movimientos en efectivo</dt><dd className={movsEfectivoNeto < 0 ? 'is-sale' : movsEfectivoNeto > 0 ? 'is-entra' : ''}>{firmado(movsEfectivoNeto)}</dd></div>
                </dl>
                {movsPendientesEfectivo.length > 0 && (
                  <p className="cj-nota">
                    {movsPendientesEfectivo.length === 1 ? '1 movimiento' : `${intFmt(movsPendientesEfectivo.length)} movimientos`} de {money(Math.abs(montoPendienteEfectivo))} espera{movsPendientesEfectivo.length === 1 ? '' : 'n'} aprobación y todavía no cuenta{movsPendientesEfectivo.length === 1 ? '' : 'n'} aquí.
                  </p>
                )}
              </div>
              <div className="cj-medios">
                <div className="cj-sub-head">
                  <h3>Lo que espera el sistema</h3>
                  <strong>{money(totalExpected)}</strong>
                </div>
                {sumaPositiva > 0 && (
                  <span className="cj-reparto" aria-hidden="true">
                    {rows.filter(r => r.expected > 0).map(r => (
                      <span key={r.id} style={{ width: `${(r.expected / sumaPositiva) * 100}%`, background: METHOD_COLORS[r.method] || 'var(--muted)' }} />
                    ))}
                  </span>
                )}
                <ul className="cj-medios-lista">
                  {rows.map(r => (
                    <li key={r.id} className={r.expected === 0 ? 'is-cero' : ''}>
                      <i style={{ background: METHOD_COLORS[r.method] || 'var(--muted)' }} aria-hidden="true" />
                      <span>{METHOD_LABELS[r.method] || r.method}</span>
                      <small>{r.transactions ? `${intFmt(r.transactions)} op.` : ''}</small>
                      <strong>{money(r.expected)}</strong>
                    </li>
                  ))}
                </ul>
                <p className="cj-pista">El efectivo incluye el fondo inicial. Son las cifras del arqueo.</p>
              </div>
            </section>

            <section className="cj-panel cj-a-mov">
              <header className="cj-panel-head">
                <div>
                  <h3>Movimientos del turno</h3>
                  <p>{movsDelTurno.length ? `${intFmt(movsDelTurno.length)} en ${arqueoSesion.code}${+cajaChicaTotals.comision > 0 ? ` · comisiones ${money(cajaChicaTotals.comision)}` : ''}` : `Turno ${arqueoSesion.code}`}</p>
                </div>
                <button type="button" className="cj-link" onClick={() => goTab('movimientos')}>Ver tabla</button>
              </header>
              <div className="cj-cuerpo">
                {movsDelTurno.length > 0 ? (
                  <ul className="cj-movs">
                    {movsDelTurno.map(m => {
                      const monto = Number(m.amount || 0);
                      const pendiente = String(m.approval_status || '') === 'pending';
                      return (
                        <li key={m.id ?? m.code}>
                          <span className="cj-mov-hora">{horaDe(m.created_at) || '—'}</span>
                          <span className="cj-mov-txt">
                            <strong>{MOVEMENT_TYPE_LABELS[m.type] || m.type}</strong>
                            <small>{METHOD_LABELS[m.method] || m.method}{m.reason ? ` · ${m.reason}` : ''}</small>
                          </span>
                          <span className="cj-mov-monto">
                            <strong className={pendiente ? 'is-pendiente' : monto < 0 ? 'is-sale' : 'is-entra'}>{firmado(monto)}</strong>
                            {pendiente && <small>espera aprobación</small>}
                          </span>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="cj-vacio">Todavía no hay retiros, gastos ni ingresos en este turno. Cuando registres uno aparecerá aquí con su hora y su motivo.</p>
                )}
              </div>
            </section>

            <section className="cj-panel cj-a-reg">
              <header className="cj-panel-head">
                <div>
                  <h3>Registrar movimiento</h3>
                  <p>Retiro, ingreso, gasto menor o depósito, con su sustento.</p>
                </div>
              </header>
              <div className="cj-cuerpo">
                <div className="cj-form">
                  <label className="cj-campo">
                    <span>Tipo</span>
                    <select value={movement.type} onChange={e=>setMovement(m=>({...m,type:e.target.value}))}><option value="retiro">Retiro parcial</option><option value="ingreso">Ingreso adicional</option><option value="gasto">Gasto menor</option><option value="deposito_banco">Depósito bancario</option><option value="ajuste">Ajuste sustentado</option></select>
                  </label>
                  <label className="cj-campo">
                    <span>Método</span>
                    <select value={movement.method} onChange={e=>setMovement(m=>({...m,method:e.target.value}))}><option value="efectivo">Efectivo</option><option value="yape">Yape</option><option value="plin">Plin</option><option value="tarjeta">Tarjeta POS</option><option value="transferencia">Transferencia</option></select>
                  </label>
                  <label className="cj-campo">
                    <span>Monto S/</span>
                    <input type="number" step="0.01" inputMode="decimal" value={movement.amount} onChange={e=>setMovement(m=>({...m,amount:e.target.value}))} />
                  </label>
                  <label className="cj-campo">
                    <span>Voucher / referencia</span>
                    <input value={movement.reference} onChange={e=>setMovement(m=>({...m,reference:e.target.value}))} placeholder="Operación Yape/Plin/POS" />
                  </label>
                  <label className="cj-campo cj-campo-ancho">
                    <span>Motivo</span>
                    <textarea rows={2} value={movement.reason} onChange={e=>setMovement(m=>({...m,reason:e.target.value}))} />
                  </label>
                </div>
                <p className="cj-pista">Desde S/ 500 el movimiento espera el visto bueno del administrador y no cuenta en el efectivo hasta entonces.</p>
              </div>
              <div className="cj-pie">
                <Button onClick={addMovement} disabled={!isOpen}>Registrar movimiento</Button>
              </div>
            </section>

            <section className="cj-panel cj-a-caj">
              <header className="cj-panel-head">
                <div>
                  <h3>Cajas abiertas</h3>
                  <p>{openCount === 1 ? '1 caja con turno en curso' : `${intFmt(openCount)} cajas con turno en curso`}</p>
                </div>
                {alcance}
              </header>
              <div className="cj-cuerpo">
                <ul className="cj-cajas">
                  {openSessionsList.map(s => (
                    <li key={s.id}>
                      <i className="cj-punto is-abierta" aria-hidden="true" />
                      <span className="cj-caja-txt">
                        <strong>{s.code} · {terminalDe(s)}</strong>
                        <small>{s.shift} · {s.store_code || 'MATRIZ'} · fondo {money(s.opening_amount)} · {s.opened_by_name || 'Usuario'}{Number(s.user_id) === Number(currentUser?.id) ? ' (tú)' : ''}</small>
                      </span>
                      {/* Cambio de turno express: solo micro; en build normal no se monta nada */}
                      {MICRO_MODE && isOpen && (
                        <Button size="sm" className="cash-handover-btn" onClick={() => openHandover(s)}
                          title="Cambio de turno express: declara el efectivo del cajón (sin ver el esperado) y pasa la caja al siguiente cajero">
                          Cambiar turno
                        </Button>
                      )}
                      {cierrePorFila && (
                        <Button size="sm" onClick={() => pedirCierre(s)}
                          title={Number(s.user_id) === Number(currentUser?.id) ? 'Ir al cierre de caja' : (puedeCerrarAjena ? 'Cierre de caja ajena (permiso de supervisor)' : 'Solo su dueño puede cerrar esta caja')}>
                          Cerrar caja
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
                <details className="cj-otra">
                  <summary>Abrir otra caja en un terminal distinto</summary>
                  <div className="cj-abrir cj-abrir-compacto">
                    {camposApertura}
                    <Button variant="primary" onClick={openCash} disabled={openingCash}>
                      {openingCash ? 'Abriendo…' : 'Abrir caja'}
                    </Button>
                  </div>
                </details>
              </div>
            </section>
          </>
        ) : (
          <>
            <section className="cj-panel cj-a-abrir">
              <header className="cj-panel-head">
                <div>
                  <h3>Abrir caja</h3>
                  <p>El punto de venta no puede cobrar hasta que abras una. Cuenta el efectivo con el que arrancas y decláralo como fondo inicial.</p>
                </div>
              </header>
              <div className="cj-abrir">
                {camposApertura}
                <Button variant="primary" onClick={openCash} disabled={openingCash}>
                  {openingCash ? 'Abriendo…' : 'Abrir caja'}
                </Button>
              </div>
            </section>

            <section className="cj-panel cj-a-hoy">
              <header className="cj-panel-head">
                <div>
                  <h3>{conFiltroDeFecha ? 'Turnos del periodo filtrado' : 'Turnos de hoy'}</h3>
                  <p>{turnosRecientes.length ? `${intFmt(turnosRecientes.length)} turno${turnosRecientes.length === 1 ? '' : 's'}` : 'Apertura, cierre y diferencia de cada uno'}</p>
                </div>
                {alcance}
              </header>
              <div className="cj-cuerpo">
                {turnosRecientes.length > 0 ? (
                  <ul className="cj-cajas">
                    {turnosRecientes.map(s => {
                      const abierta = s.status === 'open';
                      const dif = Number(s.difference || 0);
                      return (
                        <li key={s.id}>
                          <i className={abierta ? 'cj-punto is-abierta' : 'cj-punto'} aria-hidden="true" />
                          <span className="cj-caja-txt">
                            <strong>{s.code} · {terminalDe(s)}</strong>
                            <small>{s.shift || 'Turno'} · {s.opened_by_name || 'Usuario'} · {horaDe(s.opened_at) || '—'}{s.closed_at ? `–${horaDe(s.closed_at)}` : ''}</small>
                          </span>
                          {abierta
                            ? <Badge type="success">Abierta</Badge>
                            : <span className={`cj-dif${Math.abs(dif) <= 0.05 ? ' is-ok' : ' is-mal'}`}><small>diferencia</small>{Math.abs(dif) <= 0.05 ? money(dif) : firmado(dif)}</span>}
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="cj-vacio">
                    {conFiltroDeFecha ? 'Ningún turno en las fechas del filtro del historial.' : `Hoy todavía no se abrió ninguna caja${filters.own === '1' ? ' a tu nombre' : ''}.`} Cuando cierres un turno verás aquí su diferencia, y su ticket en el historial.
                  </p>
                )}
              </div>
              <div className="cj-pie cj-pie-link">
                <button type="button" className="cj-link" onClick={() => goTab('historial')}>Ver historial de cierres</button>
              </div>
            </section>
          </>
        )}
      </div>}
      {/* ══ Inicio de Caja ══════════════════════════════════════════════════
          La pregunta que se hace el cajero no es «qué cajas hay», es «cuánto
          debería haber en el cajón y de dónde sale ese número». Por eso el
          efectivo esperado es el protagonista y va con su resta a la vista.

          Dos estados, no uno: con turno abierto manda el arqueo; sin turno
          manda abrirlo. Antes el formulario de ABRIR vivía dentro de una
          tarjeta titulada «Turno abierto», que decía lo contrario de lo que
          hacía. */}
      {mainTab==='caja' && cashTab==='monitor' && CAJA_NUEVA && !cajaMovilActiva && <div className="caja-inicio">

        {/* ── Cajas abiertas: la lista y su cierre, con sus permisos ── */}
        {/* Con UNA sola caja abierta esta fila repetía la cabecera palabra por
            palabra: mismo terminal, mismo turno, mismo cajero. Solo aparece
            cuando hay VARIAS y hay algo que distinguir; con una, su único
            contenido útil —el botón de cerrar— sube a la tarjeta del efectivo. */}
        {(data.open_sessions || (isOpen ? [current] : [])).length > 1 && (
          <section className="panel caja-turnos">
            {(data.open_sessions || [current]).map(s => (
              <div key={s.id} className="caja-turno-fila">
                <span className="caja-turno-punto" aria-hidden="true" />
                <span className="caja-turno-datos">
                  <strong>{s.code}</strong>
                  <small>{s.shift} · {s.store_code || 'MATRIZ'} · {s.terminal_code || getActiveVertical().defaultTerminal} · fondo {money(s.opening_amount)} · {s.opened_by_name || 'Usuario'}</small>
                </span>
                {MICRO_MODE && isOpen && (
                  <Button
                    size="sm"
                    className="cash-handover-btn"
                    onClick={() => openHandover(s)}
                    title="Cambio de turno express: declara el efectivo del cajón (sin ver el esperado) y pasa la caja al siguiente cajero"
                  >
                    ⇄ Cambiar turno
                  </Button>
                )}
                {isOpen && (
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => {
                      const esMia = Number(s.user_id) === Number(currentUser?.id);
                      if (!esMia && !puedeCerrarAjena) {
                        dialog.alert({
                          icon: '🔒',
                          title: 'Esta caja no es tuya',
                          text: `La abrió ${s.opened_by_name || 'otro usuario'}. Solo su dueño — o un supervisor con el permiso de cerrar cajas ajenas — puede cerrarla.`,
                        });
                        return;
                      }
                      openCloseConfirmModal(s);
                    }}
                    title={Number(s.user_id) === Number(currentUser?.id) ? 'Ir al cierre de caja' : (puedeCerrarAjena ? 'Cierre de caja ajena (permiso de supervisor)' : 'Solo su dueño puede cerrar esta caja')}
                  >
                    Cerrar turno
                  </Button>
                )}
              </div>
            ))}
          </section>
        )}

        {isOpen ? (
          <>
            {/* ══ UNA banda para el vistazo ═══════════════════════════════
                Esta pantalla se mira de reojo veinte veces por turno y se
                opera dos. Lo que se mira —cuánto debe haber— ocupaba media
                pantalla repartido en cuatro tarjetas, cada una con su borde,
                su relleno y su título: ochenta píxeles de marco por tarjeta
                para no decir nada.

                Ahora es UNA banda con las dos cifras que importan lado a lado,
                y los botones en su misma fila. El formulario de movimiento se
                usa dos veces por turno y ocupaba el bloque más alto de la
                página: se va a un panel lateral, detrás del botón que ya lo
                anunciaba. */}
            <section className="panel caja-banda">
              <div className="caja-banda-cab">
                <span className="caja-eti">{current.code}{+cajaChicaTotals.comision > 0 ? ` · comisiones ${money(cajaChicaTotals.comision)}` : ''}</span>
                <div className="caja-banda-acciones">
                  <Button size="sm" onClick={() => setMovDrawerOpen(true)} disabled={!isOpen}>
                    Registrar movimiento
                  </Button>
                  {(data.open_sessions || []).length <= 1 && (
                    <Button
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        const esMia = Number(current.user_id) === Number(currentUser?.id);
                        if (!esMia && !puedeCerrarAjena) {
                          dialog.alert({
                            icon: '🔒',
                            title: 'Esta caja no es tuya',
                            text: `La abrió ${current.opened_by_name || 'otro usuario'}. Solo su dueño — o un supervisor con el permiso de cerrar cajas ajenas — puede cerrarla.`,
                          });
                          return;
                        }
                        openCloseConfirmModal(current);
                      }}
                    >
                      Cerrar turno
                    </Button>
                  )}
                </div>
              </div>

              <div className="caja-banda-cifras">
                {/* Lo que se cuenta al cerrar */}
                <div className="caja-bloque">
                  <span className="caja-eti">Efectivo que debe haber en el cajón</span>
                  <strong className="caja-cifra-grande">{money(efectivoEsperado)}</strong>
                  <span className="caja-formula">
                    {money(fondoInicial)} de fondo
                    {ventasEfectivo !== 0 && <> + {money(ventasEfectivo)} en ventas</>}
                    {movsEfectivoNeto !== 0 && <> {movsEfectivoNeto < 0 ? '−' : '+'} {money(Math.abs(movsEfectivoNeto))} en movimientos</>}
                  </span>
                </div>

                {/* Lo que entró, por dónde entró */}
                <div className="caja-bloque">
                  <span className="caja-eti">Cobrado en el turno</span>
                  <strong className="caja-cifra-media">{money(totalExpected)}</strong>
                  {totalExpected > 0 ? (
                    <>
                      {/* Una barra apilada en vez de cuatro barras: el reparto
                          se lee de un vistazo y ocupa una línea, no ocho. */}
                      <span className="caja-barra-apilada">
                        {rows.filter(r => r.expected > 0).map(r => (
                          <span
                            key={r.id}
                            style={{
                              width: `${(r.expected / totalExpected) * 100}%`,
                              background: METHOD_COLORS[r.method] || 'var(--muted)',
                            }}
                            title={`${METHOD_LABELS[r.method] || r.method}: ${money(r.expected)}`}
                          />
                        ))}
                      </span>
                      <span className="caja-chips">
                        {rows.filter(r => r.expected > 0).map(r => (
                          <span key={r.id} className="caja-chip">
                            <span className="caja-chip-punto" style={{ background: METHOD_COLORS[r.method] || 'var(--muted)' }} />
                            {METHOD_LABELS[r.method] || r.method}
                            <strong>{money(r.expected)}</strong>
                          </span>
                        ))}
                      </span>
                    </>
                  ) : (
                    <span className="caja-formula">Todavía no se ha cobrado nada.</span>
                  )}

                  {/* «Cobrado en el turno» y «Ventas del día» son periodos
                      distintos y los dos son ciertos: este es el turno de esta
                      caja; el de la cabecera, el día calendario. Se nombra
                      para que ninguna cifra parezca contradecir a otra. */}
                  {totalExpected > 0 && (
                    <p className="caja-nota-fondo">La venta del día suma el día calendario de la empresa, no solo este turno.</p>
                  )}
                </div>
              </div>
            </section>

            {/* ══ El rastro, una línea por movimiento ══ */}
            {movsDelTurno.length > 0 && (
              <section className="panel caja-movs">
                <span className="caja-eti">Movimientos del turno · {movsDelTurno.length}{+cajaChicaTotals.comision > 0 ? ` · comisiones ${money(cajaChicaTotals.comision)}` : ''}</span>
                {movsDelTurno.slice(0, 8).map(m => {
                  const monto = Number(m.amount || 0);
                  const pendiente = String(m.approval_status || '') === 'pending';
                  return (
                    <div key={m.id} className="caja-mov-linea">
                      <strong className={monto < 0 ? 'caja-neg' : 'caja-pos'}>
                        {monto < 0 ? '−' : '+'} {money(Math.abs(monto))}
                      </strong>
                      <span className="caja-mov-que">
                        {MOVEMENT_TYPE_LABELS[m.type] || m.type} · {METHOD_LABELS[m.method] || m.method}
                      </span>
                      <span className="caja-mov-cuando">{String(m.created_at || '').slice(11, 16)}</span>
                      <span className="caja-mov-motivo">{m.reason || ''}</span>
                      {pendiente && <Badge type="warning">Espera aprobación</Badge>}
                    </div>
                  );
                })}
              </section>
            )}

            {/* ══ Comprobantes del turno ═══════════════════════════════════
                Este número NO es el KPI de la cabecera: son las ventas del
                TURNO (cash_session_id = esta caja), excluyendo anuladas,
                devueltas y NC totales — la MISMA regla del backend al
                calcular el esperado (ESTADOS_FUERA_DEL_ARQUEO). Si aquí
                entraran, el efectivo esperado de la banda no cuadraría con
                «cobrado en el turno». El desglose es a demanda: cerrado por
                defecto, se mira de reojo; se abre dos veces por turno. */}
            {Array.isArray(current.sales) && current.sales.length > 0 && (
              <section className="panel caja-ventas-turno">
                <div className="caja-ventas-cab">
                  <button
                    type="button"
                    className="caja-ventas-toggle"
                    onClick={() => setVentasTurnoAbierto(v => !v)}
                    aria-expanded={ventasTurnoAbierto}
                  >
                    <span className={`caja-ventas-flecha${ventasTurnoAbierto ? ' arriba' : ''}`} aria-hidden="true">▾</span>
                    Ventas del turno · {intFmt(ventasTurnoCount)} comprobante{ventasTurnoCount === 1 ? '' : 's'}
                  </button>
                  <strong className="caja-ventas-total">{money(ventasTurnoTotal)}</strong>
                </div>
                {ventasTurnoAbierto && (
                  <div className="caja-ventas-tabla">
                    {current.sales.map(v => {
                      const fuera = ['anulado', 'devuelto', 'nota_credito_total'].includes(String(v.status || ''));
                      const sunatPend = String(v.sunat_status || '') === 'pendiente_envio';
                      return (
                        <div key={v.id} className={`caja-venta-fila${fuera ? ' anulada' : ''}`}>
                          <span className="caja-venta-doc">{(v.document_type || 'boleta') === 'factura' ? 'F' : 'B'} {v.number || v.id}</span>
                          <span className="caja-venta-cliente">{v.customer_name || 'Cliente varios'}</span>
                          <strong className={`caja-venta-monto${fuera ? ' tachado' : ''}`}>{money(v.total)}</strong>
                          {fuera ? <Badge type="warning">anulada</Badge> : sunatPend ? <Badge type="warning">SUNAT pendiente</Badge> : <Badge type="success">OK</Badge>}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            )}

      {/* Abrir OTRA caja: secundario, y dicho con su nombre */}
            <section className="panel caja-abrir-otra">
              <details>
                <summary>Abrir otra caja en un terminal distinto</summary>
                <div className="form-grid two compact-form" style={{ marginTop: 10 }}>
                  <Field label="Turno"><select value={shift} onChange={e=>setShift(e.target.value)}><option>Mañana</option><option>Tarde</option><option>Noche</option><option>24 horas</option></select></Field>
                  <Field label="Sede"><input value={storeCode} onChange={e=>setStoreCode(e.target.value)} /></Field>
                  <Field label="Terminal (único por caja)"><input value={terminalCode} onChange={e=>setTerminalCode(e.target.value)} placeholder={showPharma ? 'BOTICA-01, BOTICA-02…' : 'CAJA-01, CAJA-02…'} /></Field>
                  <Field label="Fondo inicial S/"><input type="number" step="0.01" value={openingAmount} onChange={e=>setOpeningAmount(e.target.value)} /></Field>
                  <div className="span-all">
                    <Button variant="primary" onClick={openCash} disabled={openingCash}>
                      {openingCash ? 'Aperturando...' : 'Abrir caja'}
                    </Button>
                  </div>
                </div>
              </details>
            </section>
          </>
        ) : (
          /* ── Sin turno abierto: el vacío dice la CONSECUENCIA ── */
          <div className="caja-inicio-grid">
            <section className="panel caja-vacio">
              <h3 style={{ margin: 0 }}>No hay turno abierto</h3>
              <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
                El punto de venta no puede cobrar hasta que abras uno. Abre el turno con el
                efectivo con el que arrancas.
              </p>
              <div className="form-grid two compact-form" style={{ marginTop: 12 }}>
                <Field label="Turno"><select value={shift} onChange={e=>setShift(e.target.value)}><option>Mañana</option><option>Tarde</option><option>Noche</option><option>24 horas</option></select></Field>
                <Field label="Sede"><input value={storeCode} onChange={e=>setStoreCode(e.target.value)} /></Field>
                <Field label="Terminal (único por caja)"><input value={terminalCode} onChange={e=>setTerminalCode(e.target.value)} placeholder={showPharma ? 'BOTICA-01, BOTICA-02…' : 'CAJA-01, CAJA-02…'} /></Field>
                <Field label="Fondo inicial S/"><input type="number" step="0.01" value={openingAmount} onChange={e=>setOpeningAmount(e.target.value)} /></Field>
                <div className="span-all">
                  <Button variant="primary" onClick={openCash} disabled={openingCash}>
                    {openingCash ? 'Aperturando...' : 'Abrir turno'}
                  </Button>
                </div>
              </div>
            </section>

            {/* Qué pasó antes, sin ir a buscarlo */}
            {ultimoCierre && (
              <section className="panel caja-ultimo">
                <span className="caja-eti">Último turno cerrado</span>
                <div className="caja-ultimo-datos">
                  <strong>{ultimoCierre.shift || 'Turno'} · {ultimoCierre.opened_by_name || 'Usuario'}</strong>
                  <small>{ultimoCierre.code}</small>
                </div>
                <div className="caja-hero-pie">
                  <span><span className="caja-eti">Diferencia</span><strong className={Number(ultimoCierre.difference || 0) === 0 ? 'caja-pos' : 'caja-alerta'}>{money(ultimoCierre.difference || 0)}</strong></span>
                  <span><span className="caja-eti">Dejó en caja</span><strong>{money(ultimoCierre.opening_amount || 0)}</strong></span>
                </div>
              </section>
            )}
          </div>
        )}
      </div>}

      {/* El formulario de movimiento vive a nivel de vista, no dentro de una
          pestaña: se usa desde el Turno y desde el arqueo guiado («Extraer
          efectivo»). SOLO se monta con la puerta abierta. */}
      {(CAJA_NUEVA || esMovil) && (
        <Drawer open={movDrawerOpen} title="Registrar movimiento" width="sm" onClose={() => setMovDrawerOpen(false)}>
          <div className="form-grid two compact-form">
            <Field label="Tipo"><select value={movement.type} onChange={e=>setMovement(m=>({...m,type:e.target.value}))}><option value="retiro">Retiro parcial</option><option value="ingreso">Ingreso adicional</option><option value="gasto">Gasto menor</option><option value="deposito_banco">Depósito bancario</option><option value="ajuste">Ajuste sustentado</option></select></Field>
            <Field label="Método"><select value={movement.method} onChange={e=>setMovement(m=>({...m,method:e.target.value}))}><option value="efectivo">Efectivo</option><option value="yape">Yape</option><option value="plin">Plin</option><option value="tarjeta">Tarjeta POS</option><option value="transferencia">Transferencia</option></select></Field>
            <Field label="Monto S/"><input type="number" step="0.01" value={movement.amount} onChange={e=>setMovement(m=>({...m,amount:e.target.value}))} autoFocus /></Field>
            <Field label="Voucher / referencia"><input value={movement.reference} onChange={e=>setMovement(m=>({...m,reference:e.target.value}))} placeholder="Operación Yape/Plin/POS" /></Field>
            <div className="span-all"><Field label="Motivo"><textarea value={movement.reason} onChange={e=>setMovement(m=>({...m,reason:e.target.value}))} /></Field></div>
          </div>
          {efectoDelMovimiento && (
            <div className="caja-consecuencia" style={{ marginTop: 10 }}>
              <span>{efectoDelMovimiento}</span>
            </div>
          )}
          <div className="btn-row" style={{ marginTop: 12 }}>
            <Button onClick={() => setMovDrawerOpen(false)}>Cancelar</Button>
            <Button variant="primary" onClick={addMovement} disabled={!isOpen}>Registrar movimiento</Button>
          </div>
        </Drawer>
      )}

      {/* Arqueo guiado (solo con la puerta abierta): cuenta primero, cierra
          después. Sin la variable se monta el arqueo de siempre, línea por
          línea. «Cerrar turno e imprimir ticket» abre el MISMO modal de
          confirmación de cierre: misma observación, mismo POST, mismo
          ticket — nada del flujo probado se duplica. */}
      {mainTab==='caja' && cashTab==='arqueo' && (CAJA_NUEVA ? (
        <CajaArqueoGuiado
          arqueoSesion={arqueoSesion}
          rows={rows}
          counted={counted}
          denoms={denoms}
          setDenoms={setDenoms}
          setCounted={setCounted}
          creditSummary={creditSummary}
          closing={closingCash}
          onClose={() => openCloseConfirmModal()}
          onExtraer={() => { setMovement(m => ({ ...m, type: 'retiro', method: 'efectivo' })); setMovDrawerOpen(true); }}
        />
      ) : (
        !isOpen ? (
          <section className="cj-panel cj-vacio-panel">
            <h3>No hay caja abierta para arquear</h3>
            <p>El arqueo compara lo que cuentas con lo que el sistema espera de un turno abierto. Abre una caja en Turno y vuelve aquí cuando vayas a cerrarla.</p>
            <div><Button onClick={() => goTab('monitor')}>Ir a Turno</Button></div>
          </section>
        ) : (
          <>
            <div className="cj-arqueo">
              <section className="cj-panel cj-a-conteo">
                <header className="cj-panel-head">
                  <div>
                    <h3>Arqueo de {arqueoSesion.code}</h3>
                    <p>Escribe lo que cuentas en cada medio. El sistema ya trae lo que espera: si coincide, no cambies nada.</p>
                  </div>
                </header>
                <div className="cj-cuerpo">
                  <div className="cj-conteo" role="table" aria-label="Conteo por medio de pago">
                    <div className="cj-conteo-fila cj-conteo-cab" role="row">
                      <span role="columnheader">Medio</span>
                      <span role="columnheader">Sistema</span>
                      <span role="columnheader">Contado</span>
                      <span role="columnheader">Diferencia</span>
                    </div>
                    {rows.map(r => (
                      <div key={r.id} className="cj-conteo-fila" role="row">
                        <span className="cj-conteo-medio" role="cell">
                          <i style={{ background: METHOD_COLORS[r.method] || 'var(--muted)' }} aria-hidden="true" />
                          <strong>{METHOD_LABELS[r.method] || r.method}</strong>
                          <small>{intFmt(r.transactions)} op.</small>
                        </span>
                        <span className="cj-conteo-sis" role="cell"><small>Sistema</small>{money(r.expected)}</span>
                        <span className="cj-conteo-cont" role="cell">
                          <input type="number" step="0.01" inputMode="decimal" aria-label={`${METHOD_LABELS[r.method] || r.method} contado`}
                            value={counted[r.id]} onChange={e=>setCounted(c=>({...c,[r.id]:Number(e.target.value)||0}))} />
                        </span>
                        <span className="cj-conteo-dif" role="cell">
                          <Badge type={Math.abs(r.diff)<=0.05?'success':r.diff>0?'info':'danger'}>{r.diff>0?'+':''}{money(r.diff)}</Badge>
                        </span>
                      </div>
                    ))}
                  </div>
                  <details className="cj-denom">
                    <summary>Contar el efectivo por billetes y monedas</summary>
                    <div className="cj-denom-grid">
                      {[['b200','S/ 200'],['b100','S/ 100'],['b50','S/ 50'],['b20','S/ 20'],['b10','S/ 10'],['m5','S/ 5'],['m2','S/ 2'],['m1','S/ 1'],['c050','S/ 0.50'],['c020','S/ 0.20'],['c010','S/ 0.10']].map(([k,l]) => (
                        <label key={k} className="cj-campo">
                          <span>{l}</span>
                          <input type="number" min="0" inputMode="numeric" value={denoms[k]} onChange={e=>setDenoms(d=>({...d,[k]:e.target.value}))} />
                        </label>
                      ))}
                    </div>
                    <div className="cj-denom-pie">
                      <span>Suma de billetes y monedas <strong>{money(sumaDenominaciones)}</strong></span>
                      <Button size="sm" onClick={countedFromDenominations}>Usar como efectivo contado</Button>
                    </div>
                  </details>
                </div>
                <div
                  ref={arqueoSummaryRef}
                  tabIndex={-1}
                  className={`cj-total${Math.abs(totalDiff) <= 0.05 ? ' is-ok' : ' is-dif'}`}
                >
                  <div><span>Esperado</span><strong>{money(totalExpected)}</strong></div>
                  <div><span>Contado</span><strong>{money(totalCounted)}</strong></div>
                  <div><span>Diferencia</span><strong>{totalDiff>0?'+':''}{money(totalDiff)}</strong></div>
                </div>
              </section>

              <section className="cj-panel cj-a-cierre">
                <header className="cj-panel-head">
                  <div>
                    <h3>Notas de crédito del turno</h3>
                    <p>Solo las que tienen devolución reducen el efectivo contado.</p>
                  </div>
                </header>
                <dl className="cj-nc">
                  <div><dt>Emitidas</dt><dd>{intFmt(creditSummary.credit_note_count || 0)}</dd></div>
                  <div><dt>Total en notas</dt><dd>{money(creditSummary.credit_note_total || 0)}</dd></div>
                  <div><dt>Con devolución</dt><dd>{intFmt(creditSummary.credit_note_refund_count || 0)}</dd></div>
                  <div><dt>Devuelto en caja</dt><dd>{money(creditSummary.credit_note_refund_total || 0)}</dd></div>
                  <div className="cj-nc-ancho">
                    <dt>Ventas netas</dt>
                    <dd>{money(creditSummary.net_sales_total || 0)}</dd>
                    <small>{money(creditSummary.sales_total || 0)} en ventas − {money(creditSummary.credit_note_total || 0)} en notas</small>
                  </div>
                </dl>
                <div ref={arqueoCloseBoxRef} className="cj-cierre-caja">
                  <label className="cj-campo">
                    <span>Observación de cierre</span>
                    <textarea rows={2} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Vouchers faltantes, depósito, diferencia aprobada, incidencia POS/Yape/Plin" />
                  </label>
                  <div className="cj-adjunto">
                    <label className="cj-campo">
                      <span>Adjunto o comprobante</span>
                      <input type="file" onChange={e=>setFile(e.target.files?.[0] || null)} />
                    </label>
                    <Button size="sm" {...cashMicroBtn('Subir adjunto')} onClick={uploadAttachment}>{MICRO_MODE ? <CashMIcon name="clip" /> : 'Subir adjunto'}</Button>
                  </div>
                  <small className="cj-pista">{file ? file.name : 'Voucher POS, captura Yape/Plin, banco o sustento'}</small>
                  <Button variant="primary" onClick={() => openCloseConfirmModal()}><NavIcon name="lock" size={15} /> Cerrar caja</Button>
                </div>
              </section>
            </div>

            {creditNotes.length > 0 && (
              <DataTable
                movil={{ tituloCol: 'code', subCol: 'customer_name', valorCol: 'total', valorEtiqueta: null, bordeCol: 'refund_status' }}
                title="Notas de crédito del turno"
                rows={creditNotes}
                pageSize={8}
                searchable={false}
                columns={[
                  { key:'code', label:'NC', render:r=><><strong>{r.code || '-'}</strong><small>{r.created_at ? new Date(r.created_at).toLocaleString('es-PE') : '-'}</small></> },
                  { key:'reference_document_number', label:'Origen', render: r => (
                    <span className="cj-origen">
                      <span>{r.reference_document_number || '-'}</span>
                      {(r.reference_document_number || r.sale_id) && setView && (
                        <button
                          type="button"
                          className="cj-link"
                          onClick={e => {
                            e.stopPropagation();
                            try { sessionStorage.setItem('sales_open_search', r.reference_document_number || ''); } catch {}
                            setView('sales');
                            navigateTo('sales');
                          }}
                        >Ver</button>
                      )}
                    </span>
                  )},
                  { key:'customer_name', label:'Cliente' },
                  { key:'reason_code', label:'Motivo' },
                  { key:'operation_type', label:'Tipo' },
                  { key:'refund_status', label:'Devolución', render:r=><Badge type={r.refund_status === 'devuelto' ? 'success' : 'warning'}>{r.refund_status || '-'}</Badge> },
                  { key:'refund_method', label:'Método' },
                  { key:'total', label:'Total', render:r=>money(r.total) },
                ]}
              />
            )}
          </>
        )
      ))}

      <Modal
        open={closeConfirmOpen}
        title={`Confirmar cierre — ${arqueoSesion.code || 'caja'}`}
        width={760}
        onClose={() => setCloseConfirmOpen(false)}
        footer={
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
            <Button variant="ghost" onClick={() => setCloseConfirmOpen(false)} disabled={closingCash}>Cancelar</Button>
            <Button variant="primary" onClick={() => closeCash(closeObservation)} disabled={closingCash || !isOpen}>
              {closingCash ? 'Cerrando...' : 'Confirmar y cerrar'}
            </Button>
          </div>
        }
      >
        {/* El modal va en un portal a <body>: sus clases no cuelgan de .cj. */}
        <div className="cj-cierre">
          <dl className="cj-cierre-cifras">
            <div><dt>Esperado</dt><dd>{money(totalExpected)}</dd></div>
            <div><dt>Contado</dt><dd>{money(totalCounted)}</dd></div>
            <div className={Math.abs(totalDiff) <= 0.05 ? 'is-ok' : totalDiff > 0 ? 'is-sobra' : 'is-falta'}>
              <dt>Diferencia</dt>
              <dd>{totalDiff > 0 ? '+' : ''}{money(totalDiff)}</dd>
            </div>
          </dl>
          {rows.some(r => r.expected !== 0 || r.counted !== 0) && (
            <div className="cj-cierre-medios" role="table" aria-label="Diferencia por medio de pago">
              <div className="cj-cierre-fila cj-cierre-cab" role="row">
                <span role="columnheader">Medio</span><span role="columnheader">Sistema</span><span role="columnheader">Contado</span><span role="columnheader">Diferencia</span>
              </div>
              {rows.filter(r => r.expected !== 0 || r.counted !== 0).map(r => (
                <div key={r.id} className="cj-cierre-fila" role="row">
                  <span role="cell">{METHOD_LABELS[r.method] || r.method}</span>
                  <span role="cell">{money(r.expected)}</span>
                  <span role="cell">{money(r.counted)}</span>
                  <span role="cell" className={Math.abs(r.diff) <= 0.05 ? 'is-ok' : r.diff > 0 ? 'is-sobra' : 'is-falta'}>{r.diff > 0 ? '+' : ''}{money(r.diff)}</span>
                </div>
              ))}
            </div>
          )}
          <label className="cj-campo">
            <span>Observación final del cierre</span>
            <textarea
              value={closeObservation}
              onChange={e => setCloseObservation(e.target.value)}
              placeholder="Registra aquí la explicación final de la diferencia, voucher pendiente, retiro o incidencia."
              rows={4}
            />
          </label>
        </div>
      </Modal>

      {/* ── Cambio de turno express (solo MICRO_MODE): 2 clics, arqueo ciego ──
          Paso 1: declarar el efectivo del cajón SIN ver el esperado + elegir
          entrante. Paso 2: cierre parcial emitido (recién aquí se revela la
          diferencia) y turno del entrante ya abierto. El día global no se
          cierra: solo termina la sesión del cajero saliente. */}
      {MICRO_MODE && (
        <Modal
          open={!!hoSession}
          title={hoStep === 1 ? `Cambio de turno · ${hoSession?.code || ''}` : 'Turno cambiado'}
          width={520}
          onClose={() => { if (!hoBusy) setHoSession(null); }}
          footer={hoStep === 1 ? (
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <Button variant="ghost" onClick={() => setHoSession(null)} disabled={hoBusy}>Cancelar</Button>
              <Button variant="primary" onClick={confirmHandover} disabled={hoBusy}>
                {hoBusy ? 'Cambiando turno...' : `⇄ Cerrar y abrir turno${hoNextName ? ` de ${hoNextName.split(' ')[0]}` : ''}`}
              </Button>
            </div>
          ) : (
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
              <Button onClick={() => openCashClosureTicket(hoResult?.closed_session?.id, toast)}>Ver ticket</Button>
              <Button variant="primary" onClick={() => setHoSession(null)}>Listo, seguir vendiendo</Button>
            </div>
          )}
        >
          {hoStep === 1 ? (
            <div className="cash-handover">
              <p className="cash-handover-blind">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" focusable="false">
                  <path d="M2 2l12 12M6.7 6.8a1.9 1.9 0 0 0 2.6 2.6M4.2 4.4C2.6 5.5 1.8 8 1.8 8s2.4 4.2 6.2 4.2c1 0 1.9-.3 2.7-.7M6.9 3.9c.4-.1.7-.1 1.1-.1 3.8 0 6.2 4.2 6.2 4.2s-.6 1-1.6 2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span><b>Arqueo ciego:</b> cuenta el cajón y declara el monto sin ver el esperado del sistema. La diferencia se calcula al emitir el ticket y, si supera S/ 5, queda para aprobación del administrador.</span>
              </p>
              <Field
                label="Efectivo en el cajón S/"
                hint="Billetes + monedas contados ahora mismo. Yape, Plin y tarjeta no viven en el cajón: se concilian solos contra el sistema."
              >
                <input
                  className="cash-handover-amount"
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={hoCash}
                  onChange={e => setHoCash(e.target.value)}
                />
              </Field>
              <Field
                label="Cajero entrante"
                hint="Su turno se abre en el mismo terminal con fondo inicial = efectivo declarado."
              >
                {asArray(hoUsers).length > 0 ? (
                  <>
                    <select value={hoWho} onChange={e => setHoWho(e.target.value)}>
                      <option value="">Selecciona…</option>
                      {asArray(hoUsers).map(u => (
                        <option key={u.id} value={`u:${u.id}`}>{u.name}{u.role ? ` · ${u.role}` : ''}</option>
                      ))}
                      <option value="__otro__">Otro nombre…</option>
                    </select>
                    {hoWho === '__otro__' && (
                      <input
                        style={{ marginTop: 6 }}
                        value={hoWhoName}
                        onChange={e => setHoWhoName(e.target.value)}
                        placeholder="Nombre del cajero entrante"
                      />
                    )}
                  </>
                ) : (
                  <input
                    value={hoWhoName}
                    onChange={e => setHoWhoName(e.target.value)}
                    placeholder="Nombre del cajero entrante"
                  />
                )}
              </Field>
            </div>
          ) : (() => {
            const hoClosed = hoResult?.closed_session || {};
            const hoOpened = hoResult?.new_session || {};
            const hoDeclared = Number(hoClosed.counted_cash || 0);
            const hoDiff = Number(hoClosed.difference || 0);
            const hoTicketNo = hoClosed.closure_ticket?.ticket_number || (hoClosed.id ? `CIE-${String(hoClosed.id).padStart(8, '0')}` : '—');
            return (
              <div className="cash-handover">
                <div className="cash-handover-done">
                  <span className="cash-handover-check">✓</span>
                  <span><b>{hoClosed.code || hoSession?.code} cerrada</b> · ticket de cierre parcial <b>{hoTicketNo}</b> emitido</span>
                </div>
                <div className="cash-handover-result">
                  <div className="state-card info"><strong>Declarado</strong><p>{money(hoDeclared)}</p></div>
                  <div className="state-card info"><strong>Esperado</strong><p>{money(hoDeclared - hoDiff)}</p></div>
                  <div className={`state-card ${Math.abs(hoDiff) <= 0.05 ? 'success' : hoDiff > 0 ? 'warning' : 'danger'}`}>
                    <strong>Diferencia</strong>
                    <p>{hoDiff > 0 ? '+' : ''}{money(hoDiff)}</p>
                  </div>
                </div>
                <p className="cash-handover-note">
                  {Math.abs(hoDiff) > 5
                    ? 'La diferencia supera S/ 5: el cierre quedó pendiente de aprobación del administrador (pestaña Reportes).'
                    : 'Diferencia dentro de la tolerancia (≤ S/ 5): queda registrada en el ticket, sin aprobación.'}{' '}
                  Métodos digitales conciliados automáticamente.
                </p>
                <div className="cash-handover-next">
                  <span>⇄</span>
                  <div>
                    <strong>{hoOpened.code} abierta · {hoOpened.opened_by_name}</strong>
                    <span>{hoOpened.terminal_code} · Fondo inicial {money(hoOpened.opening_amount)} · el día global sigue abierto</span>
                  </div>
                </div>
              </div>
            );
          })()}
        </Modal>
      )}

      {mainTab==='caja' && cashTab==='movimientos' && (
        <DataTable
          title="Movimientos de caja"
          summary={`${current.code ? `Turno ${current.code}` : 'Sin caja abierta'} · las recargas Yape y de celular están en Caja chica`}
          rows={cajaMovs}
          pageSize={8}
          columns={[
            {key:'created_at',label:'Hora',render:r=>horaDe(r.created_at) || '—'},
            {key:'code',label:'Código'},
            {key:'type',label:'Tipo',render:r=>MOVEMENT_TYPE_LABELS[r.type]||r.type},
            {key:'reason',label:'Motivo'},
            {key:'method',label:'Método',render:r=>METHOD_LABELS[r.method]||r.method},
            {key:'amount',label:'Monto',render:r=><span className={Number(r.amount) < 0 ? 'cj-num is-sale' : 'cj-num is-entra'}>{firmado(r.amount)}</span>},
            {key:'approval_status',label:'Aprobación',render:r=><Badge type={r.approval_status==='pending'?'warning':r.approval_status==='rejected'?'danger':r.approval_status==='approved'?'success':'neutral'}>{APROBACION_LABELS[r.approval_status] || r.approval_status || '—'}</Badge>},
          ]}
          movil={{
            titulo: r => MOVEMENT_TYPE_LABELS[r.type] || r.type,
            sub: r => [r.code, r.reason].filter(Boolean).join(' · '),
            valor: r => money(r.amount),
            valorSub: r => METHOD_LABELS[r.method] || r.method,
            borde: r => (r.approval_status === 'pending' ? 'warning' : null),
            ocultar: ['type', 'reason', 'method', 'amount'],
          }}
        />
      )}

      {mainTab==='caja_chica' && (
        <div className="cj-chica">
          <section className="cj-panel cj-a-chica">
            <header className="cj-panel-head">
              <div>
                <h3>Caja chica</h3>
                <p>Pase de dinero de Recargas Yape y Recarga Celular · solo {current.code || 'esta caja'}</p>
              </div>
            </header>
            <dl className="cj-chica-cifras">
              <div><dt>Efectivo movido</dt><dd>{money(cajaChicaTotals.efectivo)}</dd></div>
              <div><dt>Yape movido</dt><dd>{money(cajaChicaTotals.yape)}</dd></div>
              <div><dt>Comisiones ganadas</dt><dd className="is-entra">{money(cajaChicaTotals.comision)}</dd></div>
              <div><dt>Operaciones</dt><dd>{intFmt(agentTx.length)}</dd></div>
            </dl>
            <p className="cj-nota">
              El <b>efectivo ↔ Yape</b> es el ida y vuelta del pase de dinero: sale por una cuenta y entra por
              la otra, así que <b>no suma a la venta del día</b>. Lo único que es ingreso real es la
              <b> comisión</b>, que ya entra a Caja por su propia Nota de Venta.
            </p>
          </section>
          <DataTable
            movil={{ tituloCol: 'reason', subCol: 'created_at', valorCol: 'amount', valorEtiqueta: null }} title="Movimientos recientes" rows={cajaChicaMovs} pageSize={8} columns={[
            {key:'created_at',label:'Hora',render:r=>r.created_at?new Date(r.created_at).toLocaleTimeString('es-PE',{hour:'2-digit',minute:'2-digit'}):'—'},
            {key:'reason',label:'Operación'},
            {key:'method',label:'Cuenta',render:r=>(
              <span className="cj-medio">
                <i style={{ background: r.method==='yape' ? 'var(--yape)' : r.method==='comision' ? 'var(--primary)' : 'var(--success)' }} aria-hidden="true" />
                {r.method==='yape'?'Yape':r.method==='comision'?'Comisión':'Efectivo'}
              </span>
            )},
            {key:'amount',label:'Monto',render:r=><span className={Number(r.amount) < 0 ? 'cj-num is-sale' : 'cj-num is-entra'}>{Number(r.amount)>0?'+':''}{money(r.amount)}</span>},
          ]} />
        </div>
      )}

      {mainTab==='caja' && cashTab==='historial' && (
        <div className="cj-historial">
          <section className="cj-panel cj-filtros" aria-label="Filtros del historial">
            <label className="cj-campo">
              <span>Estado</span>
              <select value={filters.status} onChange={e=>setFilters(f=>({...f,status:e.target.value}))}><option value="">Todos</option><option value="open">Abierta</option><option value="closed">Cerrada</option></select>
            </label>
            <label className="cj-campo">
              <span>Desde</span>
              <input type="date" value={filters.date_from} onChange={e=>setFilters(f=>({...f,date_from:e.target.value}))}/>
            </label>
            <label className="cj-campo">
              <span>Hasta</span>
              <input type="date" value={filters.date_to} onChange={e=>setFilters(f=>({...f,date_to:e.target.value}))}/>
            </label>
            <label className="cj-campo cj-campo-buscar">
              <span>Buscar</span>
              <input value={filters.search} onChange={e=>setFilters(f=>({...f,search:e.target.value}))} placeholder="Código, cajero o terminal" />
            </label>
            {puedeVerTodas && (
              <label className="cj-campo">
                <span>Cajas</span>
                <select value={filters.own} onChange={e=>setFilters(f=>({...f,own:e.target.value, user_id: e.target.value === '1' ? '' : f.user_id}))}><option value="">Todas</option><option value="1">Solo mis cajas</option></select>
              </label>
            )}
            {puedeVerTodas && (
              <label className="cj-campo">
                <span>Cajero</span>
                {cajeroSelect}
              </label>
            )}
            <Button onClick={loadCash}>Aplicar</Button>
          </section>
          {!puedeVerTodas && <p className="cj-pista">Ves solo tus cajas. Ver las de todos requiere la acción «Ver cajas de todos» en Accesos y roles.</p>}
          <DataTable title="Sesiones de caja" rows={sessions} pageSize={8} columns={[
            {key:'code',label:'Caja'},
            {key:'shift',label:'Turno'},
            {key:'opened_at',label:'Apertura',render:r=>r.opened_at ? fmtDate(r.opened_at) : '-'},
            {key:'opening_amount',label:'Fondo inicial',render:r=><span className="cj-num">{money(r.opening_amount)}</span>},
            {key:'opened_by_name',label:'Responsable'},
            {key:'status',label:'Estado',render:r=><Badge type={r.status==='open'?'success':'neutral'}>{ESTADO_SESION_LABELS[r.status] || r.status}</Badge>},
            {key:'difference',label:'Diferencia',render:r=><span className={Math.abs(Number(r.difference) || 0) <= 0.05 ? 'cj-num' : 'cj-num is-sale'}>{money(r.difference)}</span>},
            {key:'approval_status',label:'Aprobación',render:r=><Badge type={r.approval_status==='pending'?'warning':r.approval_status==='approved'?'success':'neutral'}>{APROBACION_LABELS[r.approval_status || 'none'] || r.approval_status}</Badge>},
            {key:'actions',label:'Acciones',render:r=><div className="row-actions"><Button size="sm" {...cashMicroBtn('Ticket')} onClick={(e)=>{e.stopPropagation();viewCloseTicket(r);}}>{MICRO_MODE ? <CashMIcon name="ticket" /> : 'Ticket'}</Button>{r.approval_status==='pending' && <Button size="sm" {...cashMicroBtn('Aprobar')} onClick={(e)=>{e.stopPropagation();approveCash(r);}}>{MICRO_MODE ? <CashMIcon name="check" /> : 'Aprobar'}</Button>}</div>},
          ]}
          movil={{
            titulo: r => `${r.code} · ${r.shift}`,
            sub: r => `${r.opened_at ? fmtDate(r.opened_at) : 'sin fecha'} · ${r.opened_by_name || 'sin responsable'}`,
            valor: r => money(r.difference),
            valorSub: () => 'diferencia',
            valorTono: r => (Math.abs(Number(r.difference) || 0) <= 0.05 ? 'muted' : 'danger'),
            borde: r => (r.approval_status === 'pending' ? 'warning' : r.status === 'open' ? 'success' : null),
            ocultar: ['shift', 'opened_at', 'opened_by_name', 'difference'],
          }} />
        </div>
      )}
    </div>
  );
}

/* ────── INVENTARIO / LOGÍSTICA / ALMACÉN — API real + lotes + kardex ────── */
/* ══════════════════════════════════════════════
   INVENTORY — LEGACY DEMO SEEDS (no se usan como persistencia)
══════════════════════════════════════════════ */

export { CashView };
