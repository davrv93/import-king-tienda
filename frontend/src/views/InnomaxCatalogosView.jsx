// INNOMAX · Catálogos operativos — clientes, sedes y equipos.
//
// Las tres pantallas leen EXACTAMENTE los mismos cuatro catálogos
// (/innomax/sedes, /sistemas, /equipos, /mantenimientos) y solo cambian el eje
// por el que agrupan. Por eso viven en un fichero con un único cargador: en tres
// ficheros separados cada uno habría derivado los conteos a su manera y el mismo
// equipo habría salido contado distinto en cada pantalla.
//
// AVISO sobre "Clientes": el listado NO se pide a un endpoint de listado. El
// cliente se reconstruye con los pares cliente_id/cliente que ya viajan en
// sedes, tickets y mantenimientos, y encima se le pega la ficha real
// (GET /innomax/clientes) cuando ese endpoint responde. Se mantienen las dos
// fuentes porque la derivación es la única que muestra clientes que solo
// existen como remitente de un ticket del bot, y la ficha es la única que trae
// teléfono y correo. Lo que no llega por ninguna de las dos se muestra vacío y
// se dice en pantalla de dónde sale (o de dónde no sale) cada dato.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { apiFetch, asArray, Badge, Button, DataTable, Field, Modal, useDialog, useToast } from '../core/shared.jsx';
import { Kpi } from '../components/ui.jsx';

// ── Marca INNOMAX ────────────────────────────────────────────────────────────
const AZUL = '#0d2340';
const VERDE = '#00a651';

// Estados de ticket. El color NUNCA viaja solo: cada chip lleva su etiqueta,
// porque el estado se consulta también en impresiones en blanco y negro y por
// gente que no distingue el ámbar del verde.
const ESTADOS = {
  pendiente:  { label: 'Pendiente',    color: '#e0a109' },
  evaluacion: { label: 'En evaluación', color: '#2b7fd4' },
  proceso:    { label: 'En proceso',   color: '#6d34b8' },
  resuelta:   { label: 'Resuelta',     color: VERDE },
};
const ABIERTOS = ['pendiente', 'evaluacion', 'proceso'];

// ── Formato ──────────────────────────────────────────────────────────────────
// fmtDate() del sistema pasa por new Date(), y con una fecha suelta
// ('2026-09-15') el navegador la lee como UTC y la retrocede un día en Lima.
// Los campos de solo fecha (programado_para, instalado_at) se parten a mano.
const soloFecha = (v) => {
  const [a, m, d] = String(v || '').slice(0, 10).split('-');
  return d ? `${d}/${m}/${a}` : '—';
};
const fechaHora = (v) => {
  if (!v) return '—';
  const f = new Date(String(v).replace(' ', 'T'));
  return Number.isNaN(f.getTime()) ? String(v) : f.toLocaleString('es-PE', { dateStyle: 'short', timeStyle: 'short' });
};
const hoyISO = () => new Date().toISOString().slice(0, 10);
const vencido = (m) => !m?.realizado_at && String(m?.programado_para || '').slice(0, 10) < hoyISO();
const plural = (n, uno, muchos) => `${n} ${n === 1 ? uno : muchos}`;

// Agrupa una lista por el valor de un campo. Devuelve Map(valor → filas).
const agrupar = (lista, campo) => {
  const m = new Map();
  asArray(lista).forEach((row) => {
    const k = row?.[campo] ?? null;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(row);
  });
  return m;
};

// ── Piezas visuales compartidas ──────────────────────────────────────────────

function EstadoTicket({ estado }) {
  const e = ESTADOS[estado] || { label: estado || 'Sin estado', color: 'var(--muted, #7d6469)' };
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap',
      border: `1px solid ${e.color}`, borderRadius: 999, padding: '1px 9px 1px 7px',
      fontSize: 11.5, fontWeight: 600, color: e.color,
    }}>
      <i style={{ width: 7, height: 7, borderRadius: '50%', background: e.color, flex: 'none' }} aria-hidden="true" />
      {e.label}
    </span>
  );
}

function EstadoMantenimiento({ m }) {
  if (m?.realizado_at) return <Badge type="success">Realizado</Badge>;
  if (vencido(m)) return <Badge type="danger">Vencido</Badge>;
  return <Badge type="info">{m?.estado || 'Programado'}</Badge>;
}

// Cabecera de sección con la franja azul marino de la marca.
function Cabecera({ titulo, bajada, acciones }) {
  // Una fila que no se rompe: título+bajada a la izquierda, acciones ancladas
  // a la derecha (antes los botones caían sueltos debajo del subtítulo).
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap', marginBottom: 14 }}>
      <div style={{ minWidth: 0, flex: '1 1 260px', borderLeft: `4px solid ${AZUL}`, paddingLeft: 10 }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>{titulo}</h2>
        {bajada && <p className="muted" style={{ margin: '3px 0 0', fontSize: 12.5 }}>{bajada}</p>}
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', flex: 'none' }}>{acciones}</div>
    </div>
  );
}

// Un catálogo puede caerse sin tumbar a los otros (el cargador usa allSettled),
// así que el aviso es una franja y NO reemplaza al contenido que sí llegó.
function AvisoError({ error, onReintentar }) {
  if (!error) return null;
  return (
    <div style={{
      border: '1px solid #dc2626', background: 'color-mix(in srgb, #dc2626 8%, transparent)',
      borderRadius: 10, padding: '9px 12px', margin: '8px 0',
      display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap',
    }}>
      <span style={{ fontSize: 16 }} aria-hidden="true">⚠️</span>
      <div style={{ flex: '1 1 260px', minWidth: 0 }}>
        <strong style={{ fontSize: 12.5, color: '#dc2626' }}>No se pudo leer todo el catálogo</strong>
        <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>{error}</p>
      </div>
      {onReintentar && <Button size="sm" onClick={onReintentar}>Reintentar</Button>}
    </div>
  );
}

function Cargando({ texto = 'Cargando catálogo…' }) {
  return (
    <div style={{ textAlign: 'center', padding: '26px 12px', border: '1.5px dashed var(--line)', borderRadius: 12 }}>
      <div style={{ fontSize: 26 }} aria-hidden="true">⏳</div>
      <p className="muted" style={{ marginTop: 6, fontSize: 12.5 }}>{texto}</p>
    </div>
  );
}

// Vacío explicado: qué se buscó, por qué no hay nada y qué se puede hacer.
// Una pantalla en blanco es la que hace creer que el sistema está roto.
function Vacio({ icono = '📭', titulo, texto, accion }) {
  return (
    <div style={{ textAlign: 'center', padding: '26px 12px', border: '1.5px dashed var(--line)', borderRadius: 12 }}>
      <div style={{ fontSize: 30 }} aria-hidden="true">{icono}</div>
      <p style={{ marginTop: 6, fontWeight: 700 }}>{titulo}</p>
      {texto && (
        <p className="muted" style={{ fontSize: 12.5, maxWidth: 560, margin: '4px auto 12px' }}>{texto}</p>
      )}
      {accion}
    </div>
  );
}

// Tabla ancha: el scroll horizontal vive DENTRO de la caja, nunca en la página.
function TablaAncha({ children, min = 620 }) {
  return (
    <div style={{ overflowX: 'auto', border: '1px solid var(--line)', borderRadius: 12 }}>
      <table className="std-table" style={{ minWidth: min }}>{children}</table>
    </div>
  );
}

function Dato({ label, children }) {
  return (
    <div style={{ minWidth: 0 }}>
      <span className="muted" style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: .3 }}>{label}</span>
      <div style={{ fontSize: 13, fontWeight: 600, wordBreak: 'break-word' }}>{children ?? '—'}</div>
    </div>
  );
}

// Reparto de equipos por sistema. Va con nombre + conteo (el icono es adorno).
function ChipsSistemas({ equipos, sistemas }) {
  const porSistema = agrupar(equipos, 'sistema_id');
  const filas = asArray(sistemas)
    .map((s) => ({ ...s, total: asArray(porSistema.get(s.id)).length }))
    .filter((s) => s.total > 0);
  const sinSistema = asArray(porSistema.get(null)).length;
  if (!filas.length && !sinSistema) return <p className="muted" style={{ fontSize: 12 }}>Sin equipos registrados.</p>;
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
      {filas.map((s) => (
        <span key={s.id} style={{
          display: 'inline-flex', alignItems: 'center', gap: 5, border: '1px solid var(--line)',
          borderRadius: 999, padding: '2px 10px', fontSize: 12,
        }}>
          {s.nombre}
          <strong style={{ color: AZUL, fontVariantNumeric: 'tabular-nums' }}>{s.total}</strong>
        </span>
      ))}
      {sinSistema > 0 && (
        <span className="muted" style={{ fontSize: 12, alignSelf: 'center' }}>
          {plural(sinSistema, 'equipo sin sistema', 'equipos sin sistema')}
        </span>
      )}
    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Alta / edición / baja — contrato con InnomaxCatalogoController
// ═════════════════════════════════════════════════════════════════════════════
//   POST   /innomax/{recurso}        alta
//   POST   /innomax/{recurso}/{id}   edición (no hay PUT; el id va en la URL)
//   DELETE /innomax/{recurso}/{id}            borrado
//   DELETE /innomax/{recurso}/{id}?desactivar=1   baja lógica
//   POST   /innomax/equipos/importar (multipart: file, simular=1) — carga masiva
//
// Regla de esta sección: cuando el servidor rechaza algo, se muestra SU frase.
// Él es el único que sabe que una sede no se borra porque tiene 12 equipos
// colgando; un "no se pudo eliminar" genérico deja al usuario adivinando.
//
// NO hay GET de clientes: solo escritura. El listado se sigue derivando (ver la
// cabecera del fichero) y la ficha recién creada se recuerda en memoria.
const API = {
  clientes: '/innomax/clientes',
  sedes: '/innomax/sedes',
  equipos: '/innomax/equipos',
};

// Los <input> devuelven '' cuando el usuario no escribió nada. Se convierte a
// null antes de enviar: '' y NULL se ven igual en pantalla, pero dos filas con
// codigo = '' chocan contra el UNIQUE (company_id, codigo) y dos filas con NULL
// no. El backend recibe así la ausencia de dato, no una cadena vacía.
function limpiarPayload(obj) {
  const out = {};
  Object.entries(obj).forEach(([k, v]) => {
    if (typeof v === 'string') {
      const t = v.trim();
      out[k] = t === '' ? null : t;
    } else {
      out[k] = v === undefined ? null : v;   // false y 0 son valores, no ausencias
    }
  });
  return out;
}

// Siembra el formulario copiando SOLO las claves que el formulario declara. La
// fila que devuelve el servidor trae además created_at, sales_count,
// total_spent…, y devolvérselas en el POST sería pedirle que se escriba encima
// de sus propios contadores.
function sembrar(vacio, inicial) {
  const out = { ...vacio };
  Object.keys(vacio).forEach((k) => {
    const v = inicial?.[k];
    if (v !== undefined && v !== null) out[k] = v;
  });
  out.id = inicial?.id ?? null;
  return out;
}

// Guarda y devuelve la fila que responde el servidor (ya con su id y con lo que
// él haya normalizado: el documento sin guiones, el código CLI-000N…). Esa fila
// es la que se pinta, no la del formulario: si el backend limpió un dato, en
// pantalla tiene que verse limpio, no como se escribió.
async function guardarEntidad(url, id, payload) {
  // El id manda en la URL; en el cuerpo sobra y el controlador lo ignoraría.
  const { id: _fuera, ...cuerpo } = payload;
  const destino = id ? `${url}/${id}` : url;
  const r = await apiFetch(destino, { method: 'POST', body: JSON.stringify(limpiarPayload(cuerpo)) });
  const devuelto = Number(r?.id);
  return {
    id: Number.isFinite(devuelto) ? devuelto : (id ? Number(id) : null),
    fila: r && typeof r === 'object' && r.id != null ? r : null,
  };
}

// Confirmación + baja + explicación del rechazo. Es idéntica en las tres
// pantallas, así que vive en un solo sitio: si mañana cambia el texto de la
// confirmación, cambia en las tres a la vez.
function useBaja({ dialog, aviso, recargar }) {
  const [borrando, setBorrando] = useState(null);   // id en curso, para deshabilitar su botón

  const borrar = useCallback(async ({ url, id, titulo, texto, hecho, alBorrar }) => {
    const ok = await dialog.confirm({ title: titulo, text: texto, danger: true, confirmText: 'Eliminar' });
    if (!ok) return false;
    setBorrando(id);
    try {
      await apiFetch(`${url}/${id}`, { method: 'DELETE' });
      aviso(hecho, 'success');
      alBorrar?.();
      await recargar();
      return true;
    } catch (e) {
      // El servidor niega el borrado contando QUÉ cuelga del registro y ofrece
      // la salida: desactivarlo. Se muestra su frase entera y, si es esa la que
      // vino, se le da el botón para hacerlo — leer "desactívala" y no tener
      // dónde pulsar es lo que empuja a borrar por otro lado.
      await dialog.alert({ icon: '🚫', title: 'No se pudo eliminar', text: e.message });

      if (!/desactiv/i.test(String(e.message || ''))) return false;

      const bajaLogica = await dialog.confirm({
        title: '¿Desactivarlo en su lugar?',
        text: 'Deja de ofrecerse en los desplegables y en los listados, y conserva todo su historial. Se puede volver a activar editándolo.',
        confirmText: 'Desactivar',
      });
      if (!bajaLogica) return false;

      try {
        const r = await apiFetch(`${url}/${id}?desactivar=1`, { method: 'DELETE' });
        aviso(r?.message || 'Registro desactivado.', 'success');
        alBorrar?.();
        await recargar();
        return true;
      } catch (e2) {
        await dialog.alert({ icon: '🚫', title: 'Tampoco se pudo desactivar', text: e2.message });
        return false;
      }
    } finally {
      setBorrando(null);
    }
  }, [dialog, aviso, recargar]);

  return { borrar, borrando };
}

// Rejilla del formulario: columnas que se parten solas según el ancho, sin
// depender de grid-12 (que obliga a repartir span-N a mano en cada campo).
function Rejilla({ children }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
      {children}
    </div>
  );
}
// Campo que ocupa la fila entera (nombre, dirección, notas).
function Fila({ children }) {
  return <div style={{ gridColumn: '1 / -1' }}>{children}</div>;
}

// Modal de formulario. El error del servidor se pinta DENTRO y el modal NO se
// cierra al fallar: lo escrito sigue ahí para corregirlo y reintentar.
function ModalFormulario({ open, titulo, ancho = 'lg', error, guardando, onCerrar, onGuardar, textoGuardar = 'Guardar', children }) {
  return (
    <Modal
      open={open}
      title={titulo}
      width={ancho}
      onClose={guardando ? undefined : onCerrar}
      footer={<>
        <Button onClick={onCerrar} disabled={guardando}>Cancelar</Button>
        <Button variant="primary" onClick={onGuardar} disabled={guardando}>
          {guardando ? 'Guardando…' : textoGuardar}
        </Button>
      </>}
    >
      {error && (
        <div style={{
          border: '1px solid #dc2626', background: 'color-mix(in srgb, #dc2626 8%, transparent)',
          borderRadius: 10, padding: '8px 11px', marginBottom: 10, fontSize: 12.5, color: '#dc2626',
        }}>
          <strong>No se guardó.</strong> {error}
        </div>
      )}
      <Rejilla>{children}</Rejilla>
    </Modal>
  );
}

// Botones de fila. En la tabla de sedes la fila entera es clicable (abre la
// ficha), así que el click de estos botones se para acá: sin stopPropagation,
// pulsar "Editar" abría además la ficha por debajo del modal.
function AccionesFila({ onEditar, onEliminar, borrando }) {
  const parar = (fn) => (e) => { e.stopPropagation(); fn(); };
  return (
    <span style={{ display: 'inline-flex', gap: 5 }} onClick={(e) => e.stopPropagation()}>
      <Button size="sm" onClick={parar(onEditar)} disabled={borrando}>Editar</Button>
      <Button size="sm" variant="danger" onClick={parar(onEliminar)} disabled={borrando}>
        {borrando ? '…' : 'Eliminar'}
      </Button>
    </span>
  );
}

// ── Formulario de cliente ────────────────────────────────────────────────────
// Los clientes de INNOMAX son empresas (mantenimiento de sistemas de
// seguridad), por eso el tipo de documento arranca en RUC y no en DNI.
const DOC_TIPOS = [
  { value: 'ruc', label: 'RUC' },
  { value: 'dni', label: 'DNI' },
  { value: 'ce', label: 'CE' },
  { value: 'pasaporte', label: 'Pasaporte' },
];
export const CLIENTE_VACIO = {
  id: null, customer_name: '', document_type: 'ruc', customer_document: '',
  phone: '', email: '', address: '', notes: '',
};

export function FormularioCliente({ abierto, inicial, onCerrar, onGuardado, aviso }) {
  const [f, setF] = useState(CLIENTE_VACIO);
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));

  // Se resiembra al abrir, no en cada render: `inicial` es un objeto guardado en
  // el estado del padre, así que su identidad no cambia mientras el modal vive.
  useEffect(() => {
    if (!abierto) return;
    setF(sembrar(CLIENTE_VACIO, inicial));
    setError('');
  }, [abierto, inicial]);

  const guardar = async () => {
    if (!String(f.customer_name || '').trim()) {
      setError('Escribe el nombre o la razón social del cliente.');
      return;
    }
    setGuardando(true);
    setError('');
    try {
      const { id, fila } = await guardarEntidad(API.clientes, f.id, f);
      aviso(f.id ? 'Cliente actualizado.' : 'Cliente creado.', 'success');
      onGuardado(fila || { ...f, id });
    } catch (e) {
      setError(e.message);
    } finally {
      setGuardando(false);
    }
  };

  const falta = !String(f.customer_name || '').trim();

  return (
    <ModalFormulario
      open={abierto}
      titulo={f.id ? `✏️ Editar cliente${f.customer_name ? ` — ${f.customer_name}` : ''}` : '🏢 Nuevo cliente'}
      error={error}
      guardando={guardando}
      onCerrar={onCerrar}
      onGuardar={guardar}
      textoGuardar={f.id ? 'Guardar cambios' : 'Crear cliente'}
    >
      <Fila>
        <Field label="Nombre o razón social *" error={error && falta ? 'Obligatorio.' : ''}>
          <input value={f.customer_name} onChange={(e) => set('customer_name', e.target.value)}
            placeholder="Ej. Corporación San Isidro S.A.C." autoComplete="off" />
        </Field>
      </Fila>
      <Field label="Tipo de documento">
        <select value={f.document_type} onChange={(e) => set('document_type', e.target.value)}>
          {DOC_TIPOS.map((d) => <option key={d.value} value={d.value}>{d.label}</option>)}
        </select>
      </Field>
      <Field label="N° de documento">
        <input value={f.customer_document} onChange={(e) => set('customer_document', e.target.value)}
          placeholder="Ej. 20601234567" autoComplete="off" />
      </Field>
      <Field label="Teléfono" hint="El del contacto administrativo, no el del bot.">
        <input value={f.phone} onChange={(e) => set('phone', e.target.value)} autoComplete="off" />
      </Field>
      <Field label="Correo">
        <input type="email" value={f.email} onChange={(e) => set('email', e.target.value)} autoComplete="off" />
      </Field>
      <Fila>
        <Field label="Dirección fiscal">
          <input value={f.address} onChange={(e) => set('address', e.target.value)} autoComplete="off" />
        </Field>
      </Fila>
      <Fila>
        <Field label="Notas" hint="Contexto interno: horarios de acceso, contacto en obra, condiciones del contrato.">
          <textarea rows={3} value={f.notes} onChange={(e) => set('notes', e.target.value)} />
        </Field>
      </Fila>
    </ModalFormulario>
  );
}

// ── Formulario de sede ───────────────────────────────────────────────────────
const SEDE_VACIA = {
  id: null, cliente_id: '', codigo: '', nombre: '', direccion: '',
  distrito: '', provincia: '', departamento: '', activo: true,
};

function FormularioSede({ abierto, inicial, clientes, onCerrar, onGuardado, aviso }) {
  const [f, setF] = useState(SEDE_VACIA);
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));

  useEffect(() => {
    if (!abierto) return;
    const base = sembrar(SEDE_VACIA, inicial);
    setF({ ...base, cliente_id: base.cliente_id === '' ? '' : String(base.cliente_id), activo: base.activo !== false });
    setError('');
  }, [abierto, inicial]);

  const guardar = async () => {
    if (!String(f.nombre || '').trim()) {
      setError('La sede necesita un nombre.');
      return;
    }
    setGuardando(true);
    setError('');
    try {
      const { id, fila } = await guardarEntidad(API.sedes, f.id, {
        ...f,
        // El <select> devuelve string; la FK es entera y '' significa "sin cliente".
        cliente_id: f.cliente_id === '' ? null : Number(f.cliente_id),
        activo: !!f.activo,
      });
      aviso(f.id ? 'Sede actualizada.' : 'Sede creada.', 'success');
      onGuardado(fila || { ...f, id });
    } catch (e) {
      setError(e.message);
    } finally {
      setGuardando(false);
    }
  };

  const falta = !String(f.nombre || '').trim();

  return (
    <ModalFormulario
      open={abierto}
      titulo={f.id ? `✏️ Editar sede${f.nombre ? ` — ${f.nombre}` : ''}` : '📍 Nueva sede'}
      error={error}
      guardando={guardando}
      onCerrar={onCerrar}
      onGuardar={guardar}
      textoGuardar={f.id ? 'Guardar cambios' : 'Crear sede'}
    >
      <Fila>
        <Field label="Nombre de la sede *" error={error && falta ? 'Obligatorio.' : ''}>
          <input value={f.nombre} onChange={(e) => set('nombre', e.target.value)}
            placeholder="Ej. Tienda Jockey Plaza" autoComplete="off" />
        </Field>
      </Fila>
      <Field label="Cliente" hint={clientes.length ? 'Dueño de la sede.' : 'Todavía no hay clientes registrados.'}>
        <select value={f.cliente_id} onChange={(e) => set('cliente_id', e.target.value)}>
          <option value="">Sin cliente asignado</option>
          {clientes.map((c) => <option key={c.id} value={c.id}>{c.nombre}</option>)}
        </select>
      </Field>
      <Field label="Código" hint="Único dentro de la empresa. Vacío también vale.">
        <input value={f.codigo} onChange={(e) => set('codigo', e.target.value)} autoComplete="off" />
      </Field>
      <Fila>
        <Field label="Dirección">
          <input value={f.direccion} onChange={(e) => set('direccion', e.target.value)} autoComplete="off" />
        </Field>
      </Fila>
      <Field label="Distrito">
        <input value={f.distrito} onChange={(e) => set('distrito', e.target.value)} autoComplete="off" />
      </Field>
      <Field label="Provincia">
        <input value={f.provincia} onChange={(e) => set('provincia', e.target.value)} autoComplete="off" />
      </Field>
      <Field label="Departamento">
        <input value={f.departamento} onChange={(e) => set('departamento', e.target.value)} autoComplete="off" />
      </Field>
      <Fila>
        <Field label="Estado" hint="Al desactivarla deja de aparecer en los listados; su historial de incidencias y mantenimientos no se toca.">
          <label style={{ display: 'inline-flex', gap: 7, alignItems: 'center', fontSize: 13 }}>
            <input type="checkbox" checked={!!f.activo} onChange={(e) => set('activo', e.target.checked)} />
            Sede activa
          </label>
        </Field>
      </Fila>
    </ModalFormulario>
  );
}

// ── Formulario de equipo ─────────────────────────────────────────────────────
const EQUIPO_VACIO = {
  id: null, sede_id: '', sistema_id: '', codigo: '', nombre: '',
  marca: '', modelo: '', serie: '', instalado_at: '', activo: true,
};

function FormularioEquipo({ abierto, inicial, sedes, sistemas, onCerrar, onGuardado, aviso }) {
  const [f, setF] = useState(EQUIPO_VACIO);
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const set = (k, v) => setF((p) => ({ ...p, [k]: v }));

  useEffect(() => {
    if (!abierto) return;
    const base = sembrar(EQUIPO_VACIO, inicial);
    setF({
      ...base,
      sede_id: base.sede_id === '' ? '' : String(base.sede_id),
      sistema_id: base.sistema_id === '' ? '' : String(base.sistema_id),
      // instalado_at es DATE: el <input type="date"> solo acepta AAAA-MM-DD.
      instalado_at: String(base.instalado_at || '').slice(0, 10),
      activo: base.activo !== false,
    });
    setError('');
  }, [abierto, inicial]);

  const guardar = async () => {
    if (!String(f.nombre || '').trim()) {
      setError('El equipo necesita un nombre.');
      return;
    }
    setGuardando(true);
    setError('');
    try {
      const { id, fila } = await guardarEntidad(API.equipos, f.id, {
        ...f,
        sede_id: f.sede_id === '' ? null : Number(f.sede_id),
        sistema_id: f.sistema_id === '' ? null : Number(f.sistema_id),
        activo: !!f.activo,
      });
      aviso(f.id ? 'Equipo actualizado.' : 'Equipo creado.', 'success');
      onGuardado(fila || { ...f, id });
    } catch (e) {
      setError(e.message);
    } finally {
      setGuardando(false);
    }
  };

  const falta = !String(f.nombre || '').trim();

  return (
    <ModalFormulario
      open={abierto}
      titulo={f.id ? `✏️ Editar equipo${f.nombre ? ` — ${f.nombre}` : ''}` : '🔌 Nuevo equipo'}
      error={error}
      guardando={guardando}
      onCerrar={onCerrar}
      onGuardar={guardar}
      textoGuardar={f.id ? 'Guardar cambios' : 'Crear equipo'}
    >
      <Fila>
        <Field label="Nombre del equipo *" error={error && falta ? 'Obligatorio.' : ''}>
          <input value={f.nombre} onChange={(e) => set('nombre', e.target.value)}
            placeholder="Ej. Cámara domo entrada principal" autoComplete="off" />
        </Field>
      </Fila>
      <Field label="Sede" hint={sedes.length ? '' : 'Registra primero una sede.'}>
        <select value={f.sede_id} onChange={(e) => set('sede_id', e.target.value)}>
          <option value="">Sin sede asignada</option>
          {sedes.map((s) => <option key={s.id} value={s.id}>{s.nombre || s.codigo || `Sede ${s.id}`}</option>)}
        </select>
      </Field>
      <Field label="Sistema">
        {/* Mismo orden que manda la API: es con el que el bot de WhatsApp numera
            los sistemas al cliente, y reordenarlo acá los descuadraría. */}
        <select value={f.sistema_id} onChange={(e) => set('sistema_id', e.target.value)}>
          <option value="">Sin sistema</option>
          {sistemas.map((s) => <option key={s.id} value={s.id}>{s.nombre || s.codigo}</option>)}
        </select>
      </Field>
      <Field label="Código" hint="Único dentro de la empresa.">
        <input value={f.codigo} onChange={(e) => set('codigo', e.target.value)} autoComplete="off" />
      </Field>
      <Field label="Marca">
        <input value={f.marca} onChange={(e) => set('marca', e.target.value)} autoComplete="off" />
      </Field>
      <Field label="Modelo">
        <input value={f.modelo} onChange={(e) => set('modelo', e.target.value)} autoComplete="off" />
      </Field>
      <Field label="N° de serie" hint="Puede repetirse: hay equipos reemplazados que conservan la serie del anterior.">
        <input value={f.serie} onChange={(e) => set('serie', e.target.value)} autoComplete="off" />
      </Field>
      <Field label="Fecha de instalación">
        <input type="date" value={f.instalado_at} onChange={(e) => set('instalado_at', e.target.value)} />
      </Field>
      <Fila>
        <Field label="Estado" hint="Al desactivarlo sale del parque listado; su historial se conserva.">
          <label style={{ display: 'inline-flex', gap: 7, alignItems: 'center', fontSize: 13 }}>
            <input type="checkbox" checked={!!f.activo} onChange={(e) => set('activo', e.target.checked)} />
            Equipo activo
          </label>
        </Field>
      </Fila>
    </ModalFormulario>
  );
}

// ── Carga masiva de equipos ──────────────────────────────────────────────────

// Lectura del informe de importación. Las claves son las que devuelve
// InnomaxCatalogoController@importarEquipos; se leen con cuidado (null cuando
// no vienen) para NO pintar un 0 que parecería un dato medido.
function leerResumen(r) {
  const num = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const errores = asArray(r?.errores).map((x, i) => ({
    _k: i,
    fila: x?.fila ?? null,
    codigo: x?.codigo ?? null,
    motivo: typeof x === 'string' ? x : (x?.motivo || 'Sin motivo indicado.'),
  }));
  const creados = num(r?.creados);
  const actualizados = num(r?.actualizados);
  const fallidos = num(r?.fallidos);
  return {
    simulado: !!r?.simulado,
    mensaje: r?.message || '',
    leidas: num(r?.filas),
    creados,
    actualizados,
    fallidos: fallidos === null ? (errores.length || null) : fallidos,
    duplicados: num(r?.duplicados_en_archivo),
    noListados: num(r?.errores_no_listados) || 0,
    errores,
    // Qué columnas entendió: es lo que permite descubrir que "Ubicación" se leyó
    // como sede, o que la de marca no se reconoció y por eso no se actualizó.
    reconocidas: r?.columnas_reconocidas && typeof r.columnas_reconocidas === 'object'
      ? Object.entries(r.columnas_reconocidas)
      : [],
    ignoradas: asArray(r?.columnas_ignoradas),
    reconocido: creados !== null || actualizados !== null || fallidos !== null,
    crudo: r,
  };
}

function ImportadorEquipos({ abierto, onCerrar, onImportado, aviso }) {
  const [fichero, setFichero] = useState(null);
  const [subiendo, setSubiendo] = useState(false);
  const [error, setError] = useState('');
  const [resumen, setResumen] = useState(null);

  useEffect(() => {
    if (!abierto) return;
    setFichero(null);
    setError('');
    setResumen(null);
  }, [abierto]);

  // `simular` procesa el fichero entero y devuelve el mismo informe SIN escribir
  // nada. Es la única forma de revisar 340 filas antes de meterlas; sin este
  // paso, corregir un fichero mal mapeado obliga a borrar equipos a mano.
  const subir = async (simular) => {
    if (!fichero) { setError('Elige primero el fichero a importar.'); return; }
    setSubiendo(true);
    setError('');
    try {
      const fd = new FormData();
      fd.append('file', fichero);
      if (simular) fd.append('simular', '1');
      // Sin cabeceras a mano: apiFetch no pone Content-Type cuando el body es
      // FormData, que es justo lo que necesita el boundary del multipart.
      const r = await apiFetch(`${API.equipos}/importar`, { method: 'POST', body: fd });
      const res = leerResumen(r);
      setResumen(res);
      aviso(res.mensaje || 'Importación procesada.', res.errores.length ? 'warning' : 'success');
      // Solo se refresca el parque si de verdad se escribió algo.
      if (!res.simulado) await onImportado?.();
    } catch (e) {
      setError(e.message);
    } finally {
      setSubiendo(false);
    }
  };

  const cifra = (v) => (v === null ? '—' : v);

  return (
    <Modal
      open={abierto}
      title="⬆️ Carga masiva de equipos"
      width="lg"
      onClose={subiendo ? undefined : onCerrar}
      footer={<>
        <Button onClick={onCerrar} disabled={subiendo}>{resumen && !resumen.simulado ? 'Cerrar' : 'Cancelar'}</Button>
        {resumen && !resumen.simulado ? (
          <Button onClick={() => { setResumen(null); setFichero(null); setError(''); }}>Importar otro fichero</Button>
        ) : (
          <>
            <Button onClick={() => subir(true)} disabled={subiendo || !fichero}>
              {subiendo ? '…' : 'Revisar sin guardar'}
            </Button>
            <Button variant="primary" onClick={() => subir(false)} disabled={subiendo || !fichero}>
              {subiendo ? 'Importando…' : 'Importar'}
            </Button>
          </>
        )}
      </>}
    >
      {error && (
        <div style={{
          border: '1px solid #dc2626', background: 'color-mix(in srgb, #dc2626 8%, transparent)',
          borderRadius: 10, padding: '8px 11px', marginBottom: 10, fontSize: 12.5, color: '#dc2626',
        }}>
          <strong>No se importó.</strong> {error}
        </div>
      )}

      {(!resumen || resumen.simulado) && (
        <>
          <Field label="Fichero de equipos" hint="CSV o XLSX, con las cabeceras en la primera fila. El único dato obligatorio es el nombre del equipo; la sede y el sistema se reconocen por su nombre o su código.">
            <input
              type="file"
              accept=".csv,.txt,.xlsx,text/csv"
              onChange={(e) => { setFichero(e.target.files?.[0] || null); setError(''); setResumen(null); }}
            />
          </Field>
          {fichero && (
            <p className="muted" style={{ fontSize: 12, marginTop: 6 }}>
              Se subirá <strong>{fichero.name}</strong> ({Math.max(1, Math.round(fichero.size / 1024))} KB).
            </p>
          )}
          <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
            No borra nada: crea los equipos nuevos y actualiza los que ya existen.
            «Revisar sin guardar» procesa el fichero entero y te enseña el mismo informe sin escribir nada.
          </p>
        </>
      )}

      {resumen && (
        <>
          {resumen.simulado && (
            <div style={{
              border: `1px solid ${AZUL}`, background: `color-mix(in srgb, ${AZUL} 7%, transparent)`,
              borderRadius: 10, padding: '8px 11px', margin: '10px 0', fontSize: 12.5,
            }}>
              <strong>Simulación.</strong> Esto es lo que pasaría; todavía no se ha guardado nada.
            </div>
          )}

          {resumen.reconocido ? (
            <section className="kpi-grid">
              <Kpi title={resumen.simulado ? 'Se crearían' : 'Creados'} value={cifra(resumen.creados)} detail="Equipos nuevos" tone="success" />
              <Kpi title={resumen.simulado ? 'Se actualizarían' : 'Actualizados'} value={cifra(resumen.actualizados)} detail="Ya existían y se corrigen" />
              <Kpi title="Con error" value={cifra(resumen.fallidos)} detail={resumen.fallidos ? 'No entraron' : 'Ninguna fila rechazada'}
                tone={resumen.fallidos ? 'danger' : 'success'} />
              <Kpi title="Filas leídas" value={cifra(resumen.leidas)} detail={resumen.duplicados ? `${plural(resumen.duplicados, 'repetida en el fichero', 'repetidas en el fichero')}` : 'Del fichero, sin las vacías'} />
            </section>
          ) : (
            <>
              <p style={{ fontSize: 12.5, margin: '0 0 6px' }}>
                El servidor aceptó el fichero pero no devolvió un resumen que se pueda leer. Esta es su respuesta tal cual:
              </p>
              <pre style={{
                maxHeight: 220, overflow: 'auto', background: 'var(--card, transparent)',
                border: '1px solid var(--line)', borderRadius: 10, padding: 10, fontSize: 11.5,
              }}>{JSON.stringify(resumen.crudo, null, 2)}</pre>
            </>
          )}

          {/* Qué entendió del fichero. Sin esto, una columna mal reconocida se
              descubre semanas después, con el inventario ya cargado torcido. */}
          {(resumen.reconocidas.length > 0 || resumen.ignoradas.length > 0) && (
            <div style={{ marginTop: 12 }}>
              <strong style={{ fontSize: 12.5 }}>Columnas leídas</strong>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                {resumen.reconocidas.map(([campo, cabecera]) => (
                  <span key={campo} style={{
                    display: 'inline-flex', gap: 5, alignItems: 'center', border: `1px solid ${VERDE}`,
                    borderRadius: 999, padding: '2px 10px', fontSize: 11.5,
                  }}>
                    <span className="muted">{cabecera || '(sin cabecera)'}</span> → <strong>{campo}</strong>
                  </span>
                ))}
                {resumen.ignoradas.map((c, i) => (
                  <span key={`ig-${i}`} className="muted" style={{
                    border: '1px dashed var(--line)', borderRadius: 999, padding: '2px 10px', fontSize: 11.5,
                  }}>
                    {c} · ignorada
                  </span>
                ))}
              </div>
            </div>
          )}

          {resumen.errores.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <strong style={{ fontSize: 12.5 }}>Filas que no entraron</strong>
              <div style={{ marginTop: 6 }}>
                <TablaAncha min={520}>
                  <thead>
                    <tr>
                      <th style={{ width: 70 }}>Fila</th>
                      <th style={{ width: 110 }}>Código</th>
                      <th>Motivo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resumen.errores.map((e) => (
                      <tr key={e._k}>
                        <td style={{ fontVariantNumeric: 'tabular-nums' }}>{e.fila ?? '—'}</td>
                        <td><code style={{ fontSize: 11.5 }}>{e.codigo || '—'}</code></td>
                        <td style={{ fontSize: 12.5 }}>{e.motivo}</td>
                      </tr>
                    ))}
                  </tbody>
                </TablaAncha>
              </div>
              {resumen.noListados > 0 && (
                <p className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
                  Hay {plural(resumen.noListados, 'fila con error más que no se lista', 'filas con error más que no se listan')} para no
                  devolver una respuesta enorme. Corrige estas y vuelve a subir el fichero para ver las siguientes.
                </p>
              )}
              <p className="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
                El número de fila es el del Excel (la 1 son las cabeceras). Corrígelas y vuelve a subir el mismo
                fichero: lo que ya entró se actualiza, no se duplica.
              </p>
            </div>
          )}

          {resumen.reconocido && !resumen.errores.length && (
            <p className="muted" style={{ fontSize: 12, marginTop: 10 }}>
              {resumen.simulado
                ? 'Ninguna fila daría error. Pulsa «Importar» para guardarlo.'
                : 'Ninguna fila fue rechazada. El parque ya está actualizado en el listado.'}
            </p>
          )}
        </>
      )}
    </Modal>
  );
}

// Opciones de cliente para los selectores. Se arma con la ficha real si el
// endpoint respondió y, si no, con los pares cliente_id/cliente que ya viajan
// dentro de las sedes: así el selector nunca sale vacío teniendo sedes con
// cliente, que es el caso en el que estaba INNOMAX antes de tener ficha.
function opcionesCliente({ fichas, sedes }) {
  const m = new Map();
  asArray(fichas).forEach((c) => {
    if (c?.id == null) return;
    m.set(Number(c.id), c.customer_name || c.nombre || c.name || `Cliente #${c.id}`);
  });
  asArray(sedes).forEach((s) => {
    if (s?.cliente_id == null || m.has(Number(s.cliente_id))) return;
    m.set(Number(s.cliente_id), s.cliente || `Cliente #${s.cliente_id}`);
  });
  return [...m.entries()]
    .map(([id, nombre]) => ({ id, nombre }))
    .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
}

// ── Carga de datos ───────────────────────────────────────────────────────────

// /innomax/tickets tope 200 por página. Dos páginas cubren 400, muy por encima
// de los 128 sembrados; si algún día hay más, se avisa en pantalla en vez de
// mostrar conteos cortos en silencio.
async function cargarTickets(maxPaginas = 2) {
  const items = [];
  let total = 0;
  for (let page = 1; page <= maxPaginas; page += 1) {
    const r = await apiFetch(`/innomax/tickets?per_page=200&page=${page}`);
    const lote = asArray(r?.items);
    items.push(...lote);
    total = Number(r?.total) || items.length;
    if (!lote.length || page >= (Number(r?.last_page) || 1)) break;
  }
  return { items, total, parcial: items.length < total };
}

const VACIO = {
  sedes: [], sistemas: [], equipos: [], mantenimientos: [], tickets: [],
  ticketsTotal: 0, ticketsParciales: false, fichas: [], hayFichas: false,
};

// Un solo cargador para las tres pantallas. Usa allSettled a propósito: si
// /mantenimientos se cae, sedes y equipos igual se pintan y el fallo se nombra.
// Con Promise.all un 404 de un catálogo dejaba las tres pantallas en blanco.
function useCatalogos({ conTickets = false, conMantenimientos = false, conClientes = false } = {}) {
  const [datos, setDatos] = useState(VACIO);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const cargar = useCallback(async () => {
    setLoading(true);
    setError('');
    const res = await Promise.allSettled([
      apiFetch('/innomax/sedes'),
      apiFetch('/innomax/sistemas'),
      apiFetch('/innomax/equipos'),
      conMantenimientos ? apiFetch('/innomax/mantenimientos?pendientes=1&limit=300') : Promise.resolve(null),
      conTickets ? cargarTickets() : Promise.resolve(null),
      conClientes ? apiFetch(API.clientes) : Promise.resolve(null),
    ]);
    const fallos = [];
    const valor = (i, nombre) => {
      if (res[i].status === 'fulfilled') return res[i].value;
      fallos.push(`${nombre} (${res[i].reason?.message || 'sin respuesta'})`);
      return null;
    };
    const se = valor(0, 'sedes');
    const si = valor(1, 'sistemas');
    const eq = valor(2, 'equipos');
    const ma = valor(3, 'mantenimientos');
    const ti = valor(4, 'incidencias');

    // La ficha de cliente se pide aparte, sin valor(): que no haya listado NO es
    // un fallo del catálogo. InnomaxCatalogoController solo expone escritura, así
    // que la respuesta esperable es un 404 (ruta inexistente) o un 405 (la URI
    // existe solo para POST). En los dos casos la pantalla sigue funcionando con
    // los clientes derivados y lo dice; cualquier otro error sí se nombra.
    const rc = res[5];
    const cl = rc.status === 'fulfilled' ? rc.value : null;
    const sinListado = rc.status === 'rejected'
      && /404|405|not found|not supported/i.test(rc.reason?.message || '');
    if (conClientes && rc.status === 'rejected' && !sinListado) {
      fallos.push(`clientes (${rc.reason?.message || 'sin respuesta'})`);
    }

    setDatos({
      sedes: asArray(se?.items),
      sistemas: asArray(si?.items),
      equipos: asArray(eq?.items),
      mantenimientos: asArray(ma?.items),
      tickets: asArray(ti?.items),
      ticketsTotal: Number(ti?.total) || asArray(ti?.items).length,
      ticketsParciales: Boolean(ti?.parcial),
      fichas: asArray(cl?.items),
      hayFichas: conClientes && rc.status === 'fulfilled',
    });
    setError(fallos.length ? `No respondieron: ${fallos.join(' · ')}.` : '');
    setLoading(false);
  }, [conTickets, conMantenimientos, conClientes]);

  useEffect(() => { cargar(); }, [cargar]);
  return { ...datos, loading, error, recargar: cargar };
}

// ── Derivación de clientes (no hay endpoint; se arma con lo que sí hay) ──────
function derivarClientes({ sedes, tickets, mantenimientos, equipos, fichas }) {
  const equiposPorSede = agrupar(equipos, 'sede_id');
  const map = new Map();
  const tocar = (id, nombre) => {
    const key = id == null ? 'sin-cliente' : `c${id}`;
    if (!map.has(key)) {
      map.set(key, {
        key, id: id ?? null, nombre: null, ficha: null,
        sedes: [], tickets: [], mantenimientos: [], equipos: 0,
      });
    }
    const c = map.get(key);
    if (!c.nombre && nombre) c.nombre = nombre;
    return c;
  };

  // La ficha va PRIMERO: un cliente recién creado todavía no tiene sedes ni
  // tickets, y sin este paso no aparecería en la lista hasta darle una sede.
  asArray(fichas).forEach((c) => {
    if (c?.id == null) return;
    const f = tocar(Number(c.id), c.customer_name || c.nombre || c.name);
    f.ficha = c;
  });

  asArray(sedes).forEach((s) => {
    const c = tocar(s.cliente_id, s.cliente);
    c.sedes.push(s);
    c.equipos += asArray(equiposPorSede.get(s.id)).length;
  });
  // Tickets y mantenimientos pueden nombrar clientes sin sede propia (avisos por
  // teléfono). Se agregan igual para que no desaparezcan del maestro.
  asArray(tickets).forEach((t) => tocar(t.cliente_id, t.cliente).tickets.push(t));
  asArray(mantenimientos).forEach((m) => tocar(m.cliente_id, m.cliente).mantenimientos.push(m));

  return [...map.values()]
    .map((c) => ({
      ...c,
      nombre: c.nombre || (c.id ? `Cliente #${c.id}` : 'Sin cliente asignado'),
      abiertos: c.tickets.filter((t) => ABIERTOS.includes(t.estado)).length,
      pendientes: c.mantenimientos.filter((m) => !m.realizado_at).length,
    }))
    .sort((a, b) => (a.id == null) - (b.id == null) || a.nombre.localeCompare(b.nombre, 'es'));
}

// ═════════════════════════════════════════════════════════════════════════════
// 1) CLIENTES — maestro-detalle
// ═════════════════════════════════════════════════════════════════════════════
function VistaClientes({ aviso }) {
  const d = useCatalogos({ conTickets: true, conMantenimientos: true, conClientes: true });
  const { dialog, dialogEl } = useDialog();
  const [selKey, setSelKey] = useState(null);
  const [contacto, setContacto] = useState(null); // último ticket con canal/origen
  const [form, setForm] = useState(null);         // null = cerrado; objeto = ficha en edición/alta

  // Fichas creadas en esta sesión. Sirven de red para la instancia que aún no
  // expone GET /innomax/clientes: sin esto, el cliente recién creado se guardaba
  // bien pero desaparecía de la lista hasta que alguien le colgara una sede.
  // No es dato inventado: es lo que el propio servidor acaba de aceptar.
  const [recienCreados, setRecienCreados] = useState([]);

  const fichas = useMemo(() => {
    const porId = new Map();
    [...asArray(recienCreados), ...asArray(d.fichas)].forEach((c) => {
      if (c?.id != null) porId.set(Number(c.id), c);   // la del servidor pisa a la local
    });
    return [...porId.values()];
  }, [d.fichas, recienCreados]);

  const clientes = useMemo(
    () => derivarClientes({ ...d, fichas }),
    [d.sedes, d.tickets, d.mantenimientos, d.equipos, fichas], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const sel = clientes.find((c) => c.key === selKey) || clientes[0] || null;

  const { borrar, borrando } = useBaja({ dialog, aviso, recargar: d.recargar });

  const eliminarCliente = (c) => borrar({
    url: API.clientes,
    id: c.id,
    titulo: '¿Eliminar el cliente?',
    texto: `Se eliminará «${c.nombre}». Sus sedes, equipos e incidencias quedan como estén: si el servidor no permite borrarlo por tenerlos colgando, te dirá el motivo.`,
    hecho: 'Cliente eliminado.',
    alBorrar: () => {
      setSelKey(null);
      setRecienCreados((p) => p.filter((x) => Number(x.id) !== Number(c.id)));
    },
  });

  // Al guardar: se refresca desde el servidor (nada de pintar a mano el listado)
  // y se deja abierta la ficha del cliente tocado, para ver el resultado sin
  // volver a buscarlo.
  const trasGuardar = async (ficha) => {
    setForm(null);
    if (ficha?.id != null) {
      setRecienCreados((p) => [...p.filter((x) => Number(x.id) !== Number(ficha.id)), ficha]);
      setSelKey(`c${Number(ficha.id)}`);
    }
    await d.recargar();
  };

  // El contacto del cliente NO está en ningún catálogo: el único dato real es el
  // canal y el número desde el que se abrió el último ticket, y eso solo lo trae
  // el detalle. Se pide un ticket, no la lista entera.
  useEffect(() => {
    const ultimo = sel?.tickets?.[0];
    if (!ultimo?.numero) { setContacto(null); return undefined; }
    let vivo = true;
    setContacto({ cargando: true });
    apiFetch(`/innomax/tickets/${encodeURIComponent(ultimo.numero)}`)
      .then((r) => { if (vivo) setContacto({ ...(r?.ticket || {}), cargando: false }); })
      .catch(() => { if (vivo) setContacto({ error: true, cargando: false }); });
    return () => { vivo = false; };
  }, [sel?.key, sel?.tickets]);

  const equiposPorSede = useMemo(() => agrupar(d.equipos, 'sede_id'), [d.equipos]);
  const equiposDelCliente = useMemo(
    () => asArray(sel?.sedes).flatMap((s) => asArray(equiposPorSede.get(s.id))),
    [sel, equiposPorSede],
  );

  return (
    <section className="panel span-12 inx">
      {/* Modal y diálogo se montan por portal en document.body: viven acá
          dentro por comodidad de lectura, no afectan al layout del panel. */}
      {dialogEl}
      <FormularioCliente
        abierto={!!form}
        inicial={form}
        onCerrar={() => setForm(null)}
        onGuardado={trasGuardar}
        aviso={aviso}
      />

      <Cabecera
        titulo="Clientes"
        bajada="Cada cliente con sus sedes, sus equipos y lo que tiene abierto hoy."
        acciones={<>
          <Button size="sm" variant="primary" onClick={() => setForm({ ...CLIENTE_VACIO })}>+ Nuevo cliente</Button>
          <Button size="sm" onClick={d.recargar} disabled={d.loading}>{d.loading ? '…' : 'Actualizar'}</Button>
        </>}
      />

      <AvisoError error={d.error} onReintentar={d.recargar} />

      {d.loading && !clientes.length && <Cargando />}

      {!d.loading && !clientes.length && (
        <Vacio
          icono="🏢"
          titulo="Todavía no hay clientes registrados"
          texto="Puedes crear el primero acá mismo. Además, cualquier cliente que aparezca en una sede, una incidencia o un mantenimiento se lista solo."
          accion={<Button variant="primary" onClick={() => setForm({ ...CLIENTE_VACIO })}>Crear el primer cliente</Button>}
        />
      )}

      {clientes.length > 0 && (
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          {/* Maestro. flex-grow alto en el detalle: la lista se queda cerca de su
              base de 250px y en pantalla angosta ambos bloques se apilan solos. */}
          <div style={{ flex: '1 1 250px', minWidth: 0 }}>
            <div className="muted" style={{ fontSize: 11.5, textTransform: 'uppercase', letterSpacing: .3, margin: '4px 0 6px' }}>
              {plural(clientes.length, 'cliente', 'clientes')}
            </div>
            {/* Se dice qué se está viendo cuando la ficha no está disponible, en
                vez de dejar los botones "Editar" apagados sin explicación. */}
            {!d.loading && !d.hayFichas && (
              <p className="muted" style={{ fontSize: 11.5, margin: '0 0 6px' }}>
                Algunos clientes se deducen de sus sedes e incidencias; los que crees aquí
                tienen ficha completa y son los editables.
              </p>
            )}
            <div style={{ display: 'grid', gap: 6, maxHeight: 520, overflowY: 'auto' }}>
              {clientes.map((c) => {
                const activo = c.key === sel?.key;
                return (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => setSelKey(c.key)}
                    style={{
                      textAlign: 'left', cursor: 'pointer', borderRadius: 10, padding: '9px 11px',
                      border: `1px solid ${activo ? AZUL : 'var(--line)'}`,
                      borderLeft: `4px solid ${activo ? VERDE : 'transparent'}`,
                      background: activo ? 'color-mix(in srgb, ' + AZUL + ' 7%, transparent)' : 'transparent',
                      color: 'inherit', font: 'inherit',
                    }}
                  >
                    <div style={{ fontWeight: 700, fontSize: 13 }}>{c.nombre}</div>
                    <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                      {plural(c.sedes.length, 'sede', 'sedes')} · {plural(c.equipos, 'equipo', 'equipos')}
                    </div>
                    {c.abiertos > 0 && (
                      <div style={{ marginTop: 4, fontSize: 11.5, fontWeight: 700, color: '#e0a109' }}>
                        ● {plural(c.abiertos, 'incidencia abierta', 'incidencias abiertas')}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Detalle */}
          <div style={{ flex: '999 1 420px', minWidth: 0 }}>
            {!sel ? (
              <Vacio icono="👈" titulo="Elige un cliente" texto="La ficha se abre a la derecha con sus sedes y equipos." />
            ) : (
              <>
                <div style={{
                  borderBottom: `2px solid ${AZUL}`, paddingBottom: 6, marginBottom: 10,
                  display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap',
                }}>
                  <div style={{ flex: '1 1 240px', minWidth: 0 }}>
                    <h3 style={{ margin: 0, fontSize: 16 }}>{sel.nombre}</h3>
                    <p className="muted" style={{ margin: '2px 0 0', fontSize: 12 }}>
                      {sel.id ? plural(sel.tickets.length, 'incidencia registrada', 'incidencias registradas')
                        : `Registros sin cliente asignado · ${plural(sel.tickets.length, 'incidencia', 'incidencias')}`}
                    </p>
                  </div>
                  {/* Sin cliente_id no hay a quién editar ni borrar: ese grupo es
                      el cajón de los registros que nunca se asignaron. */}
                  {sel.id != null && (
                    <div style={{ display: 'flex', gap: 6 }}>
                      {/* Editar solo con ficha real. Sin ella solo se conoce el
                          nombre, y guardar así mandaría el resto de campos en
                          blanco: se borraría el teléfono o el RUC sin querer. */}
                      {/* Sin ficha no hay Editar: un botón apagado junto al
                          Eliminar rojo solo mete ruido; el porqué vive en la
                          nota de la lista. */}
                      {sel.ficha && (
                        <Button size="sm" onClick={() => setForm({ ...CLIENTE_VACIO, ...sel.ficha, id: sel.id })}>Editar</Button>
                      )}
                      <Button size="sm" variant="danger" onClick={() => eliminarCliente(sel)} disabled={borrando === sel.id}>
                        {borrando === sel.id ? '…' : 'Eliminar'}
                      </Button>
                    </div>
                  )}
                </div>

                <section className="kpi-grid">
                  <Kpi title="Sedes" value={sel.sedes.length} detail="Activas en el catálogo" />
                  <Kpi title="Equipos" value={sel.equipos} detail="Instalados en sus sedes" />
                  <Kpi title="Incidencias abiertas" value={sel.abiertos}
                    detail={sel.abiertos ? 'Pendiente, evaluación o proceso' : 'Nada abierto'}
                    tone={sel.abiertos > 0 ? 'warning' : 'success'} />
                  <Kpi title="Mantenimientos" value={sel.pendientes} detail="Programados sin realizar"
                    tone={sel.mantenimientos.some(vencido) ? 'danger' : 'neutral'} />
                </section>

                {/* Contacto: solo lo que el bot dejó registrado. */}
                <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '10px 12px', margin: '10px 0' }}>
                  <strong style={{ fontSize: 12.5 }}>Contacto</strong>

                  {/* Ficha del cliente: el dato que alguien escribió a mano.
                      Va primero porque es el contacto formal; debajo queda el
                      del bot, que es el que responde de verdad en una avería. */}
                  {sel.ficha && (
                    <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', margin: '8px 0 10px' }}>
                      <Dato label="Documento">
                        {sel.ficha.customer_document
                          ? `${String(sel.ficha.document_type || '').toUpperCase()} ${sel.ficha.customer_document}`.trim()
                          : '—'}
                      </Dato>
                      <Dato label="Teléfono">{sel.ficha.phone || '—'}</Dato>
                      <Dato label="Correo">{sel.ficha.email || '—'}</Dato>
                      <Dato label="Dirección">{sel.ficha.address || '—'}</Dato>
                    </div>
                  )}

                  {contacto?.cargando ? (
                    <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>Buscando el último contacto…</p>
                  ) : contacto?.numero_origen || contacto?.canal ? (
                    <>
                      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginTop: 8 }}>
                        <Dato label="Canal">{contacto.canal || '—'}</Dato>
                        <Dato label="Número de origen">{contacto.numero_origen || '—'}</Dato>
                        <Dato label="Técnico asignado">{contacto.tecnico || 'Sin asignar'}</Dato>
                        <Dato label="Último ticket">{contacto.numero || '—'}</Dato>
                      </div>
                      <p className="muted" style={{ fontSize: 11.5, margin: '8px 0 0' }}>
                        Datos del último ticket recibido; la ficha del cliente va arriba.
                      </p>
                    </>
                  ) : (
                    <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>
                      {sel.ficha
                        ? 'Sin contacto por WhatsApp todavía: el número de origen aparece cuando el cliente abre una incidencia por el bot.'
                        : 'Sin ficha ni contacto registrado. Este cliente se dedujo de sus sedes e incidencias; el teléfono y el correo aparecen cuando alguien los carga en su ficha.'}
                    </p>
                  )}
                </div>

                <strong style={{ fontSize: 12.5 }}>Sedes</strong>
                {sel.sedes.length === 0 ? (
                  <p className="muted" style={{ fontSize: 12, margin: '6px 0 12px' }}>
                    Este cliente aparece en incidencias o mantenimientos, pero no tiene sedes activas en el catálogo.
                  </p>
                ) : (
                  <div style={{ margin: '6px 0 12px' }}>
                    <TablaAncha min={540}>
                      <thead>
                        <tr>
                          <th style={{ width: 90 }}>Código</th>
                          <th>Sede</th>
                          <th>Ubicación</th>
                          <th style={{ width: 80 }}>Equipos</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sel.sedes.map((s) => (
                          <tr key={s.id}>
                            <td><code>{s.codigo || '—'}</code></td>
                            <td><strong>{s.nombre || '—'}</strong></td>
                            <td className="muted" style={{ fontSize: 12 }}>
                              {[s.direccion, s.distrito, s.provincia].filter(Boolean).join(', ') || '—'}
                            </td>
                            <td style={{ fontVariantNumeric: 'tabular-nums' }}>
                              {asArray(equiposPorSede.get(s.id)).length}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </TablaAncha>
                  </div>
                )}

                <strong style={{ fontSize: 12.5 }}>Equipos por sistema</strong>
                <div style={{ margin: '6px 0 12px' }}>
                  <ChipsSistemas equipos={equiposDelCliente} sistemas={d.sistemas} />
                </div>

                <strong style={{ fontSize: 12.5 }}>Últimas incidencias</strong>
                {sel.tickets.length === 0 ? (
                  <p className="muted" style={{ fontSize: 12, margin: '6px 0 0' }}>Sin incidencias registradas.</p>
                ) : (
                  <div style={{ marginTop: 6 }}>
                    <TablaAncha min={560}>
                      <thead>
                        <tr>
                          <th style={{ width: 130 }}>Número</th>
                          <th>Falla</th>
                          <th style={{ width: 120 }}>Sede</th>
                          <th style={{ width: 130 }}>Estado</th>
                          <th style={{ width: 120 }}>Abierta</th>
                        </tr>
                      </thead>
                      <tbody>
                        {sel.tickets.slice(0, 8).map((t) => (
                          <tr key={t.id}>
                            <td><span className="num-inc">{t.numero}</span></td>
                            <td>{t.falla || '—'}</td>
                            <td className="muted" style={{ fontSize: 12 }}>{t.sede || 'Sin sede'}</td>
                            <td><EstadoTicket estado={t.estado} /></td>
                            <td className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{fechaHora(t.created_at)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </TablaAncha>
                    {sel.tickets.length > 8 && (
                      <p className="muted" style={{ fontSize: 11.5, marginTop: 4 }}>
                        Se muestran las 8 más recientes de {sel.tickets.length}.
                      </p>
                    )}
                  </div>
                )}

                {d.ticketsParciales && (
                  <p className="muted" style={{ fontSize: 11.5, marginTop: 8 }}>
                    Los conteos de incidencias usan las {d.tickets.length} más recientes de {d.ticketsTotal}.
                  </p>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// 2) SEDES — listado y ficha
// ═════════════════════════════════════════════════════════════════════════════
function VistaSedes({ sedeInicial = null, aviso }) {
  const d = useCatalogos({ conTickets: true, conMantenimientos: true, conClientes: true });
  const { dialog, dialogEl } = useDialog();
  const [selId, setSelId] = useState(sedeInicial ? Number(sedeInicial) : null);
  const [form, setForm] = useState(null);        // sede en alta/edición
  const [formEquipo, setFormEquipo] = useState(null); // equipo nuevo desde la ficha de sede

  const equiposPorSede = useMemo(() => agrupar(d.equipos, 'sede_id'), [d.equipos]);
  const mantPorSede = useMemo(() => agrupar(d.mantenimientos, 'sede_id'), [d.mantenimientos]);
  const ticketsPorSede = useMemo(() => agrupar(d.tickets, 'sede_id'), [d.tickets]);

  // /innomax/mantenimientos ya viene ordenado por programado_para asc (vencidos
  // primero), así que el "próximo" de cada sede es el primero de su grupo.
  const proximo = useCallback((sedeId) => asArray(mantPorSede.get(sedeId)).find((m) => !m.realizado_at) || null, [mantPorSede]);

  const filas = useMemo(() => asArray(d.sedes).map((s) => {
    const abiertos = asArray(ticketsPorSede.get(s.id)).filter((t) => ABIERTOS.includes(t.estado)).length;
    return {
      ...s,
      _equipos: asArray(equiposPorSede.get(s.id)).length,
      _abiertos: abiertos,
      _mant: proximo(s.id),
      _ubicacion: [s.distrito, s.provincia, s.departamento].filter(Boolean).join(', '),
    };
  }), [d.sedes, equiposPorSede, ticketsPorSede, proximo]);

  const sede = filas.find((s) => s.id === selId) || null;
  const equiposSede = sede ? asArray(equiposPorSede.get(sede.id)) : [];
  const mantSede = sede ? asArray(mantPorSede.get(sede.id)) : [];
  const ticketsSede = sede ? asArray(ticketsPorSede.get(sede.id)) : [];

  const clientes = useMemo(() => opcionesCliente({ fichas: d.fichas, sedes: d.sedes }), [d.fichas, d.sedes]);
  const { borrar, borrando } = useBaja({ dialog, aviso, recargar: d.recargar });

  // Al editar se manda la fila del catálogo, no la derivada: los campos que
  // empiezan por "_" son conteos calculados acá y no existen en la tabla.
  const editar = (r) => setForm({
    id: r.id, cliente_id: r.cliente_id, codigo: r.codigo, nombre: r.nombre, direccion: r.direccion,
    distrito: r.distrito, provincia: r.provincia, departamento: r.departamento, activo: r.activo !== false,
  });

  const eliminarSede = (r) => borrar({
    url: API.sedes,
    id: r.id,
    titulo: '¿Eliminar la sede?',
    texto: `Se eliminará «${r.nombre || `Sede ${r.id}`}»${r._equipos ? `, que hoy tiene ${plural(r._equipos, 'equipo instalado', 'equipos instalados')}` : ''}. Si el servidor no lo permite por los registros que cuelgan de ella, te dirá el motivo.`,
    hecho: 'Sede eliminada.',
    alBorrar: () => { if (selId === r.id) setSelId(null); },
  });

  // Tras guardar se recarga del servidor y se abre la ficha de la sede tocada:
  // es la forma de ver el alta recién hecha sin refrescar la página.
  const trasGuardarSede = async ({ id }) => {
    setForm(null);
    await d.recargar();
    if (id != null) setSelId(Number(id));
  };

  const columnas = [
    { key: 'codigo', label: 'Código', width: 90, render: (r) => <code>{r.codigo || '—'}</code> },
    { key: 'nombre', label: 'Sede', render: (r) => (<><strong>{r.nombre || '—'}</strong><br /><small className="muted">{r.cliente || 'Sin cliente'}</small></>) },
    { key: '_ubicacion', label: 'Ubicación', render: (r) => <span className="muted" style={{ fontSize: 12 }}>{r._ubicacion || '—'}</span> },
    { key: '_equipos', label: 'Equipos', width: 80, render: (r) => <span style={{ fontVariantNumeric: 'tabular-nums', fontWeight: 700 }}>{r._equipos}</span> },
    {
      key: '_abiertos',
      label: 'Abiertas',
      width: 90,
      render: (r) => (r._abiertos > 0
        ? <Badge type="warning">{r._abiertos} abiertas</Badge>
        : <span className="muted" style={{ fontSize: 12 }}>Ninguna</span>),
    },
    {
      key: '_mant',
      label: 'Próximo mantenimiento',
      width: 190,
      render: (r) => (r._mant
        ? (
          <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{soloFecha(r._mant.programado_para)}</span>
            <EstadoMantenimiento m={r._mant} />
          </span>
        )
        : <span className="muted" style={{ fontSize: 12 }}>Sin programar</span>),
    },
    {
      key: '_acciones',
      label: '',
      width: 150,
      render: (r) => (
        <AccionesFila
          onEditar={() => editar(r)}
          onEliminar={() => eliminarSede(r)}
          borrando={borrando === r.id}
        />
      ),
    },
  ];

  return (
    <section className="panel span-12 inx">
      {dialogEl}
      <FormularioSede
        abierto={!!form}
        inicial={form}
        clientes={clientes}
        onCerrar={() => setForm(null)}
        onGuardado={trasGuardarSede}
        aviso={aviso}
      />
      <FormularioEquipo
        abierto={!!formEquipo}
        inicial={formEquipo}
        sedes={d.sedes}
        sistemas={d.sistemas}
        onCerrar={() => setFormEquipo(null)}
        onGuardado={async () => { setFormEquipo(null); await d.recargar(); }}
        aviso={aviso}
      />

      <Cabecera
        titulo={sede ? `Sede ${sede.nombre || ''}`.trim() : 'Sedes'}
        bajada={sede
          ? (sede.cliente || 'Sin cliente asignado')
          : 'Dónde está instalado el parque: equipos, incidencias abiertas y el próximo mantenimiento.'}
        acciones={<>
          {sede && <Button size="sm" onClick={() => setSelId(null)}>← Volver a sedes</Button>}
          {sede
            ? <Button size="sm" onClick={() => editar(sede)}>Editar sede</Button>
            : <Button size="sm" variant="primary" onClick={() => setForm({ ...SEDE_VACIA })}>+ Nueva sede</Button>}
          {sede && (
            <Button size="sm" variant="danger" onClick={() => eliminarSede(sede)} disabled={borrando === sede.id}>
              {borrando === sede.id ? '…' : 'Eliminar sede'}
            </Button>
          )}
          <Button size="sm" onClick={d.recargar} disabled={d.loading}>{d.loading ? '…' : 'Actualizar'}</Button>
        </>}
      />

      <AvisoError error={d.error} onReintentar={d.recargar} />

      {d.loading && !filas.length && <Cargando texto="Cargando sedes…" />}

      {!d.loading && !filas.length && (
        <Vacio
          icono="📍"
          titulo="No hay sedes activas"
          texto="El listado solo muestra sedes activas. Registra la primera acá, o revisa que las que esperabas ver no estén desactivadas."
          accion={<div style={{ display: 'inline-flex', gap: 6 }}>
            <Button variant="primary" onClick={() => setForm({ ...SEDE_VACIA })}>Crear la primera sede</Button>
            <Button onClick={d.recargar}>Volver a consultar</Button>
          </div>}
        />
      )}

      {filas.length > 0 && !sede && (
        <DataTable
          movil={{ tituloCol: 'nombre', subCol: '_ubicacion', valorCol: '_abiertos', valorEtiqueta: 'abiertas' }}
          rows={filas}
          columns={columnas}
          pageSize={10}
          summary="Toca una fila para abrir la ficha de la sede."
          onSelectRow={(r) => r && setSelId(r.id)}
        />
      )}

      {sede && (
        <>
          <div style={{
            display: 'flex', gap: 18, flexWrap: 'wrap',
            border: '1px solid var(--line)', borderLeft: `4px solid ${AZUL}`,
            borderRadius: 12, padding: '10px 12px', margin: '8px 0 10px',
          }}>
            <Dato label="Código">{sede.codigo || '—'}</Dato>
            <Dato label="Cliente">{sede.cliente || 'Sin cliente'}</Dato>
            <Dato label="Dirección">{sede.direccion || '—'}</Dato>
            <Dato label="Distrito">{sede.distrito || '—'}</Dato>
            <Dato label="Provincia">{sede.provincia || '—'}</Dato>
            <Dato label="Departamento">{sede.departamento || '—'}</Dato>
          </div>

          <section className="kpi-grid">
            <Kpi title="Equipos" value={equiposSede.length} detail="Activos en esta sede" />
            <Kpi title="Incidencias abiertas" value={sede._abiertos}
              detail={sede._abiertos ? 'Pendiente, evaluación o proceso' : 'Nada abierto'}
              tone={sede._abiertos > 0 ? 'warning' : 'success'} />
            <Kpi title="Próximo mantenimiento"
              value={sede._mant ? soloFecha(sede._mant.programado_para) : 'Sin programar'}
              detail={sede._mant ? (sede._mant.tipo || 'Programado') : 'No hay visitas pendientes'}
              tone={sede._mant && vencido(sede._mant) ? 'danger' : 'neutral'} />
            <Kpi title="Incidencias históricas" value={ticketsSede.length} detail="Registradas para la sede" />
          </section>

          <div style={{ margin: '10px 0' }}>
            <strong style={{ fontSize: 12.5 }}>Equipos por sistema</strong>
            <div style={{ marginTop: 6 }}><ChipsSistemas equipos={equiposSede} sistemas={d.sistemas} /></div>
          </div>

          <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <strong style={{ fontSize: 12.5 }}>Equipos instalados</strong>
            {/* Alta con la sede ya puesta: el 90% de las altas de equipo se hacen
                mirando la ficha de la sede, no el buscador del parque. */}
            <Button size="sm" onClick={() => setFormEquipo({ ...EQUIPO_VACIO, sede_id: sede.id })}>+ Añadir equipo</Button>
          </div>
          <div style={{ margin: '6px 0 12px' }}>
            {equiposSede.length === 0 ? (
              <Vacio icono="🔌" titulo="Esta sede no tiene equipos activos"
                texto="Los equipos se listan solo si están activos. Registra el primero con «Añadir equipo»."
                accion={<Button variant="primary" onClick={() => setFormEquipo({ ...EQUIPO_VACIO, sede_id: sede.id })}>Añadir equipo</Button>} />
            ) : (
              <TablaAncha min={640}>
                <thead>
                  <tr>
                    <th style={{ width: 100 }}>Código</th>
                    <th>Equipo</th>
                    <th style={{ width: 140 }}>Sistema</th>
                    <th style={{ width: 150 }}>Serie</th>
                    <th style={{ width: 110 }}>Instalado</th>
                  </tr>
                </thead>
                <tbody>
                  {equiposSede.map((e) => (
                    <tr key={e.id}>
                      <td><code>{e.codigo || '—'}</code></td>
                      <td>
                        <strong>{e.nombre || '—'}</strong>
                        <br /><small className="muted">{[e.marca, e.modelo].filter(Boolean).join(' ') || 'Sin marca ni modelo'}</small>
                      </td>
                      <td>{e.sistema || '—'}</td>
                      <td><code style={{ fontSize: 11.5 }}>{e.serie || '—'}</code></td>
                      <td style={{ fontVariantNumeric: 'tabular-nums' }}>{soloFecha(e.instalado_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </TablaAncha>
            )}
          </div>

          <strong style={{ fontSize: 12.5 }}>Mantenimientos pendientes</strong>
          <div style={{ margin: '6px 0 12px' }}>
            {mantSede.length === 0 ? (
              <p className="muted" style={{ fontSize: 12 }}>Sin mantenimientos pendientes para esta sede.</p>
            ) : (
              <TablaAncha min={600}>
                <thead>
                  <tr>
                    <th style={{ width: 110 }}>Programado</th>
                    <th style={{ width: 110 }}>Tipo</th>
                    <th>Descripción</th>
                    <th style={{ width: 130 }}>Técnico</th>
                    <th style={{ width: 120 }}>Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {mantSede.map((m) => (
                    <tr key={m.id}>
                      <td style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{soloFecha(m.programado_para)}</td>
                      <td>{m.tipo || '—'}</td>
                      <td>{m.descripcion || '—'}</td>
                      <td className="muted" style={{ fontSize: 12 }}>{m.tecnico || 'Sin asignar'}</td>
                      <td><EstadoMantenimiento m={m} /></td>
                    </tr>
                  ))}
                </tbody>
              </TablaAncha>
            )}
          </div>

          <strong style={{ fontSize: 12.5 }}>Últimas incidencias de la sede</strong>
          <div style={{ marginTop: 6 }}>
            {ticketsSede.length === 0 ? (
              <p className="muted" style={{ fontSize: 12 }}>Esta sede no registra incidencias.</p>
            ) : (
              <TablaAncha min={560}>
                <thead>
                  <tr>
                    <th style={{ width: 130 }}>Número</th>
                    <th>Falla</th>
                    <th style={{ width: 130 }}>Sistema</th>
                    <th style={{ width: 130 }}>Estado</th>
                    <th style={{ width: 120 }}>Abierta</th>
                  </tr>
                </thead>
                <tbody>
                  {ticketsSede.slice(0, 10).map((t) => (
                    <tr key={t.id}>
                      <td><span className="num-inc">{t.numero}</span></td>
                      <td>{t.falla || '—'}</td>
                      <td className="muted" style={{ fontSize: 12 }}>{t.sistema || '—'}</td>
                      <td><EstadoTicket estado={t.estado} /></td>
                      <td className="muted" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{fechaHora(t.created_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </TablaAncha>
            )}
          </div>
        </>
      )}
    </section>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// 3) EQUIPOS — buscador vivo sobre el parque completo
// ═════════════════════════════════════════════════════════════════════════════
function VistaEquipos({ aviso }) {
  // Sin tickets ni mantenimientos: acá lo único que importa es encontrar el
  // equipo, y traer 128 tickets solo retrasaría la primera pintada.
  const d = useCatalogos();
  const { dialog, dialogEl } = useDialog();
  const [q, setQ] = useState('');
  const [sedeId, setSedeId] = useState('');
  const [sistemaId, setSistemaId] = useState('');
  const [form, setForm] = useState(null);
  const [importando, setImportando] = useState(false);

  // Se filtra en memoria a propósito. El endpoint acepta sede_id y sistema_id,
  // pero son 340 filas en un solo viaje: filtrar acá responde en la misma
  // tecla, sin ida y vuelta por cada letra del buscador.
  const filtrados = useMemo(() => {
    const t = q.trim().toLowerCase();
    return asArray(d.equipos).filter((e) => {
      if (sedeId && String(e.sede_id) !== String(sedeId)) return false;
      if (sistemaId && String(e.sistema_id) !== String(sistemaId)) return false;
      if (!t) return true;
      return [e.serie, e.marca, e.modelo, e.codigo, e.nombre]
        .some((v) => String(v || '').toLowerCase().includes(t));
    });
  }, [d.equipos, q, sedeId, sistemaId]);

  const hayFiltro = Boolean(q.trim() || sedeId || sistemaId);
  const limpiar = () => { setQ(''); setSedeId(''); setSistemaId(''); };

  const { borrar, borrando } = useBaja({ dialog, aviso, recargar: d.recargar });

  const editar = (r) => setForm({
    id: r.id, sede_id: r.sede_id, sistema_id: r.sistema_id, codigo: r.codigo, nombre: r.nombre,
    marca: r.marca, modelo: r.modelo, serie: r.serie, instalado_at: r.instalado_at, activo: r.activo !== false,
  });

  const eliminarEquipo = (r) => borrar({
    url: API.equipos,
    id: r.id,
    titulo: '¿Eliminar el equipo?',
    texto: `Se eliminará «${r.nombre || `Equipo ${r.id}`}»${r.sede ? ` de la sede ${r.sede}` : ''}. Si tiene incidencias o mantenimientos asociados, el servidor lo impedirá y te dirá por qué.`,
    hecho: 'Equipo eliminado.',
  });

  // Tras un ALTA se quitan los filtros: el equipo nuevo casi nunca coincide con
  // la búsqueda que estaba escrita, y sin esto parecería que no se guardó. En
  // una edición se respetan, que el usuario estaba trabajando sobre ese recorte.
  const trasGuardarEquipo = async () => {
    const eraAlta = !form?.id;
    setForm(null);
    if (eraAlta && hayFiltro) {
      limpiar();
      aviso('Se quitaron los filtros para mostrarte el equipo guardado.', 'info');
    }
    await d.recargar();
  };

  const columnas = [
    { key: 'codigo', label: 'Código', width: 100, render: (r) => <code>{r.codigo || '—'}</code> },
    {
      key: 'nombre',
      label: 'Equipo',
      render: (r) => (<><strong>{r.nombre || '—'}</strong><br /><small className="muted">{[r.marca, r.modelo].filter(Boolean).join(' ') || 'Sin marca ni modelo'}</small></>),
    },
    { key: 'serie', label: 'Serie', width: 160, render: (r) => <code style={{ fontSize: 11.5 }}>{r.serie || '—'}</code> },
    { key: 'sistema', label: 'Sistema', width: 130, render: (r) => r.sistema || <span className="muted">—</span> },
    { key: 'sede', label: 'Sede', width: 150, render: (r) => r.sede || <span className="muted">Sin sede</span> },
    { key: 'instalado_at', label: 'Instalado', width: 110, render: (r) => <span style={{ fontVariantNumeric: 'tabular-nums' }}>{soloFecha(r.instalado_at)}</span> },
    {
      key: '_acciones',
      label: '',
      width: 150,
      render: (r) => (
        <AccionesFila
          onEditar={() => editar(r)}
          onEliminar={() => eliminarEquipo(r)}
          borrando={borrando === r.id}
        />
      ),
    },
  ];

  return (
    <section className="panel span-12 inx">
      {dialogEl}
      <FormularioEquipo
        abierto={!!form}
        inicial={form}
        sedes={d.sedes}
        sistemas={d.sistemas}
        onCerrar={() => setForm(null)}
        onGuardado={trasGuardarEquipo}
        aviso={aviso}
      />
      <ImportadorEquipos
        abierto={importando}
        onCerrar={() => setImportando(false)}
        onImportado={d.recargar}
        aviso={aviso}
      />

      <Cabecera
        titulo="Equipos"
        bajada="Todo el parque instalado. Busca por serie, marca o modelo y acota por sede o sistema."
        acciones={<>
          <Button size="sm" variant="primary" onClick={() => setForm({ ...EQUIPO_VACIO })}>+ Nuevo equipo</Button>
          <Button size="sm" onClick={() => setImportando(true)}>⬆️ Carga masiva</Button>
          <Button size="sm" onClick={d.recargar} disabled={d.loading}>{d.loading ? '…' : 'Actualizar'}</Button>
        </>}
      />

      <AvisoError error={d.error} onReintentar={d.recargar} />

      {/* Buscador vivo primero: es lo que se usa el 90% de las veces. */}
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end', margin: '8px 0 10px' }}>
        <div style={{ flex: '2 1 260px', minWidth: 0 }}>
          <Field label="Buscar equipo" hint="Serie, marca, modelo, código o nombre. Filtra mientras escribes.">
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Ej. HIK-2CD, DS-2CD2143, o la serie del equipo"
              autoComplete="off"
            />
          </Field>
        </div>
        <div style={{ flex: '1 1 170px', minWidth: 0 }}>
          <Field label="Sede">
            <select value={sedeId} onChange={(e) => setSedeId(e.target.value)}>
              <option value="">Todas las sedes</option>
              {asArray(d.sedes).map((s) => <option key={s.id} value={s.id}>{s.nombre || s.codigo || `Sede ${s.id}`}</option>)}
            </select>
          </Field>
        </div>
        <div style={{ flex: '1 1 170px', minWidth: 0 }}>
          <Field label="Sistema">
            <select value={sistemaId} onChange={(e) => setSistemaId(e.target.value)}>
              <option value="">Todos los sistemas</option>
              {/* Se respeta el orden que manda la API: es el mismo con el que el
                  bot de WhatsApp numera los sistemas al cliente. */}
              {asArray(d.sistemas).map((s) => <option key={s.id} value={s.id}>{s.nombre || s.codigo}</option>)}
            </select>
          </Field>
        </div>
        <div style={{ paddingBottom: 4 }}>
          <Button size="sm" onClick={limpiar} disabled={!hayFiltro}>Limpiar</Button>
        </div>
      </div>

      <p className="muted" style={{ fontSize: 12, margin: '0 0 8px' }}>
        {d.loading
          ? 'Cargando el parque…'
          : <><strong style={{ color: VERDE }}>{filtrados.length}</strong> de {d.equipos.length} equipos{hayFiltro ? ' con los filtros actuales' : ''}.</>}
      </p>

      {d.loading && !d.equipos.length && <Cargando texto="Cargando equipos…" />}

      {!d.loading && !d.equipos.length && (
        <Vacio
          icono="🔌"
          titulo="No hay equipos registrados"
          texto="El catálogo solo trae equipos activos. Registra el primero, o sube el parque completo de una vez con la carga masiva."
          accion={<div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'center' }}>
            <Button variant="primary" onClick={() => setForm({ ...EQUIPO_VACIO })}>Nuevo equipo</Button>
            <Button onClick={() => setImportando(true)}>Carga masiva</Button>
            <Button onClick={d.recargar}>Volver a consultar</Button>
          </div>}
        />
      )}

      {d.equipos.length > 0 && filtrados.length === 0 && (
        <Vacio
          icono="🔎"
          titulo="Ningún equipo coincide"
          texto={`Se revisaron los ${d.equipos.length} equipos del catálogo por serie, marca, modelo, código y nombre. Prueba con menos letras o quita un filtro.`}
          accion={<Button variant="primary" onClick={limpiar}>Quitar filtros</Button>}
        />
      )}

      {filtrados.length > 0 && (
        // El buscador propio de DataTable se apaga: el de arriba ya explica por
        // qué campos busca, y dos cajas de búsqueda en la misma pantalla confunden.
        <DataTable
          movil={{ tituloCol: 'nombre', subCol: '_ubicacion', valorCol: '_abiertos', valorEtiqueta: 'abiertas' }} rows={filtrados} columns={columnas} pageSize={15} pageSizeOptions={[15, 25, 50, 100]} searchable={false} sizeInFooter />
      )}
    </section>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// Router interno por `seccion` + exports por pantalla
// ═════════════════════════════════════════════════════════════════════════════
export function InnomaxCatalogosView({ seccion = 'clientes', routeParams, toast: toastProp }) {
  // El toast llega POR PROP desde App.jsx: es el único que tiene contenedor que
  // lo pinte. useToast() acá es solo red de seguridad para un montaje suelto
  // (tests, storybook), donde sin este puente los avisos se perderían callados.
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});

  if (seccion === 'sedes') return <VistaSedes sedeInicial={routeParams?.id} aviso={aviso} />;
  if (seccion === 'equipos') return <VistaEquipos aviso={aviso} />;
  return <VistaClientes aviso={aviso} />;
}

export function InnomaxClientesView(props) { return <InnomaxCatalogosView {...props} seccion="clientes" />; }
export function InnomaxSedesView(props) { return <InnomaxCatalogosView {...props} seccion="sedes" />; }
export function InnomaxEquiposView(props) { return <InnomaxCatalogosView {...props} seccion="equipos" />; }

export default InnomaxCatalogosView;
