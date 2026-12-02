import { useEsMovil } from '../core/movil.js';
import React, { useState, useRef, useEffect, useMemo, useDeferredValue, useCallback } from 'react';
import { asArray } from '../lib/format.js';
import { createPortal } from 'react-dom';
import {
  Button,
} from './uiBase.jsx';


// Ícono de cerrar dibujado: el «×» tipográfico cambia de tamaño y grosor según la
// fuente del teléfono. Decorativo: el nombre lo lleva el botón (aria-label).
function IconoCerrar({ tam = 18 }) {
  return (
    <svg width={tam} height={tam} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75"
      strokeLinecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18" /></svg>
  );
}

export function Badge({ type = 'neutral', children }) {
  return <span className={`badge ${type}`}>{children}</span>;
}

export function Kpi({ title, value, detail, tone = 'neutral' }) {
  return (
    <div className={`kpi ${tone}`}>
      <span>{title}</span>
      <strong>{value}</strong>
      {detail && <small>{detail}</small>}
    </div>
  );
}

// `hint` y `error` son opcionales y aditivos: los usos existentes que solo
// pasan {label, children} se comportan igual que antes. Se agregaron para poder
// distinguir label / valor / ayuda / error, que antes se mezclaban.
export function Field({ label, children, hint, error, className = '' }) {
  return (
    <div className={`field${error ? ' field-error' : ''}${className ? ` ${className}` : ''}`}>
      <label>{label}</label>
      {children}
      {error ? <small className="field-msg field-msg-error">{error}</small>
             : hint ? <small className="field-msg">{hint}</small> : null}
    </div>
  );
}

export function UxFlowGuide({ title, description, steps = [], legal = [], mode = 'default' }) {
  return (
    <section className={`ux-flow-guide ${mode}`}>
      <div className="ux-flow-copy">
        <strong>{title}</strong>
        {description && <span>{description}</span>}
      </div>
      {steps.length > 0 && <div className="ux-flow-steps">{steps.map((step, idx) => <span key={idx}><b>{idx + 1}</b>{step}</span>)}</div>}
      {legal.length > 0 && <div className="ux-legal-strip">{legal.map((item, idx) => <em key={idx}>{item}</em>)}</div>}
    </section>
  );
}

export function UxTabGroups({ groups = [], active, onChange }) {
  return <div className="ux-tab-groups">{groups.map(group => (
    <div className="ux-tab-group" key={group.title}>
      <span className="ux-tab-group-title">{group.title}</span>
      <div className="ux-tab-row">{group.items.map(([id, label]) => <button key={id} type="button" className={active === id ? 'active' : ''} onClick={() => onChange?.(id)}>{label}</button>)}</div>
    </div>
  ))}</div>;
}

export function UxQuickFilters({ children, advanced, onApply, onClear, applyLabel = 'Aplicar filtros', activos = 0 }) {
  // En un celular esta barra se comprimía a una fila de selectores de 18px de
  // alto. Aquí se vuelve un botón que dice cuántos filtros hay puestos, y los
  // controles se abren en una hoja donde cada uno mide lo que mide un dedo.
  //
  // `activos` es opcional: sin él el botón dice «Filtros» y funciona igual. Se
  // pasa cuando la vista sabe contarlos, porque un filtro puesto y olvidado es
  // la explicación más común de «me falta un producto en la lista».
  const esMovil = useEsMovil();
  const [hoja, setHoja] = useState(false);

  if (esMovil) {
    const cerrarYAplicar = () => { setHoja(false); onApply?.(); };
    return (
      <>
        <button
          type="button"
          className={`mv-filtros-boton${activos > 0 ? ' mv-con-filtros' : ''}`}
          onClick={() => setHoja(true)}
        >
          Filtros
          {activos > 0 && <span className="mv-filtros-cuenta">{activos}</span>}
        </button>
        <HojaMovil
          open={hoja}
          title="Filtros"
          onClose={() => setHoja(false)}
          footer={<>
            {onClear && <Button onClick={() => { onClear(); setHoja(false); }}>Limpiar</Button>}
            <Button variant="primary" onClick={cerrarYAplicar}>{applyLabel}</Button>
          </>}
        >
          <div className="ux-filter-main">{children}</div>
          {advanced && <div className="ux-filter-advanced">{advanced}</div>}
        </HojaMovil>
      </>
    );
  }

  return (
    <section className="ux-filter-shell">
      <div className="ux-filter-main">{children}<div className="btn-row"><Button variant="primary" onClick={onApply}>{applyLabel}</Button>{onClear && <Button onClick={onClear}>Limpiar</Button>}</div></div>
      {advanced && <details className="ux-filter-more"><summary>Más filtros</summary><div className="ux-filter-advanced">{advanced}</div></details>}
    </section>
  );
}

// `id` / `ariaLabel` / `ariaLabelledby`: nombre accesible del campo. Sin ninguno, el
// lector de pantalla usa el placeholder («Buscar…»), que antes no se anunciaba.
export function SearchableSelect({ value, onChange, options = [], placeholder = 'Buscar...', emptyLabel = 'Sin resultados', getValue = (row) => row?.id, getLabel = (row) => row?.name, getMeta = () => '', disabled = false, onCreate = null, createLabel = (q) => `Agregar «${q}»`, freeText = false, id, ariaLabel, ariaLabelledby }) {
  const rows = asArray(options);
  const selected = rows.find(row => String(getValue(row)) === String(value));
  // freeText: lo tipeado ES el valor (combobox), sin paso de "agregar". Las
  // opciones quedan como sugerencias con scroll acotado — reemplaza a los
  // <datalist> nativos, cuyo desplegable el navegador pinta sin tope de alto.
  const [query, setQuery] = useState(selected ? getLabel(selected) : (freeText ? String(value ?? '') : ''));
  const [open, setOpen] = useState(false);
  // El menú va con position:fixed anclado al input: así escapa de cualquier
  // contenedor con overflow (los modales lo recortaban) y abre hacia arriba
  // cuando no hay espacio abajo. Al scrollear se cierra, no queda flotando.
  const wrapRef = useRef(null);
  const menuRef = useRef(null);
  const [menuPos, setMenuPos] = useState(null);
  const calcularPos = () => {
    const r = wrapRef.current?.getBoundingClientRect();
    if (!r) return null;
    const abajo = window.innerHeight - r.bottom;
    const arriba = r.top;
    const haciaArriba = abajo < 240 && arriba > abajo;
    // El ancho puede no caber a partir del borde izquierdo del campo (campo
    // pegado a la derecha, ventana estrecha). Se ajusta para que la lista
    // quede SIEMPRE dentro de la pantalla, con 8px de aire: una lista
    // cortada contra el borde no se puede leer ni pulsar.
    const aire = 8;
    const ancho = Math.min(r.width, window.innerWidth - aire * 2);
    const izquierda = Math.max(aire, Math.min(r.left, window.innerWidth - ancho - aire));
    return {
      left: izquierda, width: ancho,
      ...(haciaArriba ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }),
      maxHeight: Math.max(140, Math.min(280, (haciaArriba ? arriba : abajo) - 16)),
    };
  };
  const abrirMenu = () => {
    const pos = calcularPos();
    if (pos) setMenuPos(pos);
    setOpen(true);
  };
  // Mientras el menú está abierto se vuelve a anclar al campo cada cuadro. Hace
  // falta porque (1) el modal anima su entrada y el campo recibe el foco con el
  // modal todavía moviéndose, y (2) un ancestro con transform/filter vuelve
  // «fixed» relativo a él y no a la ventana. Se mide dónde quedó el menú de
  // verdad y se corrige la diferencia, sea cual sea la causa: antes la lista
  // salía en otro lugar de la pantalla, lejos del campo (orden OV01-000060).
  useEffect(() => {
    if (!open) return undefined;
    let raf = 0;
    const corr = { x: 0, y: 0 };
    const tick = () => {
      const pos = calcularPos();
      const m = menuRef.current?.getBoundingClientRect();
      if (pos && m) {
        corr.x += pos.left - m.left;
        corr.y += pos.top != null ? pos.top - m.top : (window.innerHeight - pos.bottom) - m.bottom;
        const ajustada = {
          ...pos,
          left: pos.left + corr.x,
          ...(pos.top != null ? { top: pos.top + corr.y } : { bottom: pos.bottom - corr.y }),
        };
        setMenuPos((previa) => (previa && ['left', 'top', 'bottom', 'width', 'maxHeight'].every((k) => Math.abs((previa[k] ?? 0) - (ajustada[k] ?? 0)) < 0.5) ? previa : ajustada));
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    // Cierra al scrollear la PÁGINA (el menú es position:fixed y quedaría
    // flotando), pero NO cuando el scroll ocurre DENTRO del propio menú —
    // antes era imposible scrollear una lista larga de opciones.
    const cerrar = (e) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) return;
      setOpen(false);
    };
    const cerrarResize = () => setOpen(false);
    window.addEventListener('scroll', cerrar, true);
    window.addEventListener('resize', cerrarResize);
    return () => { window.removeEventListener('scroll', cerrar, true); window.removeEventListener('resize', cerrarResize); };
  }, [open]);

  useEffect(() => {
    const current = rows.find(row => String(getValue(row)) === String(value));
    if (current) setQuery(getLabel(current));
    else if (freeText) setQuery(String(value ?? ''));
    else if (!value) setQuery('');
  }, [value, rows]);

  const matches = useMemo(() => {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return rows.slice(0, 30);
    return rows.filter(row => `${getLabel(row)} ${getMeta(row)}`.toLowerCase().includes(q)).slice(0, 30);
  }, [rows, query, getLabel, getMeta]);

  const choose = (row) => {
    onChange?.(getValue(row), row);
    setQuery(getLabel(row));
    setOpen(false);
  };

  return (
    <div className="searchable-select" ref={wrapRef}>
      <input
        id={id}
        aria-label={ariaLabelledby ? undefined : (ariaLabel || placeholder)}
        aria-labelledby={ariaLabelledby}
        autoComplete="off"
        disabled={disabled}
        value={query}
        onFocus={abrirMenu}
        onBlur={() => setTimeout(() => setOpen(false), 160)}
        onChange={e => { setQuery(e.target.value); if (!open) abrirMenu(); else setOpen(true); if (freeText) onChange?.(e.target.value, null); else if (!e.target.value) onChange?.('', null); }}
        placeholder={placeholder}
      />
      {value && <button type="button" className="searchable-select-clear" aria-label="Borrar selección" onClick={() => { onChange?.('', null); setQuery(''); setOpen(false); }}><IconoCerrar tam={14} /></button>}
      {open && !disabled && (
        <div ref={menuRef} className="searchable-select-menu" style={menuPos ? { position: 'fixed', left: menuPos.left, width: menuPos.width, right: 'auto', ...(menuPos.top != null ? { top: menuPos.top, bottom: 'auto' } : { bottom: menuPos.bottom, top: 'auto' }), maxHeight: menuPos.maxHeight, overflowY: 'auto', zIndex: 5000 } : undefined}>
          {matches.map(row => (
            <button type="button" key={String(getValue(row))} onMouseDown={e => e.preventDefault()} onClick={() => choose(row)}>
              <strong>{getLabel(row)}</strong>
              {getMeta(row) && <small>{getMeta(row)}</small>}
            </button>
          ))}
          {!matches.length && <div className="searchable-select-empty">{emptyLabel}</div>}
          {onCreate && String(query || '').trim()
            && !rows.some(r => String(getLabel(r) || '').toLowerCase() === String(query).trim().toLowerCase()) && (
            <button type="button" style={{ color: 'var(--primary)' }} onMouseDown={e => e.preventDefault()}
              onClick={() => { onCreate(String(query).trim()); setOpen(false); }}>
              <strong>{createLabel(String(query).trim())}</strong>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const modalStack = [];

function joinClasses(...parts) {
  return parts.filter(Boolean).join(' ');
}

// Keep a closing overlay mounted long enough for its CSS exit transition.
function useOverlayPresence(open) {
  const [present, setPresent] = useState(open);
  useEffect(() => {
    if (open) { setPresent(true); return; }
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const timer = setTimeout(() => setPresent(false), reduced ? 0 : 160);
    return () => clearTimeout(timer);
  }, [open]);
  return open || present;
}

export function Modal({
  open,
  title,
  width = 'md',
  children,
  footer,
  onClose,
  className,
  layerClassName,
  bodyClassName,
  footerClassName,
  style,
  bodyStyle,
  footerStyle,
}) {
  const present = useOverlayPresence(open);
  const snapshot = useRef({ title, children, footer });
  if (open) snapshot.current = { title, children, footer };
  const displayed = open ? { title, children, footer } : snapshot.current;
  const titleId = React.useId();
  const ref = useRef(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useEffect(() => {
    if (!present) return;
    const prev = document.activeElement;
    const id = Date.now();
    modalStack.push({ id, onClose: () => onCloseRef.current?.() });
    document.body.classList.add('modal-open');

    const focusableSelector = 'input, select, textarea, button, [tabindex]:not([tabindex="-1"])';
    setTimeout(() => {
      const active = document.activeElement;
      const activeInside = ref.current && active && ref.current.contains(active);
      if (!activeInside) {
        const first = ref.current?.querySelector(focusableSelector);
        (first || ref.current)?.focus?.();
      }
    }, 0);

    const onKey = (e) => {
      if (e.key === 'Tab' && modalStack[modalStack.length - 1]?.id === id) {
        const nodes = Array.from(ref.current?.querySelectorAll(focusableSelector) || []).filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
        const first = nodes[0], last = nodes[nodes.length - 1];
        if (!first) { e.preventDefault(); ref.current?.focus(); }
        else if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
      if (e.key === 'Escape') {
        const top = modalStack[modalStack.length - 1];
        if (top?.id === id) top.onClose?.();
      }
    };
    window.addEventListener('keydown', onKey);

    return () => {
      const idx = modalStack.findIndex(m => m.id === id);
      if (idx !== -1) modalStack.splice(idx, 1);
      if (modalStack.length === 0) document.body.classList.remove('modal-open');
      window.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, [present]);

  if (!present) return null;
  const content = (
    <div
      className={joinClasses('modal-layer', layerClassName)}
      data-state={open ? 'open' : 'closing'}
      role="presentation"
      onMouseDown={(e) => e.target.classList.contains('modal-layer') && onCloseRef.current?.()}
    >
      <section
        ref={ref}
        tabIndex="-1"
        className={joinClasses('modal-card', width, className)}
        style={style}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="modal-head">
          <h3 id={titleId}>{displayed.title}</h3>
          <button type="button" className="icon-btn" onClick={() => onCloseRef.current?.()} aria-label="Cerrar"><IconoCerrar /></button>
        </header>
        <div className={joinClasses('modal-body', bodyClassName)} style={bodyStyle}>{displayed.children}</div>
        {displayed.footer && <footer className={joinClasses('modal-foot', footerClassName)} style={footerStyle}>{displayed.footer}</footer>}
      </section>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
}

export function Drawer({ open, title, width = 'md', children, onClose }) {
  const present = useOverlayPresence(open);
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!present) return null;
  return (
    <div className="drawer-layer" data-state={open ? 'open' : 'closing'} role="presentation"
      onMouseDown={(e) => e.target.classList.contains('drawer-layer') && onClose?.()}>
      <aside className={`drawer-card drawer-${width}`} role="dialog" aria-modal="true" aria-label={title}>
        <header className="drawer-head">
          <h3>{title}</h3>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar"><IconoCerrar /></button>
        </header>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>
  );
}

function InlineEditPanel({ show, children, onClose }) {
  if (!show) return null;
  return (
    <tr className="inline-edit-row">
      <td colSpan={99}>
        <div className="inline-edit-panel">
          <div className="inline-edit-head">
            <span>Editar registro</span>
            <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar edición"><IconoCerrar /></button>
          </div>
          <div className="inline-edit-body">{children}</div>
        </div>
      </td>
    </tr>
  );
}

/**
 * Esqueleto de tabla — lo que se pinta MIENTRAS viaja la petición. Sin esto,
 * una vista cuyo estado vacío exige `!loading` y cuya tabla exige `rows.length`
 * deja la pantalla en blanco entre ambas, y en una conexión de tienda eso se
 * lee como «no funciona». Respeta prefers-reduced-motion vía CSS.
 */
export function TableSkeleton({ rows = 6, label = 'Cargando…' }) {
  return (
    <section className="table-card" aria-busy="true" aria-live="polite">
      <span className="sr-only">{label}</span>
      <div className="pjg-skel-rows">
        {Array.from({ length: rows }, (_, i) => (
          <div className="pjg-skel-row" key={i}>
            <span className="pjg-skel" style={{ width: `${38 - (i % 3) * 7}%` }} />
            <span className="pjg-skel" style={{ width: '16%' }} />
            <span className="pjg-skel" style={{ width: `${26 - (i % 2) * 6}%` }} />
          </div>
        ))}
      </div>
    </section>
  );
}

/* ═══════════════════════════════════════════════════════════════════════════
   LA CAPA MÓVIL — hoja inferior, lista de tarjetas y acciones de fila.

   Estas tres piezas son las que convierten las 124 vistas sin reescribirlas:
   casi todas son la misma pantalla —una tabla con filtros arriba y botones por
   fila— así que se convierte el patrón una vez.
   ═══════════════════════════════════════════════════════════════════════════ */

/**
 * Hoja que sube desde abajo, donde está el pulgar.
 *
 * Por dentro es el `Modal` del sistema con otra piel: hereda la trampa de foco,
 * el cierre con Escape, el apilado y el portal. Escribir una capa nueva habría
 * significado rehacer justo la parte difícil para ganar una animación.
 */
export function HojaMovil({ open, title, children, footer, onClose, menu = false, className }) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      className={joinClasses('mv-hoja', className)}
      bodyClassName={joinClasses('mv-hoja-cuerpo', menu && 'mv-hoja-menu')}
      footerClassName="mv-hoja-pie"
      footer={footer}
    >
      <span className="mv-asa" aria-hidden="true" />
      {children}
    </Modal>
  );
}

/** Una línea que dice cómo está la pantalla y desde cuándo. */
export function TiraEstado({ tono = 'muted', children, derecha }) {
  return (
    <div className={`mv-tira mv-tono-${tono}`}>
      <span className="mv-punto-estado" aria-hidden="true" />
      <span>{children}</span>
      {derecha && <span className="mv-tira-dcha">{derecha}</span>}
    </div>
  );
}

/**
 * Una acción visible y el resto en un menú CON SU NOMBRE ESCRITO.
 *
 * `acciones`: [{ etiqueta, onClick, peligro, disabled }]. La primera se queda a
 * la vista porque es la que se usa casi siempre; las demás caben en la hoja. Un
 * icono suelto sin texto, en un mostrador con cola, no se adivina.
 */
export function AccionesFila({ acciones = [], etiquetaMenu = 'Más acciones', suave = false }) {
  const lista = asArray(acciones).filter(Boolean);
  const [abierto, setAbierto] = useState(false);
  if (!lista.length) return null;
  const [primera, ...resto] = lista;
  return (
    <div className="mv-acciones">
      <button
        type="button"
        className={joinClasses('mv-accion-primaria', (suave || primera.suave) && 'mv-suave')}
        onClick={primera.onClick}
        disabled={primera.disabled}
      >
        {primera.etiqueta}
      </button>
      {resto.length > 0 && (
        <>
          <button type="button" className="mv-mas-acciones" aria-label={etiquetaMenu} onClick={() => setAbierto(true)}>⋯</button>
          <HojaMovil open={abierto} title={etiquetaMenu} onClose={() => setAbierto(false)} menu>
            <div className="mv-menu">
              {resto.map((a, i) => (
                <button
                  key={i}
                  type="button"
                  className={a.peligro ? 'mv-peligro' : undefined}
                  disabled={a.disabled}
                  onClick={() => { setAbierto(false); a.onClick?.(); }}
                >
                  {a.etiqueta}
                </button>
              ))}
            </div>
          </HojaMovil>
        </>
      )}
    </div>
  );
}

/* Columnas que no son un dato sino los botones de la fila. */
/* El sistema mezcla los dos idiomas en las claves: `actions`, `acciones`,
   `_acciones`, `acc`, `ver`. Las cinco formas están en el código hoy, así que
   las cinco van aquí — reconocer solo las españolas dejaba los botones de fila
   convertidos en un campo sin etiqueta dentro de la tarjeta. */
const COLUMNA_DE_ACCIONES = /^(_?acciones?|_?actions?|acc|acts?|opciones|_?ops?|ver)$/i;
const esColumnaDeAcciones = (c) => COLUMNA_DE_ACCIONES.test(String(c?.key || '')) || c?.accionesMovil === true;

/* La casilla de marcar, cuando la tabla permite selección en bloque. Va al
   lado del título, no como un campo más: es un control, no un dato. */
const COLUMNA_DE_SELECCION = /^(select|selec|marcar|marca|check|sel|_sel)$/i;
const esColumnaDeSeleccion = (c) => COLUMNA_DE_SELECCION.test(String(c?.key || ''));

/* Lo que en una fila de este sistema suele ser LA cifra: el total, el saldo, el
   stock. Se busca por el final porque en casi todas las tablas el importe va a
   la derecha del todo. */
const CLAVE_DE_IMPORTE = /(^|_)(total|monto|amount|importe|precio|price|saldo|deuda|subtotal|neto|diferencia|diff|stock|qty|cantidad|unidades|balance|pagado|pendiente|utilidad|margen)($|_)/i;

function columnaDeImporte(cols) {
  for (let i = cols.length - 1; i >= 0; i--) {
    const c = cols[i];
    if (CLAVE_DE_IMPORTE.test(String(c.key || '')) || CLAVE_DE_IMPORTE.test(String(c.label || ''))) return c;
  }
  return null;
}

/* Los tonos que una insignia puede declarar y que significan algo. `neutral` no
   entra: pintar un filo gris en cada tarjeta es no decir nada, más ruido. */
const TONOS_CON_SIGNIFICADO = new Set(['danger', 'warning', 'success', 'info']);

/**
 * Busca un `<Badge type="...">` dentro de lo que devolvió un `render`.
 *
 * Así el filo de color de la tarjeta sale de la MISMA insignia que la tabla ya
 * pintaba. No hay que declarar el estado dos veces y, sobre todo, no se pueden
 * separar: si alguien cambia la regla de la insignia, el filo la sigue.
 */
function tonoDeNodo(nodo, prof = 0) {
  if (nodo == null || prof > 5) return null;
  if (Array.isArray(nodo)) {
    for (const n of nodo) { const t = tonoDeNodo(n, prof + 1); if (t) return t; }
    return null;
  }
  if (!React.isValidElement(nodo)) return null;
  if (nodo.type === Badge && TONOS_CON_SIGNIFICADO.has(nodo.props?.type)) return nodo.props.type;
  return tonoDeNodo(nodo.props?.children, prof + 1);
}

/** El valor de una celda, con su `render` si lo tiene. */
function celda(columna, fila) {
  if (!columna) return null;
  return columna.render ? columna.render(fila) : fila?.[columna.key];
}

/* Una celda vacía no merece una línea en la tarjeta: en 390px cada línea
   cuesta, y «Lote: —» no dice nada que el hueco no dijera igual. */
const tieneAlgo = (v) => !(v === null || v === undefined || v === '' || v === '—' || v === '-');

/**
 * La tabla convertida en lista de tarjetas.
 *
 * Sin `movil`, la conversión es automática: la primera columna es el título y
 * el resto pasa a pares «qué es / cuánto vale», uno por línea. Eso ya deja
 * usable cualquier tabla del sistema sin tocar su vista. Con `movil` se afina
 * cuál es el título, cuál el importe grande y qué estado pinta el filo.
 */
export function ListaMovil({
  rows = [], columns = [], movil = {},
  selectedId, onSelectRow, renderInlineEdit,
  vacio = 'Sin resultados con el filtro actual.',
  camposVisibles = 3,
}) {
  const filas = asArray(rows);
  const cols = asArray(columns);
  const [desplegadas, setDesplegadas] = useState(() => new Set());

  const colAcciones = cols.find(esColumnaDeAcciones);
  const colSeleccion = cols.find(esColumnaDeSeleccion);
  const colsDato = cols.filter(c => !esColumnaDeAcciones(c) && !esColumnaDeSeleccion(c));
  const porClave = (k) => (k == null ? null : colsDato.find(c => String(c.key) === String(k)) || null);

  // Una vista puede decir QUÉ COLUMNA es el título, el subtítulo, la cifra o el
  // estado — `tituloCol`, `subCol`, `valorCol`, `bordeCol`— en vez de volver a
  // escribir cómo se formatea. La tarjeta usa el `render` de esa columna, así
  // que el importe sale con su `money()` y la fecha con su `fmtDate()`, sin un
  // segundo sitio donde la misma regla pueda separarse del original.
  // Con `titulo` en función, la primera columna sigue saliendo del bloque de
  // campos: es lo que esa función está reescribiendo. Sin esto, Inventario
  // enseñaba «Medicamento: LEVOTIROXINA…» justo debajo de «LEVOTIROXINA…».
  const colTitulo = porClave(movil.tituloCol) || colsDato[0];
  const tituloPropio = typeof movil.titulo === 'function';
  // Y si no dice nada, se arma sola: la cifra sale de la columna que más se
  // parece a un importe, el subtítulo de la siguiente al título. Es lo que
  // deja usable una tabla que nadie ha mirado todavía.
  const restoAuto = colsDato.filter(c => c !== colTitulo);
  // `sinValor` y `sinSub` son para las tablas donde no hay ninguna cifra que
  // merezca el sitio grande —un listado de alertas, una auditoría—: adivinar
  // una las llenaría de números que no significan nada.
  const colImporte = (movil.valor || movil.sinValor) ? null
    : (porClave(movil.valorCol) || columnaDeImporte(restoAuto));
  const colSub = (movil.sub || movil.sinSub) ? null
    : (porClave(movil.subCol)
       || (colsDato.length >= 4 && restoAuto[0] !== colImporte ? restoAuto[0] : null));
  const colBorde = porClave(movil.bordeCol);
  // La primera columna SIEMPRE sale del bloque de campos: o es el título, o es
  // lo que `movil.titulo` está reescribiendo. Repetirla debajo —«Producto:
  // Paracetamol 500 mg» justo bajo el título «Paracetamol 500 mg»— gasta una
  // línea de las pocas que caben y hace dudar de si son dos cosas distintas.
  //
  // `ocultar` es para el resto: las columnas que la cabecera ya enseña como
  // importe o como subtítulo. Sin ella, una tarjeta con `valor: r => r.stock`
  // enseñaba el stock dos veces.
  const ocultas = new Set(asArray(movil.ocultar).map(String));
  const colsResto = colsDato.filter(c =>
    c !== colTitulo && c !== colImporte && c !== colSub && !ocultas.has(String(c.key)));

  if (!filas.length) return <div className="mv-vacio">{vacio}</div>;

  return (
    <div className="mv-lista">
      {filas.map((fila, idx) => {
        const clave = fila?.id ?? idx;
        const elegida = selectedId !== undefined && fila?.id === selectedId;
        const abierta = desplegadas.has(clave);

        const titulo = tituloPropio ? movil.titulo(fila) : celda(colTitulo, fila);
        const sub = movil.sub ? movil.sub(fila) : (colSub ? celda(colSub, fila) : null);
        const valor = movil.valor ? movil.valor(fila) : (colImporte ? celda(colImporte, fila) : null);
        const valorSub = movil.valorSub ? movil.valorSub(fila)
          : (movil.valorEtiqueta !== undefined ? movil.valorEtiqueta
             : (!movil.valor && colImporte ? colImporte.label : null));
        const tono = (movil.valorTono && movil.valorTono(fila)) || 'neutral';

        const campos = colsResto
          .map(c => ({ etiqueta: c.label, valor: celda(c, fila), key: c.key }))
          .filter(c => tieneAlgo(c.valor));

        // El filo de color sale de la insignia que la propia fila ya declaraba.
        // Si nadie declara ninguna, no se pinta: un filo gris en cada tarjeta
        // es ruido, no información.
        const borde = movil.borde ? movil.borde(fila)
          : (colBorde ? tonoDeNodo(celda(colBorde, fila))
             : campos.reduce((t, c) => t || tonoDeNodo(c.valor), null));
        const visibles = abierta ? campos : campos.slice(0, camposVisibles);
        const ocultos = campos.length - visibles.length;

        return (
          <article
            key={clave}
            data-row-id={fila?.id ?? undefined}
            className={joinClasses(
              'mv-tarjeta',
              borde && `mv-borde-${borde}`,
              elegida && 'mv-elegida',
              onSelectRow && 'mv-pulsable',
            )}
            onClick={onSelectRow ? () => onSelectRow(elegida ? null : fila) : undefined}
          >
            <div className="mv-cabeza">
              {colSeleccion && (
                <span className="mv-sel" onClick={(e) => e.stopPropagation()}>{celda(colSeleccion, fila)}</span>
              )}
              <div className="mv-titulo">
                {titulo}
                {sub && <span className="mv-sub">{sub}</span>}
              </div>
              {tieneAlgo(valor) && (
                <div className={joinClasses('mv-valor', tono !== 'neutral' && `mv-tono-${tono}`)}>
                  {valor}
                  {tieneAlgo(valorSub) && <span className="mv-valor-sub">{valorSub}</span>}
                </div>
              )}
            </div>

            {visibles.length > 0 && (
              <dl className="mv-campos">
                {visibles.map(c => (
                  // Una columna sin cabecera —las hay: la insignia de «con
                  // receta», el candado de bloqueo— no tiene nada que poner a
                  // la izquierda. Con el `<dt>` vacío el valor quedaba flotando
                  // solo contra el margen derecho, como si le faltara algo.
                  <div className={joinClasses('mv-campo', !tieneAlgo(c.etiqueta) && 'mv-sin-etiqueta')} key={c.key}>
                    {tieneAlgo(c.etiqueta) && <dt>{c.etiqueta}</dt>}
                    <dd>{c.valor}</dd>
                  </div>
                ))}
              </dl>
            )}

            {ocultos > 0 && (
              <button
                type="button"
                className="mv-ver-mas"
                onClick={(e) => {
                  e.stopPropagation();
                  setDesplegadas(prev => {
                    const s = new Set(prev);
                    if (s.has(clave)) s.delete(clave); else s.add(clave);
                    return s;
                  });
                }}
              >
                {abierta ? 'Ver menos' : `Ver ${ocultos} dato${ocultos === 1 ? '' : 's'} más`}
              </button>
            )}

            {colAcciones && (
              <div className="mv-acciones-libres" onClick={(e) => e.stopPropagation()}>
                {celda(colAcciones, fila)}
              </div>
            )}

            {renderInlineEdit && elegida && (
              <div className="mv-editor" onClick={(e) => e.stopPropagation()}>{renderInlineEdit(fila)}</div>
            )}
          </article>
        );
      })}
    </div>
  );
}

export function DataTable({ title, rows, columns, pageSize = 10, pageSizeOptions = [8, 10, 15, 25], searchable = true, actions, summary,
                     selectedId, onSelectRow, renderInlineEdit, sizeInFooter = false, compact = false, toolbarLeft = null, allowAll = false,
                     movil = null, sinTarjetas = false, memoria = null, enfocarId = null, sinPaginacion = false }) {
  // Garantiza que el tamaño inicial siempre sea una opción válida del selector
  // (evita que el <select> muestre un valor en blanco si pageSize no está listado).
  const sizeOptions = pageSizeOptions.includes(pageSize) ? pageSizeOptions : [...pageSizeOptions, pageSize].sort((a, b) => a - b);
  rows = asArray(rows);
  columns = asArray(columns);
  // `memoria`: clave para recordar búsqueda, página (en la sesión) y filas por página
  // (en el equipo). Así volver de editar un registro no regresa a la página 1 con 15 filas.
  const leerMem = (almacen, k, def) => { if (!memoria) return def; try { const v = JSON.parse(window[almacen].getItem(`dt:${memoria}:${k}`)); return v ?? def; } catch { return def; } };
  const [query, setQuery] = useState(() => leerMem('sessionStorage', 'q', ''));
  const [page, setPage] = useState(() => leerMem('sessionStorage', 'page', 1));
  const [size, setSize] = useState(() => { const v = leerMem('localStorage', 'size', pageSize); return (v === 0 && allowAll) || sizeOptions.includes(v) ? v : pageSize; });
  useEffect(() => {
    if (!memoria) return;
    try {
      sessionStorage.setItem(`dt:${memoria}:q`, JSON.stringify(query));
      sessionStorage.setItem(`dt:${memoria}:page`, JSON.stringify(page));
      localStorage.setItem(`dt:${memoria}:size`, JSON.stringify(size));
    } catch { /* modo privado: no se recuerda, sin más */ }
  }, [memoria, query, page, size]);
  const hasHeading = Boolean(title || summary || toolbarLeft);

  // Texto de búsqueda precalculado. Antes se serializaba el objeto entero de
  // cada fila en cada pulsación de tecla; ahora se hace una vez por conjunto de
  // filas, y solo si alguien escribe. Las tablas que nadie busca no pagan nada.
  const henoRef = useRef({ origen: null, datos: null });
  // La letra entra al instante; la lista se filtra un tic después. Con miles
  // de filas en un teléfono, filtrar en cada pulsación trababa el teclado.
  const queryDiferida = useDeferredValue(query);
  const filtered = useMemo(() => {
    if (!queryDiferida.trim()) return rows;
    const q = queryDiferida.toLowerCase();
    if (henoRef.current.origen !== rows) {
      henoRef.current = { origen: rows, datos: rows.map(row => Object.values(row).join(' ').toLowerCase()) };
    }
    const heno = henoRef.current.datos;
    const out = [];
    for (let i = 0; i < rows.length; i++) {
      if (heno[i].includes(q)) out.push(rows[i]);
    }
    return out;
  }, [rows, queryDiferida]);

  // size 0 = «Todos»: una sola página con todas las filas. `sinPaginacion` fija
  // ese modo y quita los botones: la lista entera, de corrido.
  const effSize = size === 0 || sinPaginacion ? Math.max(filtered.length, 1) : size;
  const pages = Math.max(1, Math.ceil(filtered.length / effSize));
  const start = (page - 1) * effSize;
  const visible = filtered.slice(start, start + effSize);

  // Con filas aún vacías (cargando) no se toca la página recordada.
  useEffect(() => { if (rows.length && page > pages) setPage(1); }, [pages, page, rows.length]);

  // `enfocarId`: al volver de editar, ir a la página donde quedó ese registro, llevarlo a
  // la vista y resaltarlo un momento. Una sola vez por id.
  const enfocadoRef = useRef(null);
  useEffect(() => {
    if (enfocarId == null || enfocadoRef.current === enfocarId || !filtered.length) return;
    const i = filtered.findIndex((r) => String(r?.id) === String(enfocarId));
    if (i < 0) return;
    enfocadoRef.current = enfocarId;
    const destino = Math.floor(i / effSize) + 1;
    if (destino !== page) setPage(destino);
    let intentos = 0;
    const buscar = () => {
      const el = document.querySelector(`[data-row-id="${CSS.escape(String(enfocarId))}"]`);
      if (el) {
        el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        el.classList.add('dt-enfocada');
        setTimeout(() => el.classList.remove('dt-enfocada'), 2600);
      } else if (intentos++ < 20) requestAnimationFrame(buscar);
    };
    requestAnimationFrame(buscar);
  }, [enfocarId, filtered, effSize]); // eslint-disable-line react-hooks/exhaustive-deps
  const handleSearch = (e) => { setQuery(e.target.value); setPage(1); };

  // En pantalla angosta la tabla se sirve como lista de tarjetas. Se decide en
  // JavaScript y no con CSS a propósito: una tabla y una lista no son el mismo
  // marcado, y pintar las dos para esconder una duplica el DOM de cada pantalla
  // con datos. En una t3a.small con 2 GiB eso se nota.
  //
  // `sinTarjetas` existe para las pocas tablas donde la rejilla ES el dato —una
  // matriz de turnos, un comparativo columna a columna— y partirla en fichas la
  // haría ilegible. Ahí se deja la tabla y se desplaza de lado, a sabiendas.
  const esMovil = useEsMovil();
  const enTarjetas = esMovil && !sinTarjetas;

  return (
    <section className={`table-card${compact ? ' table-compact' : ''}${enTarjetas ? ' mv-en-tarjetas' : ''}`}>
      <div className="table-toolbar">
        {hasHeading && (
          <div style={toolbarLeft ? { display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', minWidth:0 } : undefined}>
            {title && <h3>{title}</h3>}
            {summary && <p>{summary}</p>}
            {toolbarLeft}
          </div>
        )}
        <div className="table-actions">
          {searchable && (
            <div className="search-wrap">
              <input className="search-input" type="search" value={query} onChange={handleSearch} placeholder="Buscar..." aria-label={typeof title === 'string' && title ? `Buscar en ${title}` : 'Buscar en la tabla'} />
              {query && <button className="search-clear" onClick={() => { setQuery(''); setPage(1); }}>×</button>}
            </div>
          )}
          {!sizeInFooter && (
            <select aria-label="Filas por página" value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(1); }}>
              {sizeOptions.map((o) => <option key={o} value={o}>{o}</option>)}
            </select>
          )}
          {actions}
        </div>
      </div>
      {enTarjetas ? (
        <ListaMovil
          rows={visible}
          columns={columns}
          movil={movil || {}}
          selectedId={selectedId}
          onSelectRow={onSelectRow}
          renderInlineEdit={renderInlineEdit}
        />
      ) : (
      <div className="table-scroll">
        <table className="std-table">
          <thead>
            <tr>{columns.map(c => <th key={c.key} style={{ width: c.width }}>{c.label}</th>)}</tr>
          </thead>
          <tbody>
            {visible.map((row, idx) => {
              const isSelected = selectedId !== undefined && row.id === selectedId;
              return (
                <React.Fragment key={row.id ?? idx}>
                  <tr
                    data-row-id={row.id ?? undefined}
                    className={isSelected ? 'row-selected' : ''}
                    onClick={() => onSelectRow && onSelectRow(isSelected ? null : row)}
                    style={{ cursor: onSelectRow ? 'pointer' : 'default' }}
                  >
                    {columns.map(c => <td key={c.key} data-col={c.key}>{c.render ? c.render(row) : row[c.key]}</td>)}
                  </tr>
                  {renderInlineEdit && (
                    <InlineEditPanel show={isSelected} onClose={() => onSelectRow?.(null)}>
                      {isSelected ? renderInlineEdit(row) : null}
                    </InlineEditPanel>
                  )}
                </React.Fragment>
              );
            })}
            {!visible.length && (
              <tr><td className="empty" colSpan={columns.length}>Sin resultados con el filtro actual.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      )}
      <div className="pagination-bar">
        <span>{sinPaginacion ? `${filtered.length} resultado${filtered.length === 1 ? '' : 's'}` : visible.length ? `${start + 1}–${Math.min(start + effSize, filtered.length)} de ${filtered.length}` : '0 resultados'}</span>
        {!sinPaginacion && <div className="pagination-buttons">
          {sizeInFooter && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, marginRight: 8, fontSize: 12, color: 'var(--muted)' }}>
              Filas
              <select aria-label="Filas por página" value={size} onChange={(e) => { setSize(Number(e.target.value)); setPage(1); }}>
                {sizeOptions.map((o) => <option key={o} value={o}>{o}</option>)}
                {allowAll && <option value={0}>Todos</option>}
              </select>
            </label>
          )}
          <Button size="sm" onClick={() => setPage(1)} disabled={page === 1}>«</Button>
          <Button size="sm" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}>‹</Button>
          <span className="page-indicator">{page} / {pages}</span>
          <Button size="sm" onClick={() => setPage(p => Math.min(pages, p + 1))} disabled={page === pages}>›</Button>
          <Button size="sm" onClick={() => setPage(pages)} disabled={page === pages}>»</Button>
        </div>}
      </div>
    </section>
  );
}

/* ══════════════════════════════════════════════════════════════════════════
   DIÁLOGOS DEL SISTEMA — REGLA DE UI
   ──────────────────────────────────────────────────────────────────────────
   NO usar window.alert / window.confirm / window.prompt en la aplicación.
   Los diálogos nativos rompen la identidad visual, no se pueden estilar, se
   ven distinto en cada navegador y en móvil salen como pop-up del sistema.

   Uso (mismo patrón que useToast):

       const { dialog, dialogEl } = useDialog();
       ...
       const nombre = await dialog.prompt({ title: 'Nuevo cliente', label: 'Nombre' });
       if (nombre === null) return;            // canceló
       const ok = await dialog.confirm({ title: '¿Eliminar?', danger: true });
       await dialog.alert({ title: 'Listo', text: 'Se guardó.' });
       ...
       return (<>{dialogEl}   ...resto de la vista... </>);

   Devuelven una promesa: prompt → string | null, confirm → bool, alert → true.
   ══════════════════════════════════════════════════════════════════════════ */
export function useDialog() {
  const [state, setState] = useState(null);   // { kind, opts, resolve }
  const [value, setValue] = useState('');
  const inputRef = useRef(null);

  const open = useCallback((kind, opts = {}) => new Promise(resolve => {
    setValue(opts.defaultValue != null ? String(opts.defaultValue) : '');
    setState({ kind, opts, resolve });
  }), []);

  const dialog = useMemo(() => ({
    alert:   opts => open('alert', typeof opts === 'string' ? { text: opts } : opts),
    confirm: opts => open('confirm', typeof opts === 'string' ? { text: opts } : opts),
    prompt:  opts => open('prompt', typeof opts === 'string' ? { label: opts } : opts),
  }), [open]);

  useEffect(() => {
    if (state?.kind === 'prompt') {
      const t = setTimeout(() => { inputRef.current?.focus(); inputRef.current?.select(); }, 60);
      return () => clearTimeout(t);
    }
  }, [state]);

  const close = (result) => { state?.resolve(result); setState(null); };

  const o = state?.opts || {};
  const isPrompt = state?.kind === 'prompt';
  const isAlert  = state?.kind === 'alert';

  const dialogEl = (
    <Modal
      open={!!state}
      title={o.title || (isAlert ? 'Aviso' : isPrompt ? 'Ingresa un valor' : 'Confirmar')}
      width={o.width || 'sm'}
      // Para abrir el diálogo desde una capa propia más alta que .modal-layer
      // (p. ej. el detalle SUNAT, .dd-overlay a z-index 100000).
      layerClassName={o.layerClassName}
      onClose={() => close(isPrompt ? null : false)}
      footer={
        <>
          {!isAlert && (
            <Button onClick={() => close(isPrompt ? null : false)}>
              {o.cancelText || 'Cancelar'}
            </Button>
          )}
          <Button
            variant={o.danger ? 'danger' : 'primary'}
            onClick={() => close(isPrompt ? value : true)}
          >
            {o.confirmText || (isAlert ? 'Entendido' : isPrompt ? 'Guardar' : 'Confirmar')}
          </Button>
        </>
      }
    >
      {o.icon && <div style={{ fontSize: 30, textAlign: 'center', marginBottom: 8 }}>{o.icon}</div>}
      {o.text && <p style={{ margin: '0 0 12px', lineHeight: 1.6, whiteSpace: 'pre-line' }}>{o.text}</p>}
      {isPrompt && (
        <Field label={o.label || 'Valor'}>
          <input
            ref={inputRef}
            type={o.type || 'text'}
            value={value}
            placeholder={o.placeholder || ''}
            onChange={e => setValue(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') close(value); }}
          />
        </Field>
      )}
      {o.hint && <p style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--muted)' }}>{o.hint}</p>}
    </Modal>
  );

  return { dialog, dialogEl };
}

// Del armazón (exportados en línea allí): las vistas los siguen pidiendo aquí.
export {
  Button,
  useToast,
  ToastContainer,
} from './uiBase.jsx';
