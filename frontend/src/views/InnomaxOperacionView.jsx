// INNOMAX — Operación: mantenimientos, proyectos, usuarios y reportes.
//
// Cuatro pantallas en un fichero porque comparten el mismo lenguaje visual
// (chips de estado, tablas con overflow propio, cajas de vacío, modales de
// alta) y separarlas en cuatro módulos obligaba a duplicar esos helpers o a
// crear un quinto fichero solo para ellos.
//
// Nada de datos de adorno: todo sale de /innomax/*. Donde la API no expone un
// dato (tiempo de PRIMERA respuesta, descarga del archivo del informe) la
// pantalla lo dice con todas sus letras en vez de rellenar con cifras bonitas
// que el usuario tomaría por reales. Y una métrica que llega en `null` NO se
// pinta como 0: un cero es un dato ("no pasó nada"), un null es la ausencia de
// dato ("no se puede saber"), y confundirlos hace tomar decisiones al revés.
//
// Escrituras que consume (InnomaxOperacionController):
//   POST /innomax/mantenimientos              programar una visita
//   POST /innomax/mantenimientos/{id}/realizar  sellar la visita como hecha
//   POST /innomax/mantenimientos/{id}/informe   adjuntar el informe (multipart)
//   GET|POST /innomax/proyectos                 listar / dar de alta
//   POST /innomax/proyectos/{id}/entrega        registrar la fecha de entrega
//   GET|POST /innomax/usuarios · PUT /innomax/usuarios/{id}
//   GET  /innomax/reportes?desde=&hasta=
// El informe va en llamada aparte del "realizar" a propósito: si el archivo
// pesa o el disco falla, la visita ya quedó registrada como hecha y solo se
// reintenta el adjunto, en vez de perder las dos cosas juntas.

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { PaseGate, PaseRibbon } from './innomaxPase.jsx';
import {
  apiFetch, asArray, Button, downloadApiFile, Field, intFmt, Kpi, Modal, useDialog, useToast,
} from '../core/shared.jsx';

// ---------------------------------------------------------------------------
// Marca y estados
// ---------------------------------------------------------------------------

// Azul marino y verde de INNOMAX. Van aquí y no en BUSINESS_BRANDING porque
// ese objeto solo admite cinco claves de texto (appName, tagline, …).
const MARCA_AZUL = '#0d2340';
const MARCA_VERDE = '#00a651';

// El color NUNCA viaja solo: cada chip pinta el punto y además escribe la
// etiqueta, para quien no distingue el ámbar del morado o imprime en blanco y
// negro.
const ESTADOS = {
  pendiente:  { label: 'Pendiente',    color: '#e0a109' },
  evaluacion: { label: 'En evaluación', color: '#2b7fd4' },
  proceso:    { label: 'En proceso',   color: '#6d34b8' },
  resuelta:   { label: 'Resuelta',     color: MARCA_VERDE },
};
const ORDEN_ESTADOS = ['pendiente', 'evaluacion', 'proceso', 'resuelta'];

function ChipEstado({ estado }) {
  const e = ESTADOS[estado] || { label: estado || 'Sin estado', color: '#7d6469' };
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', gap: 5, whiteSpace: 'nowrap',
      border: `1px solid ${e.color}`, color: e.color, background: `${e.color}14`,
      borderRadius: 999, padding: '2px 9px', fontSize: 11.5, fontWeight: 700,
    }}>
      <i style={{ width: 7, height: 7, borderRadius: 999, background: e.color, flex: '0 0 auto' }} />
      {e.label}
    </span>
  );
}

// Chip genérico (tipo de mantenimiento, aviso, informe). Mismo criterio:
// borde + texto, el color es refuerzo, no el mensaje.
function Chip({ color = '#7d6469', children, fuerte = false }) {
  return (
    <span style={{
      display: 'inline-block', whiteSpace: 'nowrap',
      border: `1px solid ${color}`, color: fuerte ? '#fff' : color,
      background: fuerte ? color : `${color}14`,
      borderRadius: 999, padding: '2px 9px', fontSize: 11.5, fontWeight: 700,
    }}>{children}</span>
  );
}

// ---------------------------------------------------------------------------
// Estados de pantalla — cargando, error y vacío
// ---------------------------------------------------------------------------

function Cargando({ texto = 'Cargando…' }) {
  return (
    <div style={{ padding: '26px 12px', textAlign: 'center' }}>
      <p className="muted" style={{ fontSize: 13 }}>{texto}</p>
    </div>
  );
}

// Una pantalla en blanco cuando la API falla hace creer que el sistema está
// roto: siempre se dice qué pasó y se ofrece reintentar.
function CajaError({ mensaje, onReintentar }) {
  return (
    <div style={{
      border: '1.5px solid #dc2626', background: '#dc262610', borderRadius: 12,
      padding: '16px 14px', textAlign: 'center',
    }}>
      <div style={{ fontSize: 26 }}>⚠️</div>
      <p style={{ marginTop: 6, fontWeight: 700, color: '#dc2626' }}>No se pudo cargar la información</p>
      <p className="muted" style={{ marginTop: 4, fontSize: 12.5 }}>{mensaje}</p>
      {onReintentar && (
        <Button size="sm" variant="primary" onClick={onReintentar} style={{ marginTop: 10 }}>Reintentar</Button>
      )}
    </div>
  );
}

function Vacio({ icono = '📋', titulo, texto, children }) {
  return (
    <div style={{ textAlign: 'center', padding: '26px 12px', border: '1.5px dashed var(--line)', borderRadius: 12 }}>
      <div style={{ fontSize: 30 }}>{icono}</div>
      <p style={{ marginTop: 6, fontWeight: 700 }}>{titulo}</p>
      {texto && (
        <p className="muted" style={{ fontSize: 12.5, maxWidth: 560, margin: '4px auto 0' }}>{texto}</p>
      )}
      {children}
    </div>
  );
}

// Toda tabla ancha se desplaza DENTRO de su caja: si el scroll horizontal se lo
// come la página, en móvil se pierde la navegación entera.
function TablaScroll({ children }) {
  return <div style={{ overflowX: 'auto', width: '100%' }}>{children}</div>;
}

// Nota de honestidad: explica qué dato NO da la API y por qué lo que se ve es
// lo que hay. Se repite en las tres pantallas.
function NotaFuente({ children }) {
  return (
    <p className="muted" style={{
      fontSize: 12, lineHeight: 1.5, margin: '10px 0 0',
      borderLeft: `3px solid ${MARCA_AZUL}`, paddingLeft: 10,
    }}>{children}</p>
  );
}

// ---------------------------------------------------------------------------
// Fechas y números
// ---------------------------------------------------------------------------

const DIA_MS = 86400000;

// 'YYYY-MM-DD' se parsea con hora local explícita: `new Date('2025-04-10')` lo
// interpreta en UTC y en Lima (-5) retrocede al día 9.
function aFecha(v) {
  if (!v) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v;
  const s = String(v);
  const d = new Date(s.length <= 10 ? `${s}T00:00:00` : s);
  return Number.isNaN(d.getTime()) ? null : d;
}
const fecha = (v) => {
  const d = aFecha(v);
  return d ? d.toLocaleDateString('es-PE', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';
};
const fechaHora = (v) => {
  const d = aFecha(v);
  return d ? d.toLocaleString('es-PE', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—';
};
const hoy0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
const diasEntre = (a, b) => Math.round((b.getTime() - a.getTime()) / DIA_MS);
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Duración legible a partir de horas decimales.
function duracion(horas) {
  if (horas == null || !Number.isFinite(horas)) return '—';
  if (horas < 1) return `${Math.max(1, Math.round(horas * 60))} min`;
  if (horas < 48) {
    const h = Math.floor(horas);
    const m = Math.round((horas - h) * 60);
    return m ? `${h} h ${m} min` : `${h} h`;
  }
  const d = horas / 24;
  return `${d.toFixed(1)} días`;
}

// Mediana además de promedio: un solo ticket olvidado tres semanas abierto
// dispara la media y haría parecer lento a todo el equipo.
function mediana(nums) {
  if (!nums.length) return null;
  const s = [...nums].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
const promedio = (nums) => (nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null);

// Barra horizontal para los rankings. El número va SIEMPRE escrito al lado:
// la barra es apoyo visual, no el dato.
function BarraRanking({ valor, max, color = MARCA_AZUL }) {
  const pct = max > 0 ? Math.round((Number(valor) || 0) * 100 / max) : 0;
  return (
    <div style={{ background: 'var(--line)', borderRadius: 999, height: 8, minWidth: 90, overflow: 'hidden' }}>
      <div style={{ width: `${Math.max(pct, valor ? 4 : 0)}%`, height: '100%', background: color }} />
    </div>
  );
}

const num = { fontVariantNumeric: 'tabular-nums' };

// Cabecera común: título, bajada y acciones a la derecha.
function Cabecera({ titulo, bajada, children }) {
  // Una sola fila que no se rompe: título a la izquierda, acciones ancladas a
  // la derecha; la bajada va debajo del título, corta y pegada (los botones
  // NUNCA caen a una segunda línea suelta como antes).
  return (
    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap', marginBottom: 14 }}>
      <div style={{ minWidth: 0, flex: '1 1 260px' }}>
        <h2 style={{ borderLeft: `4px solid ${MARCA_AZUL}`, paddingLeft: 9, margin: 0, fontSize: 18 }}>{titulo}</h2>
        {bajada && <p className="muted" style={{ margin: '3px 0 0 13px', fontSize: 12.5 }}>{bajada}</p>}
      </div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', flex: 'none' }}>{children}</div>
    </div>
  );
}

// Carga de sedes y sistemas para los selectores. Se comparte entre pantallas.
// Si el catálogo falla, los filtros quedan vacíos pero la pantalla principal
// sigue viva: el listado no depende de ellos.
function useCatalogos(aviso) {
  const [sedes, setSedes] = useState([]);
  const [sistemas, setSistemas] = useState([]);

  useEffect(() => {
    let vivo = true;
    Promise.all([apiFetch('/innomax/sedes'), apiFetch('/innomax/sistemas')])
      .then(([s, sis]) => {
        if (!vivo) return;
        setSedes(asArray(s?.items));
        // NO se reordena: el orden que manda la API es el que numera el bot de
        // WhatsApp, y si aquí sale distinto el «2» del cliente sería otro sistema.
        setSistemas(asArray(sis?.items));
      })
      .catch((e) => { if (vivo) aviso(e?.message || 'No se pudieron cargar sedes y sistemas.', 'warning'); });
    return () => { vivo = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return { sedes, sistemas };
}

// ---------------------------------------------------------------------------
// Piezas comunes de los formularios
// ---------------------------------------------------------------------------

const hoyISO = () => ymd(new Date());

// Un valor vacío se manda como null y no como '': la columna es nullable y un
// string vacío pasaría la validación `nullable` dejando basura en la tabla que
// luego no se distingue de "no informado".
const oNulo = (v) => {
  const s = typeof v === 'string' ? v.trim() : v;
  return s === '' || s === undefined ? null : s;
};
const oNuloId = (v) => (v ? Number(v) : null);

// apiFetch solo propaga `message` (core/shared.jsx hace new Error(payload.message)),
// así que el detalle campo a campo de un 422 nunca llega hasta aquí. Se valida
// en el cliente lo que es obligatorio y el mensaje del servidor se muestra
// entero dentro del propio modal, donde el usuario está mirando.
function ErrorModal({ mensaje }) {
  if (!mensaje) return null;
  return (
    <div style={{
      border: '1.5px solid #dc2626', background: '#dc262610', borderRadius: 10,
      padding: '9px 12px', marginBottom: 12, fontSize: 12.5, color: '#dc2626', fontWeight: 600,
    }}>{mensaje}</div>
  );
}

// Explicación destacada dentro de un modal o panel. No es decoración: hay
// campos (la fecha de entrega de un proyecto) que disparan automatismos, y
// quien los rellena tiene que saber qué está encendiendo.
function Explicacion({ titulo, children }) {
  return (
    <div style={{
      border: `1.5px solid ${MARCA_AZUL}`, background: `${MARCA_AZUL}0d`, borderRadius: 10,
      padding: '10px 12px', marginBottom: 12,
    }}>
      {titulo && <strong style={{ fontSize: 13 }}>{titulo}</strong>}
      <p style={{ margin: titulo ? '4px 0 0' : 0, fontSize: 12.3, lineHeight: 1.55 }}>{children}</p>
    </div>
  );
}

// Tope del adjunto. 10 MB es el mismo límite que valida el backend en las
// subidas del sistema (`max:10240` en KB): comprobarlo también aquí evita
// mandar 40 MB por la red para que el servidor los rechace al final.
const MAX_INFORME_MB = 10;

// ---------------------------------------------------------------------------
// Proyectos — la fecha de entrega es la que arma el recordatorio del año
// ---------------------------------------------------------------------------

function useProyectos() {
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const cargar = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const r = await apiFetch('/innomax/proyectos');
      setItems(asArray(r?.items));
    } catch (e) {
      setError(e?.message || 'La API de proyectos no respondió.');
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  // `disponible` distingue "el endpoint contestó y no hay proyectos" de "el
  // endpoint no contesta": en el primer caso la pantalla invita a dar de alta,
  // en el segundo avisa de la avería. Pintar el mismo vacío para los dos haría
  // creer que la empresa no tiene proyectos cuando en realidad no se sabe.
  return { items, loading, error, recargar: cargar, disponible: !error };
}

// El aniversario se calcula con setFullYear sobre una COPIA: sumar 365 días en
// milisegundos se desfasa un día en cada año bisiesto y el aviso saldría el 30
// de un mes que el cliente tiene apuntado como el 31.
function masUnAnio(v) {
  const d = aFecha(v);
  if (!d) return null;
  const a = new Date(d.getTime());
  a.setFullYear(a.getFullYear() + 1);
  return a;
}

// Estado del recordatorio de un proyecto. El año de servicio se cumple 12 meses
// después de la entrega y el contacto comercial se hace un mes antes.
function recordatorioProyecto(p) {
  const aniv = masUnAnio(p?.entregado_at);
  if (!aniv) {
    return { sinFecha: true, texto: 'Sin fecha de entrega no hay año que contar: el recordatorio no se programa.' };
  }
  const dias = diasEntre(hoy0(), aniv);

  if (p.aviso_11m_at) {
    return { aniv, dias, chip: <Chip color={MARCA_VERDE}>Aviso enviado</Chip>, texto: fechaHora(p.aviso_11m_at) };
  }
  if (dias < -DIAS_VENCIDO) {
    return { aniv, dias, chip: <Chip color="#7d6469">Fuera de ventana</Chip>, texto: `Cumplió el año el ${fecha(aniv)}` };
  }
  if (dias < 0) {
    return { aniv, dias, chip: <Chip color="#dc2626" fuerte>Aviso vencido</Chip>, texto: `Cumplió el año hace ${Math.abs(dias)} d` };
  }
  if (dias <= DIAS_AVISO) {
    return { aniv, dias, chip: <Chip color="#e0a109" fuerte>Toca avisar</Chip>, texto: `Cumple el año en ${dias} d` };
  }
  return {
    aniv, dias, chip: <Chip color={MARCA_AZUL}>Programado</Chip>,
    texto: `Avisa el ${fecha(new Date(aniv.getTime() - DIAS_AVISO * DIA_MS))}`,
  };
}

const FORM_PROYECTO = { nombre: '', codigo: '', sede_id: '', descripcion: '', entregado_at: '' };

/**
 * Panel de proyectos. Se monta en dos sitios (pestaña de Mantenimientos y
 * pantalla propia) sobre el MISMO hook `proy` que le pasa quien lo usa: si
 * cada uno cargase su lista, el aviso de los 11 meses y la tabla podrían
 * contradecirse en la misma pantalla.
 */
function PanelProyectos({ aviso, dialog, sedes, proy }) {
  const [modal, setModal] = useState(null); // {modo:'nuevo'} | {modo:'entrega', p}
  const [form, setForm] = useState(FORM_PROYECTO);
  const [fechaEntrega, setFechaEntrega] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState('');
  const [errores, setErrores] = useState({});

  const abrirNuevo = () => {
    setForm(FORM_PROYECTO); setErrores({}); setErrorForm('');
    setModal({ modo: 'nuevo' });
  };
  const abrirEntrega = (p) => {
    setFechaEntrega(p.entregado_at ? String(p.entregado_at).slice(0, 10) : hoyISO());
    setErrores({}); setErrorForm('');
    setModal({ modo: 'entrega', p });
  };

  const cambiar = (campo) => (ev) => {
    const v = ev?.target?.value ?? '';
    setForm((f) => ({ ...f, [campo]: v }));
    setErrores((e) => (e[campo] ? { ...e, [campo]: '' } : e));
  };

  async function crear() {
    const errs = {};
    if (!form.nombre.trim()) errs.nombre = 'El nombre del proyecto es obligatorio.';
    setErrores(errs);
    if (Object.keys(errs).length) return;

    // El cliente NO se pide aparte: sale de la sede elegida. Pedirlo por
    // separado permite guardar una sede del cliente A con el cliente B.
    const sede = sedes.find((s) => String(s.id) === String(form.sede_id));

    setGuardando(true); setErrorForm('');
    try {
      await apiFetch('/innomax/proyectos', {
        method: 'POST',
        body: JSON.stringify({
          nombre: form.nombre.trim(),
          codigo: oNulo(form.codigo),
          descripcion: oNulo(form.descripcion),
          sede_id: oNuloId(form.sede_id),
          cliente_id: sede?.cliente_id ?? null,
          entregado_at: oNulo(form.entregado_at),
        }),
      });
      setModal(null);
      aviso(`Proyecto «${form.nombre.trim()}» registrado.`, 'success');
      await proy.recargar();
    } catch (e) {
      setErrorForm(e?.message || 'No se pudo guardar el proyecto.');
    } finally {
      setGuardando(false);
    }
  }

  async function guardarEntrega() {
    if (!fechaEntrega) { setErrores({ entregado_at: 'Elige la fecha de entrega.' }); return; }
    const p = modal.p;
    const aniv = masUnAnio(fechaEntrega);

    // Confirmación real, no de trámite: al guardar esta fecha queda armado un
    // aviso que saldrá solo, y el usuario debe saber para cuándo.
    const ok = await dialog.confirm({
      title: 'Registrar la entrega',
      text: `«${p.nombre}» quedará entregado el ${fecha(fechaEntrega)}. A partir de esa fecha el sistema avisará a los 11 meses (alrededor del ${fecha(new Date(aniv.getTime() - DIAS_AVISO * DIA_MS))}) para renovar el servicio antes de que cumpla el año, el ${fecha(aniv)}.`,
    });
    if (!ok) return;

    setGuardando(true); setErrorForm('');
    try {
      await apiFetch(`/innomax/proyectos/${p.id}/entrega`, {
        method: 'POST',
        body: JSON.stringify({ entregado_at: fechaEntrega }),
      });
      setModal(null);
      aviso(`Entrega registrada: el recordatorio saldrá antes del ${fecha(aniv)}.`, 'success');
      await proy.recargar();
    } catch (e) {
      setErrorForm(e?.message || 'No se pudo registrar la entrega.');
    } finally {
      setGuardando(false);
    }
  }

  const sinEntrega = proy.items.filter((p) => !p.entregado_at).length;

  return (
    <>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <Button size="sm" variant="primary" onClick={abrirNuevo}>＋ Nuevo proyecto</Button>
        <Button size="sm" onClick={proy.recargar} disabled={proy.loading}>{proy.loading ? '…' : 'Actualizar'}</Button>
        {sinEntrega > 0 && (
          <span style={{ fontSize: 12.3 }}>
            <Chip color="#e0a109">{intFmt(sinEntrega)} sin fecha de entrega</Chip>
          </span>
        )}
      </div>

      <Explicacion titulo="Para qué sirve la fecha de entrega">
        No es un dato de archivo. Es la fecha que arma el <strong>recordatorio automático del
        año</strong>: el sistema cuenta 12 meses desde ella y saca el proyecto a la banda de aviso
        cuando faltan <strong>{DIAS_AVISO} días</strong> —al cumplir los 11 meses— para que la
        renovación del servicio se converse antes del vencimiento. Un proyecto sin esta fecha
        <strong> nunca genera aviso</strong>: no aparece en la banda y nadie se entera de que
        venció.
      </Explicacion>

      {proy.error ? (
        <CajaError mensaje={proy.error} onReintentar={proy.recargar} />
      ) : proy.loading ? (
        <Cargando texto="Cargando proyectos…" />
      ) : proy.items.length === 0 ? (
        <Vacio
          icono="🏗️"
          titulo="Todavía no hay proyectos registrados"
          texto="Un proyecto es una instalación entregada a un cliente. Al darlo de alta con su fecha de entrega queda programado el recordatorio de los 11 meses."
        >
          <div style={{ marginTop: 10 }}>
            <Button size="sm" variant="primary" onClick={abrirNuevo}>＋ Registrar el primero</Button>
          </div>
        </Vacio>
      ) : (
        <TablaScroll>
          <table className="std-table" style={{ minWidth: 900 }}>
            <thead>
              <tr>
                <th>Proyecto</th>
                <th>Cliente</th>
                <th>Sede</th>
                <th>Entregado</th>
                <th>Cumple el año</th>
                <th>Recordatorio</th>
                <th style={{ width: 150 }}></th>
              </tr>
            </thead>
            <tbody>
              {proy.items.map((p) => {
                const r = recordatorioProyecto(p);
                return (
                  <tr key={p.id}>
                    <td>
                      <strong>{p.nombre}</strong>
                      {p.codigo && <div className="muted" style={{ fontSize: 11.5 }}>{p.codigo}</div>}
                      {p.descripcion && (
                        <div className="muted" style={{ fontSize: 11.5, maxWidth: 280 }}>{p.descripcion}</div>
                      )}
                    </td>
                    <td>{p.cliente || <span className="muted">—</span>}</td>
                    <td>{p.sede || <span className="muted">—</span>}</td>
                    <td style={num}>{p.entregado_at ? fecha(p.entregado_at) : <Chip color="#e0a109">Sin registrar</Chip>}</td>
                    <td style={num}>{r.aniv ? fecha(r.aniv) : <span className="muted">—</span>}</td>
                    <td style={{ fontSize: 12 }}>
                      {r.chip}
                      <div className="muted" style={{ fontSize: 11.5, marginTop: r.chip ? 3 : 0 }}>{r.texto}</div>
                    </td>
                    <td>
                      <Button size="sm" variant={p.entregado_at ? undefined : 'primary'} onClick={() => abrirEntrega(p)}>
                        {p.entregado_at ? 'Corregir entrega' : 'Registrar entrega'}
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TablaScroll>
      )}

      <NotaFuente>
        La columna «Cumple el año» se calcula sumando
        12 meses a <code>entregado_at</code>; «Aviso enviado» aparece cuando el backend ya selló{' '}
        <code>aviso_11m_at</code>, y mientras eso no ocurra la fila dice cuándo toca. Aquí no se
        edita el resto de la ficha del proyecto: esta pantalla solo da de alta y registra la
        entrega, que es lo que enciende el recordatorio.
      </NotaFuente>

      {/* ---------------- Modal: nuevo proyecto ---------------- */}
      <Modal
        open={modal?.modo === 'nuevo'}
        width="lg"
        title="🏗️ Nuevo proyecto"
        onClose={guardando ? undefined : () => setModal(null)}
        footer={<>
          <Button onClick={() => setModal(null)} disabled={guardando}>Cancelar</Button>
          <Button variant="primary" onClick={crear} disabled={guardando}>
            {guardando ? 'Guardando…' : 'Registrar proyecto'}
          </Button>
        </>}
      >
        <ErrorModal mensaje={errorForm} />
        <Field label="Nombre del proyecto *" error={errores.nombre}>
          <input
            value={form.nombre} onChange={cambiar('nombre')} maxLength={200}
            placeholder="Ej. CCTV 16 cámaras — sede Surco"
          />
        </Field>
        <div className="grid-12" style={{ gap: 12 }}>
          <div className="span-6">
            <Field label="Código" hint="Opcional. Debe ser único dentro de la empresa.">
              <input value={form.codigo} onChange={cambiar('codigo')} maxLength={32} placeholder="PRY-2026-014" />
            </Field>
          </div>
          <div className="span-6">
            <Field label="Sede" hint="El cliente se toma de la sede elegida, no se pide aparte.">
              <select value={form.sede_id} onChange={cambiar('sede_id')}>
                <option value="">Sin sede asignada</option>
                {sedes.map((s) => (
                  <option key={s.id} value={s.id}>{s.nombre}{s.cliente ? ` — ${s.cliente}` : ''}</option>
                ))}
              </select>
            </Field>
          </div>
        </div>
        <Field label="Descripción">
          <textarea rows={2} value={form.descripcion} onChange={cambiar('descripcion')} placeholder="Qué se instaló y con qué alcance." />
        </Field>
        <Field
          label="Fecha de entrega"
          hint="Déjala vacía si el proyecto aún no se entrega; podrás registrarla después con «Registrar entrega». De esta fecha sale el recordatorio de los 11 meses."
        >
          <input type="date" value={form.entregado_at} onChange={cambiar('entregado_at')} max={hoyISO()} />
        </Field>
      </Modal>

      {/* ---------------- Modal: registrar entrega ---------------- */}
      <Modal
        open={modal?.modo === 'entrega'}
        width="md"
        title={modal?.modo === 'entrega' ? `📦 Entrega — ${modal.p.nombre}` : ''}
        onClose={guardando ? undefined : () => setModal(null)}
        footer={<>
          <Button onClick={() => setModal(null)} disabled={guardando}>Cancelar</Button>
          <Button variant="primary" onClick={guardarEntrega} disabled={guardando}>
            {guardando ? 'Guardando…' : 'Guardar entrega'}
          </Button>
        </>}
      >
        <ErrorModal mensaje={errorForm} />
        <Explicacion titulo="Esta fecha enciende el aviso automático">
          Al guardarla, el sistema cuenta 12 meses y avisa {DIAS_AVISO} días antes para renovar el
          servicio. Si la corriges, el recordatorio se recalcula sobre la nueva fecha.
        </Explicacion>
        <Field label="Fecha de entrega *" error={errores.entregado_at}>
          <input
            type="date" value={fechaEntrega} max={hoyISO()}
            onChange={(e) => { setFechaEntrega(e.target.value); setErrores({}); }}
          />
        </Field>
        {masUnAnio(fechaEntrega) && (
          <p className="muted" style={{ fontSize: 12.3, marginTop: 6 }}>
            Cumple el año el <strong>{fecha(masUnAnio(fechaEntrega))}</strong> · el aviso saldrá
            alrededor del <strong>{fecha(new Date(masUnAnio(fechaEntrega).getTime() - DIAS_AVISO * DIA_MS))}</strong>.
          </p>
        )}
      </Modal>
    </>
  );
}

/** Pantalla propia de proyectos (misma tabla que la pestaña de Mantenimientos). */
export function InnomaxProyectosView({ toast: toastProp }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();
  const { sedes } = useCatalogos(aviso);
  const proy = useProyectos();

  return (
    <>
      {dialogEl}
      <section className="panel span-12 inx">
        <Cabecera
          titulo="Proyectos"
          bajada="Instalaciones entregadas a cliente. La fecha de entrega es la que programa el recordatorio del año de servicio."
        />
        <PanelProyectos aviso={aviso} dialog={dialog} sedes={sedes} proy={proy} />
      </section>
    </>
  );
}

// ===========================================================================
// 1) MANTENIMIENTOS — agenda + aviso automático de los 11 meses
// ===========================================================================

// Ventana del aviso: el año de servicio se cumple 12 meses después de la
// entrega y el contacto comercial se hace un mes antes. 30 días de margen a
// cada lado: a la izquierda «toca avisar», a la derecha «se pasó la fecha».
const DIAS_AVISO = 30;
const DIAS_VENCIDO = 30;

// Formulario de una visita nueva. Fuera del componente para que sea la MISMA
// referencia en cada reset: declarado dentro, cada render crearía un objeto
// distinto y cualquier efecto que lo mirase se dispararía en bucle.
const FORM_VISITA = {
  tipo: 'preventivo', programado_para: '', sede_id: '', sistema_id: '',
  equipo_id: '', tecnico: '', descripcion: '',
};

export function InnomaxMantenimientosView({ toast: toastProp }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [tab, setTab] = useState('agenda'); // 'agenda' | 'proyectos'
  const [soloPendientes, setSoloPendientes] = useState(true);
  const [sedeId, setSedeId] = useState('');
  const [sistemaId, setSistemaId] = useState('');
  const [agenda, setAgenda] = useState([]);
  const [equipos, setEquipos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Modales de escritura: uno solo a la vez, así que un único estado con el
  // modo dentro. Tres booleanos independientes permitían abrir dos a la vez.
  const [modal, setModal] = useState(null); // {modo:'programar'} | {modo:'realizar'|'informe', m}
  const [verAvisos, setVerAvisos] = useState(false); // la franja de los 11 meses, plegada
  const [pag, setPag] = useState(1);
  const [porPag, setPorPag] = useState(25);
  const [form, setForm] = useState(FORM_VISITA);
  const [errores, setErrores] = useState({});
  const [errorForm, setErrorForm] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [archivo, setArchivo] = useState(null);

  const { sedes, sistemas } = useCatalogos(aviso);
  const proy = useProyectos();

  const cargar = useCallback(async () => {
    setLoading(true); setError('');
    const qs = new URLSearchParams({ pendientes: soloPendientes ? '1' : '0', limit: '300' });
    const qe = new URLSearchParams();
    if (sedeId) { qs.set('sede_id', sedeId); qe.set('sede_id', sedeId); }
    if (sistemaId) { qs.set('sistema_id', sistemaId); qe.set('sistema_id', sistemaId); }
    try {
      const [ag, eq] = await Promise.all([
        apiFetch(`/innomax/mantenimientos?${qs.toString()}`),
        apiFetch(`/innomax/equipos${qe.toString() ? `?${qe.toString()}` : ''}`),
      ]);
      setAgenda(asArray(ag?.items));
      setEquipos(asArray(eq?.items));
    } catch (e) {
      setError(e?.message || 'La API de mantenimientos no respondió.');
      setAgenda([]); setEquipos([]);
    } finally {
      setLoading(false);
    }
  }, [soloPendientes, sedeId, sistemaId]);

  useEffect(() => { cargar(); }, [cargar]);
  useEffect(() => { setPag(1); }, [soloPendientes, sedeId, sistemaId]);

  // --- Escrituras ------------------------------------------------------------

  const cambiar = (campo) => (ev) => {
    const v = ev?.target?.value ?? '';
    setForm((f) => ({ ...f, [campo]: v }));
    setErrores((e) => (e[campo] ? { ...e, [campo]: '' } : e));
  };

  const abrirProgramar = () => {
    // Se arranca con los filtros activos ya puestos: si el usuario está mirando
    // la sede X, la visita que va a programar es casi seguro de esa sede.
    setForm({ ...FORM_VISITA, programado_para: hoyISO(), sede_id: sedeId, sistema_id: sistemaId });
    setErrores({}); setErrorForm(''); setArchivo(null);
    setModal({ modo: 'programar' });
  };

  const abrirRealizar = (m) => {
    setForm({
      ...FORM_VISITA,
      programado_para: hoyISO(),          // aquí significa "fecha de realización"
      tecnico: m.tecnico || '',
      descripcion: '',
    });
    setErrores({}); setErrorForm(''); setArchivo(null);
    setModal({ modo: 'realizar', m });
  };

  const abrirInforme = (m) => {
    setErrores({}); setErrorForm(''); setArchivo(null);
    setModal({ modo: 'informe', m });
  };

  // Sube el informe de una visita. Devuelve true/false en vez de lanzar: quien
  // la llama después de "realizar" necesita poder decir «la visita quedó
  // registrada, el archivo no» en lugar de perder las dos cosas.
  const subirInforme = useCallback(async (id, file) => {
    const fd = new FormData();
    fd.append('file', file);
    // Sin headers: apiFetch NO pone Content-Type cuando el body es FormData, y
    // ponerlo a mano rompe el boundary que genera el navegador.
    await apiFetch(`/innomax/mantenimientos/${id}/informe`, { method: 'POST', body: fd });
  }, []);

  // Descarga el parte. No es un <a href>: el endpoint va autenticado y un
  // enlace normal viaja sin el Bearer, así que devolvería un 401 que el
  // navegador enseña como página en blanco. downloadApiFile pone la cabecera,
  // recibe el binario y respeta el nombre original del Content-Disposition.
  const [bajando, setBajando] = useState(null);
  const verInforme = useCallback(async (m) => {
    setBajando(m.id);
    try {
      await downloadApiFile(`/innomax/mantenimientos/${m.id}/informe`, `informe-mantenimiento-${m.id}.pdf`);
    } catch (e) {
      aviso(e?.message || 'No se pudo descargar el informe.', 'warning');
    } finally {
      setBajando(null);
    }
  }, [aviso]);

  const validarArchivo = (file) => {
    if (!file) return '';
    if (file.size > MAX_INFORME_MB * 1024 * 1024) {
      return `El archivo pesa ${(file.size / 1048576).toFixed(1)} MB y el máximo son ${MAX_INFORME_MB} MB.`;
    }
    return '';
  };

  async function programar() {
    const errs = {};
    if (!form.programado_para) errs.programado_para = 'Elige la fecha de la visita.';
    setErrores(errs);
    if (Object.keys(errs).length) return;

    const sede = sedes.find((s) => String(s.id) === String(form.sede_id));

    setGuardando(true); setErrorForm('');
    try {
      await apiFetch('/innomax/mantenimientos', {
        method: 'POST',
        body: JSON.stringify({
          tipo: form.tipo,
          programado_para: form.programado_para,
          descripcion: oNulo(form.descripcion),
          tecnico: oNulo(form.tecnico),
          sede_id: oNuloId(form.sede_id),
          sistema_id: oNuloId(form.sistema_id),
          equipo_id: oNuloId(form.equipo_id),
          // El cliente sale de la sede: pedirlo aparte deja guardar la sede de
          // un cliente con el nombre de otro.
          cliente_id: sede?.cliente_id ?? null,
        }),
      });
      setModal(null);
      aviso(`Visita ${form.tipo} programada para el ${fecha(form.programado_para)}.`, 'success');
      await cargar();
    } catch (e) {
      setErrorForm(e?.message || 'No se pudo programar la visita.');
    } finally {
      setGuardando(false);
    }
  }

  async function realizar() {
    const m = modal.m;
    const errs = {};
    if (!form.programado_para) errs.programado_para = 'Indica la fecha en que se hizo la visita.';
    const errArchivo = validarArchivo(archivo);
    if (errArchivo) errs.archivo = errArchivo;
    setErrores(errs);
    if (Object.keys(errs).length) return;

    // Sellar la visita la saca de la agenda de pendientes; se pregunta antes
    // porque deshacerlo no es un botón de esta pantalla.
    const ok = await dialog.confirm({
      title: '¿Marcar la visita como realizada?',
      text: `Quedará registrada con fecha ${fecha(form.programado_para)} y saldrá de la agenda de pendientes.`,
    });
    if (!ok) return;

    setGuardando(true); setErrorForm('');
    try {
      await apiFetch(`/innomax/mantenimientos/${m.id}/realizar`, {
        method: 'POST',
        body: JSON.stringify({
          realizado_at: form.programado_para,
          tecnico: oNulo(form.tecnico),
          // `notas` (plural) es la columna real: es lo que el técnico ENCONTRÓ
          // en la visita, aparte de `descripcion`, que es lo que se prometió al
          // programarla. Con la clave en singular el backend la descartaba en
          // silencio y el hallazgo se perdía sin que nadie viera un error.
          notas: oNulo(form.descripcion),
        }),
      });
    } catch (e) {
      setErrorForm(e?.message || 'No se pudo marcar la visita como realizada.');
      setGuardando(false);
      return;
    }

    // La visita YA está registrada. Si el adjunto falla a partir de aquí, se
    // cierra el modal igual y se dice exactamente qué quedó pendiente: repetir
    // el "realizar" para reintentar el archivo lo registraría dos veces.
    let avisoArchivo = '';
    if (archivo) {
      try {
        await subirInforme(m.id, archivo);
      } catch (e) {
        avisoArchivo = e?.message || 'no se pudo subir el archivo';
      }
    }

    setGuardando(false);
    setModal(null);
    if (avisoArchivo) {
      aviso(`Visita registrada como realizada, pero el informe no se adjuntó (${avisoArchivo}). Vuelve a intentarlo con «Adjuntar informe».`, 'warning');
    } else {
      aviso(archivo ? 'Visita realizada e informe adjuntado.' : 'Visita marcada como realizada.', 'success');
    }
    await cargar();
  }

  async function guardarInforme() {
    const m = modal.m;
    if (!archivo) { setErrores({ archivo: 'Elige el archivo del informe.' }); return; }
    const errArchivo = validarArchivo(archivo);
    if (errArchivo) { setErrores({ archivo: errArchivo }); return; }

    if (m.informe_ruta) {
      const ok = await dialog.confirm({
        title: '¿Reemplazar el informe adjunto?',
        text: 'Esta visita ya tiene un informe registrado. El nuevo archivo pasa a ser el vigente.',
        danger: true,
      });
      if (!ok) return;
    }

    setGuardando(true); setErrorForm('');
    try {
      await subirInforme(m.id, archivo);
      setModal(null);
      aviso('Informe adjuntado.', 'success');
      await cargar();
    } catch (e) {
      setErrorForm(e?.message || 'No se pudo subir el informe.');
    } finally {
      setGuardando(false);
    }
  }

  // Equipos que caben en la visita que se está programando: filtrar por la sede
  // y el sistema elegidos evita ofrecer una cámara de otra sede en el selector.
  const equiposDelForm = useMemo(() => equipos.filter((e) => (
    (!form.sede_id || String(e.sede_id) === String(form.sede_id))
    && (!form.sistema_id || String(e.sistema_id) === String(form.sistema_id))
  )), [equipos, form.sede_id, form.sistema_id]);

  // --- Aviso de los 11 meses -------------------------------------------------
  // Respaldo cuando /innomax/proyectos no responde: lo más cercano a «entrega»
  // es la fecha de instalación del equipo (instalado_at de /innomax/equipos).
  // Se agrupa por sede + sistema + fecha, porque una entrega instala varios
  // equipos el mismo día y contarlos sueltos repetiría el mismo aviso decenas
  // de veces.
  const aniversarios = useMemo(() => {
    const hoy = hoy0();
    const grupos = new Map();

    for (const e of equipos) {
      const inst = aFecha(e.instalado_at);
      if (!inst) continue;
      const clave = `${e.sede_id || 0}|${e.sistema_id || 0}|${e.instalado_at}`;
      if (!grupos.has(clave)) {
        const aniv = new Date(inst.getTime());
        aniv.setFullYear(aniv.getFullYear() + 1);
        grupos.set(clave, {
          clave,
          sedeId: e.sede_id, sede: e.sede || null,
          sistemaId: e.sistema_id, sistema: e.sistema || null,
          instalado: e.instalado_at, aniversario: aniv,
          dias: diasEntre(hoy, aniv),
          equipos: 0, muestras: [],
        });
      }
      const g = grupos.get(clave);
      g.equipos += 1;
      if (g.muestras.length < 3) g.muestras.push(e.codigo || e.nombre);
    }

    const todos = [...grupos.values()];
    const enVentana = todos
      .filter((g) => g.dias <= DIAS_AVISO && g.dias >= -DIAS_VENCIDO)
      .sort((a, b) => a.dias - b.dias);

    return {
      enVentana,
      totalEntregas: todos.length,
      sinFecha: equipos.filter((e) => !e.instalado_at).length,
      masViejos: todos.filter((g) => g.dias < -DIAS_VENCIDO).length,
    };
  }, [equipos]);

  // Fuente buena del aviso: los proyectos con su fecha de entrega real. Manda
  // sobre el respaldo de instalado_at porque la entrega es la fecha que firma
  // el cliente, no la que un técnico anotó al montar cada equipo.
  const avisoProyectos = useMemo(() => {
    const hoy = hoy0();
    const filas = [];
    let conFecha = 0, sinFecha = 0, fuera = 0;
    for (const p of proy.items) {
      const aniv = masUnAnio(p.entregado_at);
      if (!aniv) { sinFecha += 1; continue; }
      conFecha += 1;
      const dias = diasEntre(hoy, aniv);
      if (dias > DIAS_AVISO || dias < -DIAS_VENCIDO) { fuera += 1; continue; }
      filas.push({ ...p, aniv, dias });
    }
    filas.sort((a, b) => a.dias - b.dias);
    return { filas, conFecha, sinFecha, fuera };
  }, [proy.items]);

  const usaProyectos = proy.disponible && !proy.loading;

  // --- KPIs de la agenda -----------------------------------------------------
  const kpis = useMemo(() => {
    const hoy = hoy0();
    let vencidos = 0, proximos = 0, sinFecha = 0, realizados = 0;
    for (const m of agenda) {
      if (m.realizado_at) { realizados += 1; continue; }
      const p = aFecha(m.programado_para);
      if (!p) { sinFecha += 1; continue; }
      const d = diasEntre(hoy, p);
      if (d < 0) vencidos += 1;
      else if (d <= 30) proximos += 1;
    }
    return { total: agenda.length, vencidos, proximos, sinFecha, realizados };
  }, [agenda]);

  const hoy = hoy0();
  const filasAviso = usaProyectos ? avisoProyectos.filas : aniversarios.enVentana;
  const ultPag = Math.max(1, Math.ceil(agenda.length / porPag));
  const visibles = agenda.slice((pag - 1) * porPag, pag * porPag);

  return (
    <>
      {dialogEl}
      <section className="panel span-12 inx">
        <Cabecera
          titulo="Mantenimientos"
          bajada="Preventivos y correctivos, con el aviso de los proyectos por cumplir su año."
        >
          {tab === 'agenda' && (
            <>
              <Button size="sm" variant="primary" onClick={abrirProgramar}>＋ Programar visita</Button>
              <Button size="sm" onClick={cargar} disabled={loading}>{loading ? '…' : 'Actualizar'}</Button>
            </>
          )}
        </Cabecera>

        {/* Proyectos vive aquí como pestaña y además tiene pantalla propia: es
            el MISMO panel sobre el MISMO hook, no una copia. Está pegado a la
            agenda porque la fecha de entrega de un proyecto es justo lo que
            llena la banda de aviso que se ve arriba. */}
        <div className="cash-tabs" style={{ marginBottom: 12 }}>
          {[['agenda', 'Agenda de visitas'], ['proyectos', 'Proyectos entregados']].map(([k, label]) => (
            <button key={k} type="button" className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{label}</button>
          ))}
        </div>

        {tab === 'proyectos' ? (
          <PanelProyectos aviso={aviso} dialog={dialog} sedes={sedes} proy={proy} />
        ) : (
          <>
            {error && <div style={{ marginBottom: 12 }}><CajaError mensaje={error} onReintentar={cargar} /></div>}

            {/* ── Aviso de los 11 meses: UNA franja; el detalle solo si se pide.
                La banda gigante de antes empujaba la agenda bajo el pliegue. ── */}
            {proy.loading || (!usaProyectos && loading) ? null : filasAviso.length === 0 ? (
              <p className="muted" style={{ fontSize: 12, margin: '0 0 10px', display: 'flex', gap: 7, alignItems: 'center' }}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={MARCA_VERDE} strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
                Ningún proyecto cumple su año de servicio en los próximos {DIAS_AVISO} días.
              </p>
            ) : (
              <div style={{ border: '1px solid rgba(194,120,10,.4)', background: 'rgba(224,161,9,.06)', borderRadius: 10, marginBottom: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', flexWrap: 'wrap' }}>
                  <strong style={{ fontSize: 12.5, color: '#c2780a' }}>
                    {intFmt(filasAviso.length)} {filasAviso.length === 1 ? 'proyecto cumple' : 'proyectos cumplen'} su año de servicio pronto
                  </strong>
                  <span className="muted" style={{ fontSize: 11.5 }}>El aviso salta {DIAS_AVISO} días antes del aniversario de la entrega.</span>
                  <span style={{ flex: 1 }} />
                  <Button size="sm" onClick={() => setVerAvisos((v) => !v)}>{verAvisos ? 'Ocultar' : 'Ver'}</Button>
                </div>
                {verAvisos && (
                  <div style={{ padding: '0 12px 12px' }}>
                    {usaProyectos ? (
                      <TablaScroll>
                        <table className="std-table" style={{ minWidth: 820 }}>
                          <thead>
                            <tr>
                              <th>Aviso</th>
                              <th>Proyecto</th>
                              <th>Cliente</th>
                              <th>Sede</th>
                              <th>Entregado</th>
                              <th>Cumple el año</th>
                              <th style={{ textAlign: 'right' }}>Faltan</th>
                              <th style={{ width: 110 }}></th>
                            </tr>
                          </thead>
                          <tbody>
                            {avisoProyectos.filas.map((p) => {
                              const vencido = p.dias < 0;
                              return (
                                <tr key={p.id}>
                                  <td>
                                    {p.aviso_11m_at
                                      ? <Chip color={MARCA_VERDE} fuerte>Aviso enviado</Chip>
                                      : vencido
                                        ? <Chip color="#dc2626" fuerte>Aviso vencido</Chip>
                                        : <Chip color="#e0a109" fuerte>Toca avisar</Chip>}
                                  </td>
                                  <td>
                                    <strong>{p.nombre}</strong>
                                    {p.codigo && <div className="muted" style={{ fontSize: 11.5 }}>{p.codigo}</div>}
                                  </td>
                                  <td>{p.cliente || <span className="muted">—</span>}</td>
                                  <td>{p.sede || <span className="muted">—</span>}</td>
                                  <td style={num}>{fecha(p.entregado_at)}</td>
                                  <td style={num}>{fecha(p.aniv)}</td>
                                  <td style={{ ...num, textAlign: 'right', fontWeight: 700, color: vencido ? '#dc2626' : '#b45309' }}>
                                    {vencido ? `hace ${Math.abs(p.dias)} d` : `${p.dias} d`}
                                  </td>
                                  <td>
                                    <Button size="sm" onClick={() => setTab('proyectos')}>Ver proyecto</Button>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </TablaScroll>
                    ) : (
                      <TablaScroll>
                        <table className="std-table" style={{ minWidth: 760 }}>
                          <thead>
                            <tr>
                              <th>Aviso</th>
                              <th>Entregado</th>
                              <th>Cumple el año</th>
                              <th style={{ textAlign: 'right' }}>Faltan</th>
                              <th>Sede</th>
                              <th>Sistema</th>
                              <th style={{ textAlign: 'right' }}>Equipos</th>
                              <th style={{ width: 110 }}></th>
                            </tr>
                          </thead>
                          <tbody>
                            {aniversarios.enVentana.map((g) => {
                              const vencido = g.dias < 0;
                              return (
                                <tr key={g.clave}>
                                  <td>
                                    {vencido
                                      ? <Chip color="#dc2626" fuerte>Aviso vencido</Chip>
                                      : <Chip color="#e0a109" fuerte>Toca avisar</Chip>}
                                  </td>
                                  <td style={num}>{fecha(g.instalado)}</td>
                                  <td style={num}>{fecha(g.aniversario)}</td>
                                  <td style={{ ...num, textAlign: 'right', fontWeight: 700, color: vencido ? '#dc2626' : '#b45309' }}>
                                    {vencido ? `hace ${Math.abs(g.dias)} d` : `${g.dias} d`}
                                  </td>
                                  <td>{g.sede || <span className="muted">Sin sede</span>}</td>
                                  <td>{g.sistema || <span className="muted">Sin sistema</span>}</td>
                                  <td style={{ ...num, textAlign: 'right' }} title={g.muestras.join(', ')}>{intFmt(g.equipos)}</td>
                                  <td>
                                    {g.sedeId && (
                                      <Button size="sm" onClick={() => setSedeId(String(g.sedeId))}>Ver agenda</Button>
                                    )}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </TablaScroll>
                    )}
                    <p className="muted" style={{ fontSize: 11.5, margin: '8px 0 0' }}>
                      {usaProyectos
                        ? `Se cuenta desde la fecha de entrega de cada proyecto más 12 meses.${avisoProyectos.sinFecha ? ` ${intFmt(avisoProyectos.sinFecha)} proyectos no tienen fecha de entrega y no generan aviso; se registran en «Proyectos entregados».` : ''}`
                        : 'El listado de proyectos no respondió: el aviso se calcula con la fecha de instalación de los equipos, agrupados por entrega.'}
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* ── Barra única: filtros a la izquierda, resumen a la derecha ── */}
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
              {[[true, 'Pendientes'], [false, 'Todo el historial']].map(([v, label]) => (
                <button
                  key={String(v)} type="button"
                  className={`pos-sale-chip ${soloPendientes === v ? 'active' : ''}`}
                  onClick={() => setSoloPendientes(v)}
                >{label}</button>
              ))}
              <select value={sedeId} onChange={(e) => setSedeId(e.target.value)} style={{ minWidth: 150, maxWidth: 210 }} aria-label="Sede">
                <option value="">Todas las sedes</option>
                {sedes.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
              <select value={sistemaId} onChange={(e) => setSistemaId(e.target.value)} style={{ minWidth: 150, maxWidth: 210 }} aria-label="Sistema">
                <option value="">Todos los sistemas</option>
                {sistemas.map((s) => <option key={s.id} value={s.id}>{s.nombre}</option>)}
              </select>
              {(sedeId || sistemaId) && (
                <button type="button" onClick={() => { setSedeId(''); setSistemaId(''); }}
                  style={{ border: 0, background: 'none', padding: 0, fontSize: 12, fontWeight: 700, color: 'var(--primary,#067a6f)', cursor: 'pointer' }}>
                  Limpiar
                </button>
              )}
              <span style={{ flex: 1 }} />
              {kpis.vencidos > 0 && (
                <span style={{ ...num, fontSize: 11.5, fontWeight: 800, color: '#dc2626', background: 'rgba(220,38,38,.08)', borderRadius: 999, padding: '3px 10px' }}>{intFmt(kpis.vencidos)} vencidas</span>
              )}
              {kpis.proximos > 0 && (
                <span style={{ ...num, fontSize: 11.5, fontWeight: 800, color: '#c2780a', background: 'rgba(224,161,9,.1)', borderRadius: 999, padding: '3px 10px' }}>{intFmt(kpis.proximos)} en 30 días</span>
              )}
              {kpis.sinFecha > 0 && (
                <span className="muted" style={{ ...num, fontSize: 11.5, fontWeight: 700 }}>{intFmt(kpis.sinFecha)} sin fecha</span>
              )}
            </div>

            {/* ---------------- Agenda ---------------- */}
            {loading ? (
              <Cargando texto="Cargando la agenda…" />
            ) : agenda.length === 0 && !error ? (
              <Vacio
                icono=""
                titulo={soloPendientes ? 'No hay mantenimientos pendientes' : 'La agenda está vacía'}
                texto={sedeId || sistemaId
                  ? 'Ningún mantenimiento coincide con los filtros elegidos. Prueba a limpiarlos.'
                  : 'Cuando se programe un preventivo o se abra un correctivo, aparecerá aquí ordenado por fecha, con los vencidos primero.'}
              >
                <div style={{ marginTop: 10 }}>
                  <Button size="sm" variant="primary" onClick={abrirProgramar}>＋ Programar visita</Button>
                </div>
              </Vacio>
            ) : (
              <>
              <TablaScroll>
                <table className="std-table" style={{ minWidth: 900 }}>
                  <thead>
                    <tr>
                      <th>Programado</th>
                      <th>Tipo</th>
                      <th>Descripción</th>
                      <th>Sede</th>
                      <th>Sistema</th>
                      <th>Técnico</th>
                      <th>Estado</th>
                      <th style={{ width: 160 }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibles.map((m) => {
                      const p = aFecha(m.programado_para);
                      const d = p ? diasEntre(hoy, p) : null;
                      const vencido = !m.realizado_at && d != null && d < 0;
                      return (
                        <tr key={m.id}>
                          <td style={{ ...num, whiteSpace: 'nowrap' }}>
                            {fecha(m.programado_para)}
                            <div style={{ fontSize: 11, fontWeight: 700, color: vencido ? '#dc2626' : 'var(--muted, #7d6469)' }}>
                              {m.realizado_at
                                ? `Realizado ${fecha(m.realizado_at)}`
                                : d == null ? 'Sin fecha'
                                  : vencido ? `Vencido hace ${Math.abs(d)} d`
                                    : d === 0 ? 'Es hoy' : `En ${d} d`}
                            </div>
                          </td>
                          <td>
                            <Chip color={m.tipo === 'correctivo' ? '#6d34b8' : MARCA_AZUL}>
                              {m.tipo || 'sin tipo'}
                            </Chip>
                          </td>
                          <td style={{ maxWidth: 280 }}>{m.descripcion || <span className="muted">Sin descripción</span>}</td>
                          <td>
                            {m.sede || <span className="muted">—</span>}
                            {m.cliente && <div className="muted" style={{ fontSize: 11 }}>{m.cliente}</div>}
                          </td>
                          <td>{m.sistema || <span className="muted">—</span>}</td>
                          <td>{m.tecnico || <span className="muted">Sin asignar</span>}</td>
                          <td>
                            {m.realizado_at
                              ? <Chip color={MARCA_VERDE}>Realizado</Chip>
                              : <Chip color={vencido ? '#dc2626' : '#e0a109'}>{m.estado || 'programado'}</Chip>}
                            {m.informe_ruta && <div style={{ fontSize: 10.5, fontWeight: 700, color: MARCA_VERDE, marginTop: 2 }}>Informe adjunto</div>}
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                              {!m.realizado_at && (
                                <Button size="sm" variant="primary" onClick={() => abrirRealizar(m)}>Realizada</Button>
                              )}
                              {m.informe_ruta ? (
                                <>
                                  <Button size="sm" onClick={() => verInforme(m)} disabled={bajando === m.id}>
                                    {bajando === m.id ? 'Bajando…' : 'Ver informe'}
                                  </Button>
                                  <button type="button" onClick={() => abrirInforme(m)}
                                    style={{ border: 0, background: 'none', padding: 0, fontSize: 11.5, fontWeight: 700, color: 'var(--primary,#067a6f)', cursor: 'pointer' }}>
                                    Reemplazar
                                  </button>
                                </>
                              ) : (
                                <Button size="sm" onClick={() => abrirInforme(m)}>Adjuntar informe</Button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </TablaScroll>

              {/* ── Paginación ── */}
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 10, flexWrap: 'wrap' }}>
                <span className="muted" style={{ ...num, fontSize: 12 }}>
                  {intFmt((pag - 1) * porPag + 1)}–{intFmt(Math.min(pag * porPag, agenda.length))} de {intFmt(agenda.length)}
                </span>
                <select value={porPag} onChange={(e) => { setPorPag(Number(e.target.value)); setPag(1); }} style={{ minHeight: 28, padding: '2px 8px', fontSize: 12 }} aria-label="Por página">
                  {[25, 50, 100].map((n) => <option key={n} value={n}>{n} por página</option>)}
                </select>
                <span style={{ flex: 1 }} />
                <Button size="sm" onClick={() => setPag((x) => Math.max(1, x - 1))} disabled={pag <= 1}>‹ Anterior</Button>
                <span style={{ ...num, fontSize: 12, fontWeight: 700 }}>{pag} / {ultPag}</span>
                <Button size="sm" onClick={() => setPag((x) => Math.min(ultPag, x + 1))} disabled={pag >= ultPag}>Siguiente ›</Button>
              </div>

              <NotaFuente>
                Los vencidos van primero. «Ver informe» descarga el parte tal como se entregó, con la
                dirección de la sede. Se listan hasta 300 visitas por consulta.
              </NotaFuente>
              </>
            )}
          </>
        )}

        {/* ---------------- Modal: programar visita ---------------- */}
        <Modal
          open={modal?.modo === 'programar'}
          width="lg"
          title="Programar visita"
          onClose={guardando ? undefined : () => setModal(null)}
          footer={<>
            <Button onClick={() => setModal(null)} disabled={guardando}>Cancelar</Button>
            <Button variant="primary" onClick={programar} disabled={guardando}>
              {guardando ? 'Guardando…' : 'Programar visita'}
            </Button>
          </>}
        >
          <ErrorModal mensaje={errorForm} />
          <div className="grid-12" style={{ gap: 12 }}>
            <div className="span-6">
              <Field label="Tipo de visita" hint="Preventivo = mantenimiento de rutina. Correctivo = se va a arreglar una falla.">
                <select value={form.tipo} onChange={cambiar('tipo')}>
                  <option value="preventivo">Preventivo</option>
                  <option value="correctivo">Correctivo</option>
                </select>
              </Field>
            </div>
            <div className="span-6">
              <Field label="Fecha programada *" error={errores.programado_para}>
                <input type="date" value={form.programado_para} onChange={cambiar('programado_para')} />
              </Field>
            </div>
          </div>
          <div className="grid-12" style={{ gap: 12 }}>
            <div className="span-6">
              <Field label="Sede" hint="El cliente se toma de la sede elegida.">
                <select value={form.sede_id} onChange={cambiar('sede_id')}>
                  <option value="">Sin sede</option>
                  {sedes.map((s) => (
                    <option key={s.id} value={s.id}>{s.nombre}{s.cliente ? ` — ${s.cliente}` : ''}</option>
                  ))}
                </select>
              </Field>
            </div>
            <div className="span-6">
              <Field label="Sistema">
                <select value={form.sistema_id} onChange={cambiar('sistema_id')}>
                  <option value="">Sin sistema</option>
                  {sistemas.map((s) => (
                    <option key={s.id} value={s.id}>{s.icono ? `${s.icono} ` : ''}{s.nombre}</option>
                  ))}
                </select>
              </Field>
            </div>
          </div>
          <Field
            label="Equipo"
            hint={form.sede_id || form.sistema_id
              ? `Solo se listan los equipos que encajan con la sede y el sistema elegidos (${intFmt(equiposDelForm.length)}).`
              : 'Elige sede o sistema para acotar la lista.'}
          >
            <select value={form.equipo_id} onChange={cambiar('equipo_id')}>
              <option value="">Sin equipo concreto</option>
              {equiposDelForm.map((e) => (
                <option key={e.id} value={e.id}>{e.codigo ? `${e.codigo} — ` : ''}{e.nombre}</option>
              ))}
            </select>
          </Field>
          <div className="grid-12" style={{ gap: 12 }}>
            <div className="span-6">
              <Field label="Técnico asignado" hint="Texto libre: es el nombre que aparecerá en la agenda y en la carga por técnico.">
                <input value={form.tecnico} onChange={cambiar('tecnico')} maxLength={120} placeholder="Nombre y apellido" />
              </Field>
            </div>
            <div className="span-6">
              <Field label="Descripción">
                <input value={form.descripcion} onChange={cambiar('descripcion')} maxLength={255} placeholder="Qué hay que hacer en la visita." />
              </Field>
            </div>
          </div>
        </Modal>

        {/* ---------------- Modal: marcar realizada ---------------- */}
        <Modal
          open={modal?.modo === 'realizar'}
          width="md"
          title={modal?.modo === 'realizar' ? `✅ Visita realizada — ${modal.m.descripcion || modal.m.tipo || 'mantenimiento'}` : ''}
          onClose={guardando ? undefined : () => setModal(null)}
          footer={<>
            <Button onClick={() => setModal(null)} disabled={guardando}>Cancelar</Button>
            <Button variant="primary" onClick={realizar} disabled={guardando}>
              {guardando ? 'Guardando…' : 'Marcar realizada'}
            </Button>
          </>}
        >
          <ErrorModal mensaje={errorForm} />
          {modal?.modo === 'realizar' && (
            <p className="muted" style={{ fontSize: 12.3, marginBottom: 10 }}>
              Programada para el <strong>{fecha(modal.m.programado_para)}</strong>
              {modal.m.sede ? ` · ${modal.m.sede}` : ''}{modal.m.sistema ? ` · ${modal.m.sistema}` : ''}.
            </p>
          )}
          <div className="grid-12" style={{ gap: 12 }}>
            <div className="span-6">
              <Field label="Fecha de realización *" error={errores.programado_para} hint="Puede no ser la fecha programada: se guarda cuándo se hizo de verdad.">
                <input type="date" value={form.programado_para} onChange={cambiar('programado_para')} max={hoyISO()} />
              </Field>
            </div>
            <div className="span-6">
              <Field label="Técnico que la hizo">
                <input value={form.tecnico} onChange={cambiar('tecnico')} maxLength={120} placeholder="Nombre y apellido" />
              </Field>
            </div>
          </div>
          <Field label="Nota de cierre">
            <textarea rows={2} value={form.descripcion} onChange={cambiar('descripcion')} placeholder="Qué se encontró y qué se dejó operativo." />
          </Field>
          <Field
            label="Informe técnico (opcional)"
            error={errores.archivo}
            hint={`PDF o imagen, hasta ${MAX_INFORME_MB} MB. Si falla la subida, la visita queda igualmente registrada como realizada y se puede reintentar con «Adjuntar informe».`}
          >
            <input
              type="file"
              accept=".pdf,.doc,.docx,.jpg,.jpeg,.png"
              onChange={(e) => { setArchivo(e.target.files?.[0] || null); setErrores((x) => ({ ...x, archivo: '' })); }}
            />
          </Field>
        </Modal>

        {/* ---------------- Modal: adjuntar informe ---------------- */}
        <Modal
          open={modal?.modo === 'informe'}
          width="md"
          title="Informe técnico"
          onClose={guardando ? undefined : () => setModal(null)}
          footer={<>
            <Button onClick={() => setModal(null)} disabled={guardando}>Cancelar</Button>
            <Button variant="primary" onClick={guardarInforme} disabled={guardando}>
              {guardando ? 'Subiendo…' : 'Adjuntar informe'}
            </Button>
          </>}
        >
          <ErrorModal mensaje={errorForm} />
          {modal?.modo === 'informe' && modal.m.informe_ruta && (
            <Explicacion titulo="Esta visita ya tiene informe">
              Ruta guardada: <code>{modal.m.informe_ruta}</code>. El archivo que subas pasa a ser el
              vigente. No hay descarga desde esta pantalla: la API todavía no publica un endpoint
              que sirva el archivo.
            </Explicacion>
          )}
          <Field label="Archivo *" error={errores.archivo} hint={`PDF, Word o imagen, hasta ${MAX_INFORME_MB} MB.`}>
            <input
              type="file"
              accept=".pdf,.doc,.docx,.jpg,.jpeg,.png"
              onChange={(e) => { setArchivo(e.target.files?.[0] || null); setErrores({}); }}
            />
          </Field>
          {archivo && (
            <p className="muted" style={{ fontSize: 12.3 }}>
              {archivo.name} · {(archivo.size / 1048576).toFixed(2)} MB
            </p>
          )}
        </Modal>
      </section>
    </>
  );
}

// ===========================================================================
// 2) USUARIOS — accesos al sistema y carga real de los técnicos
// ===========================================================================

// Respaldo del catálogo de roles (el de RolePermissionController). Solo se usa
// si /innomax/usuarios no devuelve `roles`: manda el backend, que es quien
// valida el `in:` del alta, porque un rol inventado aquí se rechaza con un 422
// que el usuario no sabría interpretar.
const ROLES_FALLBACK = ['admin', 'vendedor', 'compras', 'visualizador', 'farmaceutico'];

// Se traduce solo lo que existe; una clave desconocida se muestra tal cual en
// vez de inventarle un nombre bonito que no coincida con lo que valida el
// backend.
const ETIQUETA_ROL = {
  admin: 'Administrador',
  vendedor: 'Vendedor',
  compras: 'Compras',
  visualizador: 'Solo lectura',
  farmaceutico: 'Farmacéutico',
};
const etiquetaRol = (r) => ETIQUETA_ROL[r] || r || '—';

const FORM_USUARIO = {
  name: '', email: '', role: '', password: '', dni: '', phone: '', is_active: true,
};

export function InnomaxUsuariosView({ toast: toastProp }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});
  const { dialog, dialogEl } = useDialog();

  const [usuarios, setUsuarios] = useState([]);
  const [roles, setRoles] = useState([]);
  const [errorUsuarios, setErrorUsuarios] = useState('');
  const [loading, setLoading] = useState(true);

  const [modal, setModal] = useState(null); // {modo:'nuevo'} | {modo:'editar', u}
  const [form, setForm] = useState(FORM_USUARIO);
  const [errores, setErrores] = useState({});
  const [errorForm, setErrorForm] = useState('');
  const [guardando, setGuardando] = useState(false);

  const cargar = useCallback(async () => {
    setLoading(true); setErrorUsuarios('');
    const [u] = await Promise.allSettled([apiFetch('/innomax/usuarios')]);

    if (u.status === 'fulfilled') {
      setUsuarios(asArray(u.value?.items));
      // El backend puede mandar los roles como strings o como {value,label}.
      setRoles(asArray(u.value?.roles)
        .map((r) => (typeof r === 'string' ? r : (r?.value ?? r?.role ?? r?.id)))
        .filter(Boolean));
    } else {
      setUsuarios([]); setRoles([]);
      setErrorUsuarios(u.reason?.message || 'La API de usuarios no respondió.');
    }

    setLoading(false);
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  const rolesDisponibles = roles.length ? roles : ROLES_FALLBACK;
  const rolPorDefecto = rolesDisponibles.includes('vendedor') ? 'vendedor' : rolesDisponibles[0];

  // --- Alta y edición --------------------------------------------------------

  const cambiar = (campo) => (ev) => {
    const t = ev?.target;
    const v = t?.type === 'checkbox' ? t.checked : (t?.value ?? '');
    setForm((f) => ({ ...f, [campo]: v }));
    setErrores((e) => (e[campo] ? { ...e, [campo]: '' } : e));
  };

  const abrirNuevo = () => {
    setForm({ ...FORM_USUARIO, role: rolPorDefecto });
    setErrores({}); setErrorForm('');
    setModal({ modo: 'nuevo' });
  };

  const abrirEditar = (u) => {
    // `password` arranca SIEMPRE vacío: no se precarga ni se muestra la actual
    // porque el sistema solo guarda su hash, y un campo relleno haría creer que
    // ahí está la contraseña vigente.
    setForm({
      name: u.name || '',
      email: u.email || '',
      role: u.role || rolPorDefecto,
      password: '',
      dni: u.dni || '',
      phone: u.phone || '',
      is_active: u.is_active !== false,
    });
    setErrores({}); setErrorForm('');
    setModal({ modo: 'editar', u });
  };

  async function guardarUsuario() {
    const nuevo = modal?.modo === 'nuevo';
    const errs = {};
    if (!form.name.trim()) errs.name = 'El nombre es obligatorio.';
    if (!form.email.trim()) errs.email = 'El correo es obligatorio: es con lo que se inicia sesión.';
    else if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) errs.email = 'Ese correo no tiene forma de correo.';
    if (!form.role) errs.role = 'Elige un rol.';
    if (nuevo && form.password.length < 6) errs.password = 'Mínimo 6 caracteres.';
    if (!nuevo && form.password && form.password.length < 6) errs.password = 'Mínimo 6 caracteres, o déjalo vacío para no cambiarla.';
    setErrores(errs);
    if (Object.keys(errs).length) return;

    // Desactivar es lo único de esta pantalla que le quita el acceso a alguien
    // de un día para otro: se pregunta antes, y solo cuando de verdad cambia.
    if (!nuevo && modal.u.is_active !== false && !form.is_active) {
      const ok = await dialog.confirm({
        title: `¿Desactivar a ${form.name.trim()}?`,
        text: 'No podrá iniciar sesión hasta que se le vuelva a activar. Su historial de visitas y tickets se mantiene.',
        danger: true,
      });
      if (!ok) return;
    }

    const cuerpo = {
      name: form.name.trim(),
      email: form.email.trim(),
      role: form.role,
      dni: oNulo(form.dni),
      phone: oNulo(form.phone),
      is_active: !!form.is_active,
    };
    // La contraseña solo viaja si se escribió: mandarla vacía en una edición
    // dejaría al usuario sin poder entrar.
    if (form.password) cuerpo.password = form.password;

    setGuardando(true); setErrorForm('');
    try {
      if (nuevo) {
        await apiFetch('/innomax/usuarios', { method: 'POST', body: JSON.stringify(cuerpo) });
      } else {
        await apiFetch(`/innomax/usuarios/${modal.u.id}`, { method: 'PUT', body: JSON.stringify(cuerpo) });
      }
      setModal(null);
      aviso(nuevo
        ? `Usuario ${cuerpo.name} creado con rol ${etiquetaRol(cuerpo.role)}.`
        : `Cambios guardados en ${cuerpo.name}.`, 'success');
      await cargar();
    } catch (e) {
      setErrorForm(e?.message || 'No se pudo guardar el usuario.');
    } finally {
      setGuardando(false);
    }
  }



  const activos = usuarios.filter((u) => u.is_active !== false).length;
  const admins = usuarios.filter((u) => u.role === 'admin').length;

  return (
    <>
      {dialogEl}
      <section className="panel span-12 inx">
        <Cabecera
          titulo="Usuarios y accesos"
          bajada="Quién entra al sistema y con qué rol. La programación del equipo de campo vive en Técnicos."
        >
          <Button size="sm" variant="primary" onClick={abrirNuevo}>＋ Nuevo usuario</Button>
          <Button size="sm" onClick={cargar} disabled={loading}>{loading ? '…' : 'Actualizar'}</Button>
        </Cabecera>

        {/* ---------------- Padrón de usuarios ---------------- */}
        {errorUsuarios ? (
          <CajaError mensaje={errorUsuarios} onReintentar={cargar} />
        ) : loading ? (
          <Cargando texto="Cargando usuarios…" />
        ) : usuarios.length === 0 ? (
          <Vacio
            icono="🔑"
            titulo="No hay usuarios registrados"
            texto="Crea el primero para que tu equipo pueda entrar al sistema, cada uno con su rol."
          >
            <div style={{ marginTop: 10 }}>
              <Button size="sm" variant="primary" onClick={abrirNuevo}>＋ Nuevo usuario</Button>
            </div>
          </Vacio>
        ) : (
          <>
            <section className="kpi-grid">
              <Kpi title="Usuarios" value={intFmt(usuarios.length)} detail="Con acceso al sistema" />
              <Kpi title="Activos" value={intFmt(activos)} detail="Pueden iniciar sesión" tone="success" />
              <Kpi
                title="Desactivados"
                value={intFmt(usuarios.length - activos)}
                detail="Sin acceso, historial intacto"
                tone={usuarios.length - activos ? 'warning' : 'neutral'}
              />
              <Kpi title="Administradores" value={intFmt(admins)} detail="Rol admin (acceso total)" />
            </section>

            <div style={{ marginTop: 12 }}>
              <TablaScroll>
                <table className="std-table" style={{ minWidth: 880 }}>
                  <thead>
                    <tr>
                      <th>Usuario</th>
                      <th>Rol</th>
                      <th>Estado</th>
                      <th>DNI</th>
                      <th>Teléfono</th>
                      <th>Alta</th>
                      <th style={{ width: 100 }}></th>
                    </tr>
                  </thead>
                  <tbody>
                    {usuarios.map((u) => (
                      <tr key={u.id}>
                        <td>
                          <strong>{u.name}</strong>
                          <div className="muted" style={{ fontSize: 11.5 }}>{u.email}</div>
                        </td>
                        <td><Chip color={u.role === 'admin' ? MARCA_AZUL : '#2b7fd4'}>{etiquetaRol(u.role)}</Chip></td>
                        <td>
                          {u.is_active !== false
                            ? <Chip color={MARCA_VERDE}>Activo</Chip>
                            : <Chip color="#dc2626">Desactivado</Chip>}
                        </td>
                        <td style={num}>{u.dni || <span className="muted">—</span>}</td>
                        <td style={num}>{u.phone || <span className="muted">—</span>}</td>
                        <td style={num}>{u.created_at ? fecha(u.created_at) : <span className="muted">—</span>}</td>
                        <td><Button size="sm" onClick={() => abrirEditar(u)}>Editar</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TablaScroll>
            </div>

            <NotaFuente>
              <strong>La contraseña nunca se muestra ni se puede recuperar</strong>: si alguien
              la olvidó, asígnale una nueva desde «Editar». El rol define a qué pantallas
              entra cada persona.
            </NotaFuente>
          </>
        )}

        {/* ---------------- Modal: alta y edición ---------------- */}
        <Modal
          open={!!modal}
          width="lg"
          title={modal?.modo === 'editar' ? `🔑 Editar — ${modal.u.name}` : '🔑 Nuevo usuario'}
          onClose={guardando ? undefined : () => setModal(null)}
          footer={<>
            <Button onClick={() => setModal(null)} disabled={guardando}>Cancelar</Button>
            <Button variant="primary" onClick={guardarUsuario} disabled={guardando}>
              {guardando ? 'Guardando…' : (modal?.modo === 'editar' ? 'Guardar cambios' : 'Crear usuario')}
            </Button>
          </>}
        >
          <ErrorModal mensaje={errorForm} />
          <div className="grid-12" style={{ gap: 12 }}>
            <div className="span-6">
              <Field label="Nombre y apellido *" error={errores.name}>
                <input value={form.name} onChange={cambiar('name')} maxLength={120} placeholder="Ej. Rosa Quispe" />
              </Field>
            </div>
            <div className="span-6">
              <Field label="Correo *" error={errores.email} hint="Es el usuario con el que inicia sesión.">
                <input type="email" value={form.email} onChange={cambiar('email')} maxLength={160} placeholder="persona@innomax.pe" autoComplete="off" />
              </Field>
            </div>
          </div>

          <div className="grid-12" style={{ gap: 12 }}>
            <div className="span-6">
              <Field label="Rol *" error={errores.role} hint="Define a qué pantallas llega. «Administrador» ve y edita todo.">
                <select value={form.role} onChange={cambiar('role')}>
                  {rolesDisponibles.map((r) => <option key={r} value={r}>{etiquetaRol(r)}</option>)}
                </select>
              </Field>
            </div>
            <div className="span-6">
              <Field
                label={modal?.modo === 'editar' ? 'Nueva contraseña' : 'Contraseña *'}
                error={errores.password}
                hint={modal?.modo === 'editar'
                  ? 'Déjala vacía para conservar la actual. Si la olvidó, escribe aquí la nueva.'
                  : 'Mínimo 6 caracteres. No se vuelve a mostrar después de guardar: si se olvida, se fija una nueva.'}
              >
                <input
                  type="password" value={form.password} onChange={cambiar('password')}
                  autoComplete="new-password"
                  placeholder={modal?.modo === 'editar' ? 'Sin cambios' : ''}
                />
              </Field>
            </div>
          </div>

          <div className="grid-12" style={{ gap: 12 }}>
            <div className="span-6">
              <Field label="DNI">
                <input value={form.dni} onChange={cambiar('dni')} maxLength={20} inputMode="numeric" />
              </Field>
            </div>
            <div className="span-6">
              <Field label="Teléfono">
                <input value={form.phone} onChange={cambiar('phone')} maxLength={20} inputMode="tel" />
              </Field>
            </div>
          </div>

          {modal?.modo === 'editar' && (
            <Field label="Acceso" hint="Desactivar no borra nada: solo impide iniciar sesión. Su historial de visitas y tickets se conserva.">
              <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                <input type="checkbox" checked={!!form.is_active} onChange={cambiar('is_active')} />
                Puede iniciar sesión
              </label>
            </Field>
          )}
        </Modal>
      </section>
    </>
  );
}

/**
 * Programación de técnicos — interfaz propia (separada de Usuarios el 31/08 a
 * pedido del dueño): la carga del equipo de campo es operación, no accesos.
 * Se monta como pestaña de la página Técnicos (innomaxPase), pero es autónoma.
 */
export function InnomaxProgramacionTecnicos() {
  const [mantenimientos, setMantenimientos] = useState([]);
  const [errorAgenda, setErrorAgenda] = useState('');
  const [loading, setLoading] = useState(true);

  const cargar = useCallback(async () => {
    setLoading(true); setErrorAgenda('');
    try {
      // pendientes=0 trae también los realizados: sin ellos un técnico que ya
      // cerró todas sus visitas desaparecería de la lista.
      const m = await apiFetch('/innomax/mantenimientos?pendientes=0&limit=300');
      setMantenimientos(asArray(m?.items));
    } catch (e) {
      setMantenimientos([]);
      setErrorAgenda(e?.message || 'La agenda no respondió.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  // --- Carga de los técnicos de la agenda ------------------------------------
  // El campo `tecnico` del mantenimiento es texto libre y NO es el usuario del
  // sistema: un técnico puede aparecer en la agenda sin tener acceso, y un
  // usuario puede no pisar nunca una visita. Se muestran los dos y se dice que
  // son cosas distintas, en vez de cruzarlos por nombre y encadenar errores.
  const tecnicos = useMemo(() => {
    const hoy = hoy0();
    const mapa = new Map();
    for (const m of mantenimientos) {
      const nombre = (m.tecnico || '').trim();
      if (!nombre) continue;
      if (!mapa.has(nombre)) {
        mapa.set(nombre, {
          nombre, total: 0, pendientes: 0, realizados: 0, vencidos: 0,
          sedes: new Set(), sistemas: new Set(), ultima: null, proxima: null,
        });
      }
      const t = mapa.get(nombre);
      t.total += 1;
      if (m.sede) t.sedes.add(m.sede);
      if (m.sistema) t.sistemas.add(m.sistema);
      if (m.realizado_at) {
        t.realizados += 1;
        const r = aFecha(m.realizado_at);
        if (r && (!t.ultima || r > t.ultima)) t.ultima = r;
      } else {
        t.pendientes += 1;
        const p = aFecha(m.programado_para);
        if (p) {
          if (diasEntre(hoy, p) < 0) t.vencidos += 1;
          if (!t.proxima || p < t.proxima) t.proxima = p;
        }
      }
    }
    return [...mapa.values()].sort((a, b) => b.pendientes - a.pendientes || b.total - a.total);
  }, [mantenimientos]);

  const sinAsignar = useMemo(
    () => mantenimientos.filter((m) => !m.realizado_at && !(m.tecnico || '').trim()).length,
    [mantenimientos],
  );

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
        <Button size="sm" onClick={cargar} disabled={loading}>{loading ? '…' : 'Actualizar'}</Button>
      </div>
        {/* ---------------- Carga de trabajo por técnico ---------------- */}
        <div className="panel-head" style={{ marginTop: 22 }}>
          <div>
            <h3 style={{ borderLeft: `4px solid ${MARCA_VERDE}`, paddingLeft: 9 }}>Carga de trabajo por técnico</h3>
            <p className="muted" style={{ fontSize: 12.5 }}>
              Se arma con los responsables anotados en las visitas de la agenda — puede incluir
              personal de campo que no entra al sistema.
            </p>
          </div>
        </div>

        {errorAgenda ? (
          <CajaError mensaje={errorAgenda} onReintentar={cargar} />
        ) : loading ? (
          <Cargando texto="Cargando la agenda para identificar a los técnicos…" />
        ) : tecnicos.length === 0 ? (
          <Vacio
            icono="◌"
            titulo="Aún ninguna visita tiene responsable"
            texto="Asigna técnicos a las visitas en Mantenimientos y aquí verás la carga de trabajo de cada uno."
          />
        ) : (
          <>
            <section className="kpi-grid">
              <Kpi title="Técnicos en la agenda" value={intFmt(tecnicos.length)} detail="Nombres distintos" />
              <Kpi title="Visitas pendientes" value={intFmt(tecnicos.reduce((a, t) => a + t.pendientes, 0))} detail="Con técnico asignado" />
              <Kpi
                title="Sin asignar"
                value={intFmt(sinAsignar)}
                detail="Pendientes sin técnico"
                tone={sinAsignar ? 'warning' : 'neutral'}
              />
              <Kpi title="Visitas realizadas" value={intFmt(tecnicos.reduce((a, t) => a + t.realizados, 0))} detail="Historial cargado" tone="success" />
            </section>

            <div style={{ marginTop: 12 }}>
              <TablaScroll>
                <table className="std-table" style={{ minWidth: 880 }}>
                  <thead>
                    <tr>
                      <th>Técnico</th>
                      <th style={{ textAlign: 'right' }}>Pendientes</th>
                      <th style={{ textAlign: 'right' }}>Vencidas</th>
                      <th style={{ textAlign: 'right' }}>Realizadas</th>
                      <th>Sedes que atiende</th>
                      <th>Sistemas</th>
                      <th>Próxima visita</th>
                      <th>Última realizada</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tecnicos.map((t) => (
                      <tr key={t.nombre}>
                        <td><strong>{t.nombre}</strong></td>
                        <td style={{ ...num, textAlign: 'right', fontWeight: 700 }}>{intFmt(t.pendientes)}</td>
                        <td style={{ ...num, textAlign: 'right', color: t.vencidos ? '#dc2626' : 'inherit', fontWeight: t.vencidos ? 700 : 400 }}>
                          {intFmt(t.vencidos)}
                        </td>
                        <td style={{ ...num, textAlign: 'right' }}>{intFmt(t.realizados)}</td>
                        <td style={{ fontSize: 12.5 }}>
                          {t.sedes.size ? [...t.sedes].join(', ') : <span className="muted">—</span>}
                        </td>
                        <td style={{ fontSize: 12.5 }}>
                          {t.sistemas.size ? [...t.sistemas].join(', ') : <span className="muted">—</span>}
                        </td>
                        <td style={num}>{t.proxima ? fecha(t.proxima) : <span className="muted">—</span>}</td>
                        <td style={num}>{t.ultima ? fecha(t.ultima) : <span className="muted">—</span>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TablaScroll>
            </div>

            <NotaFuente>
              Se calcula con las visitas ya realizadas, usando el campo{' '}
              <code>tecnico</code>. Aquí no hay columna «Rol» porque el rol es del usuario del
              sistema, no del nombre escrito en una visita: mezclarlos daría por bueno un permiso
              que nadie configuró.
            </NotaFuente>
          </>
        )}
    </>
  );
}

// ===========================================================================
// 3) REPORTES — tiempos, incidencias por sede/sistema e informes
// ===========================================================================

// Rangos prearmados: el dueño pregunta «cómo vamos este mes», no quiere teclear
// dos fechas cada vez.
const RANGOS = [
  ['mes', 'Mes en curso'],
  ['mes_pasado', 'Mes pasado'],
  ['trimestre', 'Últimos 3 meses'],
  ['anio', 'Año en curso'],
  ['custom', 'Personalizado'],
];

function rangoFechas(clave, desdeManual, hastaManual) {
  const hoy = new Date();
  const y = hoy.getFullYear(), m = hoy.getMonth();
  if (clave === 'mes') return { desde: ymd(new Date(y, m, 1)), hasta: ymd(hoy) };
  if (clave === 'mes_pasado') return { desde: ymd(new Date(y, m - 1, 1)), hasta: ymd(new Date(y, m, 0)) };
  if (clave === 'trimestre') return { desde: ymd(new Date(y, m - 2, 1)), hasta: ymd(hoy) };
  if (clave === 'anio') return { desde: ymd(new Date(y, 0, 1)), hasta: ymd(hoy) };
  return { desde: desdeManual || '', hasta: hastaManual || '' };
}

// Franjas de resolución. Sirven para ver la cola larga: un promedio de 9 h
// puede esconder que una de cada cinco incidencias tardó más de tres días.
const FRANJAS = [
  { label: '≤ 4 horas', tope: 4, color: MARCA_VERDE },
  { label: '≤ 24 horas', tope: 24, color: '#2b7fd4' },
  { label: '1 a 3 días', tope: 72, color: '#e0a109' },
  { label: 'más de 3 días', tope: Infinity, color: '#dc2626' },
];

const TABS_REPORTE = [
  ['tiempos', 'Tiempos de respuesta'],
  ['sedes', 'Por sede'],
  ['sistemas', 'Por sistema'],
  ['tecnicos', 'Por técnico'],
];

// El respaldo local no sabe repartir por técnico (el listado de tickets no trae
// el técnico, solo el detalle de cada uno), así que esa pestaña se oculta
// cuando los números se calculan en el navegador en vez de esconder una tabla
// vacía sin explicación.
const TABS_REPORTE_LOCAL = TABS_REPORTE.filter(([k]) => k !== 'tecnicos');

// --- Lectura del reporte que manda el backend --------------------------------
//
// Un 0 y un null NO son lo mismo y esta pantalla no los mezcla: 0 es "no pasó
// nada en el periodo" y null es "no se puede saber" (métrica sin casos que
// medir, o que el backend todavía no calcula). Pintar el null como 0 haría
// leer "tardamos 0 horas" donde en realidad no cerró ni un ticket.
const hayDato = (v) => v !== null && v !== undefined && v !== '';

function leerRuta(obj, ruta) {
  let cur = obj;
  for (const parte of String(ruta).split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[parte];
  }
  return cur;
}

/** Primera clave presente de una lista de alias; null si ninguna trae valor. */
function primero(obj, rutas) {
  for (const r of rutas) {
    const v = leerRuta(obj, r);
    if (v !== undefined && v !== null) return v;
  }
  return null;
}

const aNumero = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/**
 * Aplana la respuesta de /innomax/reportes a la forma que pinta la pantalla.
 *
 * Se aceptan varios alias por métrica a propósito: el contrato del endpoint es
 * joven y un cambio de nombre en el backend no debe dejar la pantalla en
 * blanco. Lo que NO se hace es rellenar: si ninguna clave trae el dato, queda
 * en null y la pantalla escribe «Sin datos suficientes».
 */
function normalizarReporte(r) {
  const k = r?.kpis || r?.resumen || r || {};
  const lista = (v) => asArray(v?.items ?? v);
  const filas = (v) => lista(v).map((f, i) => ({
    clave: f.id ?? f.nombre ?? f.sede ?? f.sistema ?? f.tecnico ?? i,
    nombre: f.nombre ?? f.sede ?? f.sistema ?? f.tecnico ?? f.label ?? 'Sin asignar',
    total: aNumero(primero(f, ['total', 'tickets', 'incidencias', 'cantidad', 'n'])),
    resueltas: aNumero(primero(f, ['resueltas', 'cerradas', 'resueltos'])),
    abiertas: aNumero(primero(f, ['abiertas', 'pendientes', 'abiertos'])),
    horas: aNumero(primero(f, ['horas_mediana', 'mediana_horas', 'tiempo_mediano_horas', 'medio', 'horas'])),
  }));

  return {
    total: aNumero(primero(k, ['tickets', 'incidencias', 'total', 'tickets_total', 'totales.tickets'])),
    resueltas: aNumero(primero(k, ['resueltas', 'cerradas', 'tickets_resueltos', 'totales.resueltos'])),
    abiertas: aNumero(primero(k, ['abiertas', 'pendientes', 'tickets_abiertos', 'totales.abiertos'])),
    medianaHoras: aNumero(primero(k, ['horas_resolucion_mediana', 'mediana_horas', 'resolucion_mediana_horas', 'tiempo_mediano_horas', 'tiempos.resolucion.horas_mediana'])),
    promedioHoras: aNumero(primero(k, ['horas_resolucion_promedio', 'promedio_horas', 'resolucion_promedio_horas', 'tiempo_promedio_horas', 'tiempos.resolucion.horas_promedio'])),
    minHoras: aNumero(primero(k, ['horas_resolucion_min', 'minimo_horas', 'mejor_horas'])),
    maxHoras: aNumero(primero(k, ['horas_resolucion_max', 'maximo_horas', 'peor_horas'])),
    primeraRespuesta: aNumero(primero(k, ['horas_primera_respuesta', 'primera_respuesta_horas', 'tiempos.primera_respuesta.horas_promedio'])),
    primeraMuestra: aNumero(primero(k, ['tiempos.primera_respuesta.muestra'])),
    resolucionMuestra: aNumero(primero(k, ['tiempos.resolucion.muestra'])),
    granularidad: primero(r, ['serie_granularidad']) || 'mes',
    atencion: {
      abiertas: aNumero(primero(r, ['atencion.abiertas'])),
      sinTecnico: aNumero(primero(r, ['atencion.sin_tecnico'])),
      criticas: aNumero(primero(r, ['atencion.criticas'])),
      masAntigua: primero(r, ['atencion.mas_antigua']),
      espera: asArray(primero(r, ['atencion.espera'])),
    },
    antiguedadAbiertas: aNumero(primero(k, ['horas_antiguedad_abiertas', 'antiguedad_abiertas_horas', 'antiguedad_media_horas'])),
    porEstado: primero(r, ['por_estado', 'estados']),
    porSede: filas(primero(r, ['por_sede', 'sedes'])),
    porSistema: filas(primero(r, ['por_sistema', 'sistemas'])),
    porTecnico: filas(primero(r, ['por_tecnico', 'tecnicos'])),
    franjas: lista(primero(r, ['franjas', 'distribucion', 'distribucion_resolucion'])).map((f, i) => ({
      clave: f.label ?? f.nombre ?? f.franja ?? i,
      label: f.label ?? f.nombre ?? f.franja ?? '—',
      n: aNumero(primero(f, ['n', 'total', 'cantidad'])),
    })),
    mantRealizados: aNumero(primero(r, ['mantenimientos.realizados', 'informes.realizados', 'mantenimientos_realizados', 'cumplimiento.realizados'])),
    cumplimiento: {
      programados: aNumero(primero(r, ['cumplimiento.programados'])),
      realizados: aNumero(primero(r, ['cumplimiento.realizados'])),
      porcentaje: aNumero(primero(r, ['cumplimiento.porcentaje'])),
      vencidos: aNumero(primero(r, ['cumplimiento.vencidos_pendientes'])),
    },
    mantConInforme: aNumero(primero(r, ['mantenimientos.con_informe', 'informes.con_informe', 'mantenimientos_con_informe'])),
    mantSinInforme: aNumero(primero(r, ['mantenimientos.sin_informe', 'informes.sin_informe', 'mantenimientos_sin_informe'])),
    mantItems: lista(primero(r, ['mantenimientos.items', 'informes.items', 'mantenimientos_items'])),
    serie: lista(primero(r, ['serie', 'serie_mensual', 'por_mes'])).map((f, i) => ({
      clave: f.periodo ?? f.mes ?? f.label ?? i,
      label: f.periodo ?? f.mes ?? f.label ?? '—',
      total: aNumero(primero(f, ['total', 'tickets', 'incidencias', 'n'])),
      resueltas: aNumero(primero(f, ['resueltas', 'cerradas'])),
    })),
  };
}

// Métrica dentro de una tabla: escribe la ausencia en vez de disimularla.
function Metrica({ valor, formato }) {
  if (!hayDato(valor)) {
    return <span className="muted" style={{ fontWeight: 500, fontSize: 12 }}>Sin datos suficientes</span>;
  }
  return <>{(formato || intFmt)(valor)}</>;
}

// El Kpi solo admite texto en `value`: cuando no hay dato se pinta una raya y
// el motivo baja al detalle, que es donde cabe explicarlo.
const kpiValor = (v, formato) => (hayDato(v) ? (formato || intFmt)(v) : '—');
const kpiDetalle = (v, detalle) => (hayDato(v) ? detalle : 'Sin datos suficientes en el periodo');

/** Tabla de un corte (sede / sistema / técnico) del reporte del backend.
 *  La columna «% resuelto» reemplaza al tiempo mediano por fila: el servidor
 *  no lo calcula por corte y la columna salía llena de «Sin datos suficientes».
 *  Las filas con todo pendiente (0% resuelto) llevan fondo ámbar tenue para
 *  saltar a la vista sin leer los números. En pantallas angostas la tabla se
 *  vuelve tarjetas: nada de scroll lateral. */
function TablaCorte({ filas, titulo, color }) {
  const angosto = useAngosto();
  const max = Math.max(1, ...filas.map((f) => f.total || 0));
  const total = filas.reduce((a, f) => a + (f.total || 0), 0);
  const totalRes = filas.reduce((a, f) => a + (f.resueltas || 0), 0);
  const totalAb = filas.reduce((a, f) => a + (f.abiertas || 0), 0);
  const pct = (f) => (hayDato(f.total) && f.total > 0 && hayDato(f.resueltas) ? Math.round(f.resueltas * 100 / f.total) : null);
  const pendiente = (f) => (f.total || 0) > 0 && (f.resueltas || 0) === 0 && (f.abiertas || 0) > 0;

  if (angosto) {
    return (
      <div style={{ display: 'grid', gap: 10 }}>
        {filas.map((f) => (
          <div key={f.clave} style={{ border: pendiente(f) ? '1px solid rgba(194,120,10,.4)' : '1px solid var(--line,#dde4ec)', borderRadius: 12, padding: '11px 13px', display: 'grid', gap: 7 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
              <span style={{ fontSize: 12.5, fontWeight: 700 }}>{f.nombre}</span>
              {pendiente(f)
                ? <span style={{ fontSize: 11, fontWeight: 700, color: '#c2780a' }}>todo pendiente</span>
                : <span className="muted" style={{ ...num, fontSize: 11 }}>{total ? `${Math.round((f.total || 0) * 100 / total)}% del periodo` : ''}</span>}
            </div>
            <BarraRanking valor={f.total || 0} max={max} color={color} />
            <div style={{ display: 'flex', gap: 12, fontSize: 11.5, flexWrap: 'wrap', ...num }}>
              <span style={{ fontWeight: 700 }}>{intFmt(f.total || 0)} incidencias</span>
              <span style={{ color: hayDato(f.resueltas) && f.resueltas ? MARCA_VERDE : 'var(--muted,#94a3b8)', fontWeight: 600 }}>{intFmt(f.resueltas || 0)} resueltas</span>
              <span style={{ color: '#c2780a', fontWeight: 700 }}>{intFmt(f.abiertas || 0)} abiertas</span>
              <span style={{ flex: 1 }} />
              <span style={{ fontWeight: 700, color: pct(f) === 0 ? '#c2780a' : 'inherit' }}>{pct(f) != null ? `${pct(f)}%` : '—'}</span>
            </div>
          </div>
        ))}
        <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 4px', borderTop: '2px solid var(--ink,#16202b)', fontSize: 12, fontWeight: 800, ...num }}>
          <span>Total</span>
          <span>{intFmt(total)} · <span style={{ color: MARCA_VERDE }}>{intFmt(totalRes)}</span> · <span style={{ color: '#c2780a' }}>{intFmt(totalAb)}</span>{total ? ` · ${Math.round(totalRes * 100 / total)}%` : ''}</span>
        </div>
      </div>
    );
  }

  return (
    <TablaScroll>
      <table className="std-table" style={{ minWidth: 720 }}>
        <thead>
          <tr>
            <th>{titulo}</th>
            <th style={{ width: '28%' }}>Participación</th>
            <th style={{ textAlign: 'right' }}>Incidencias</th>
            <th style={{ textAlign: 'right' }}>Resueltas</th>
            <th style={{ textAlign: 'right' }}>Abiertas</th>
            <th style={{ textAlign: 'right' }}>% resuelto</th>
          </tr>
        </thead>
        <tbody>
          {filas.map((f) => (
            <tr key={f.clave} style={pendiente(f) ? { background: 'rgba(224,161,9,.05)' } : undefined}>
              <td><strong>{f.nombre}</strong></td>
              <td>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <BarraRanking valor={f.total || 0} max={max} color={color} />
                  <span style={{ ...num, fontSize: 11.5 }}>
                    {total ? `${Math.round((f.total || 0) * 100 / total)}%` : '—'}
                  </span>
                </div>
              </td>
              <td style={{ ...num, textAlign: 'right', fontWeight: 700 }}><Metrica valor={f.total} /></td>
              <td style={{ ...num, textAlign: 'right', color: hayDato(f.resueltas) && f.resueltas ? MARCA_VERDE : 'var(--muted,#94a3b8)' }}><Metrica valor={f.resueltas} /></td>
              <td style={{ ...num, textAlign: 'right', color: f.abiertas ? '#c2780a' : 'inherit', fontWeight: f.abiertas ? 700 : 400 }}>
                <Metrica valor={f.abiertas} />
              </td>
              <td style={{ ...num, textAlign: 'right', fontWeight: 700, color: pct(f) === 0 ? '#c2780a' : 'inherit' }}>
                {pct(f) != null ? `${pct(f)}%` : <span className="muted" style={{ fontWeight: 500, fontSize: 12 }}>—</span>}
              </td>
            </tr>
          ))}
          <tr style={{ borderTop: '2px solid var(--ink, #16202b)', fontWeight: 700 }}>
            <td colSpan={2}>Total del periodo</td>
            <td style={{ ...num, textAlign: 'right' }}>{intFmt(total)}</td>
            <td style={{ ...num, textAlign: 'right', color: MARCA_VERDE }}>{intFmt(totalRes)}</td>
            <td style={{ ...num, textAlign: 'right', color: '#c2780a' }}>{intFmt(totalAb)}</td>
            <td style={{ ...num, textAlign: 'right' }}>{total ? `${Math.round(totalRes * 100 / total)}%` : ''}</td>
          </tr>
        </tbody>
      </table>
    </TablaScroll>
  );
}

/** Periodo sin incidencias: un solo panel limpio en vez de un mar de ceros,
 *  con salto directo a un rango que sí tenga datos. */
function PeriodoVacio({ etiquetaRango, cambiarRango, extra }) {
  return (
    <div style={{ border: '1px dashed var(--line,#dde4ec)', borderRadius: 12, padding: '26px 20px', textAlign: 'center', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
      <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="var(--muted,#94a3b8)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 3v18h18" /><path d="M7 14l4-4 3 3 5-6" />
      </svg>
      <strong style={{ fontSize: 13.5 }}>No se abrieron incidencias en este periodo</strong>
      <p className="muted" style={{ margin: 0, fontSize: 12.5, maxWidth: 460 }}>
        La consulta respondió bien y no encontró tickets entre <strong>{etiquetaRango}</strong>.{extra ? ` ${extra}` : ''}
      </p>
      {cambiarRango && (
        <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
          <Button size="sm" onClick={() => cambiarRango('mes_pasado')}>Ver mes pasado</Button>
          <Button size="sm" onClick={() => cambiarRango('trimestre')}>Últimos 3 meses</Button>
        </div>
      )}
    </div>
  );
}

/** Bloque que no vino en la respuesta. No es un error ni un vacío de datos. */
function CorteAusente({ nombre }) {
  return (
    <Vacio
      icono="🗄️"
      titulo={`El reporte no trae el corte «${nombre}»`}
      texto={`La respuesta de /innomax/reportes no incluye ese bloque, así que no hay nada que pintar. No significa que no haya incidencias: significa que el backend todavía no devuelve ese corte para este periodo.`}
    />
  );
}

/**
 * Pinta el reporte tal y como lo entrega el backend.
 *
 * Es un componente aparte y no un trozo de JSX dentro de la vista porque el
 * cálculo local (el respaldo de cuando /innomax/reportes no responde) sigue
 * viviendo en la vista: mezclarlos haría imposible saber, leyendo el código,
 * qué número viene del servidor y cuál se calculó en el navegador.
 */
function ReporteServidor({ r, tab, setTab, etiquetaRango, cambiarRango }) {
  // Un periodo sin incidencias no merece cuatro KPIs en cero, rieles vacíos y
  // «0 de 0»: un solo panel dice lo que pasa y ofrece saltar de rango.
  if (hayDato(r.total) && r.total === 0) {
    return (
      <PeriodoVacio etiquetaRango={etiquetaRango} cambiarRango={cambiarRango}
        extra={r.atencion?.abiertas ? `Ojo: hay ${intFmt(r.atencion.abiertas)} incidencias abiertas de periodos anteriores — se ven en Gerencia.` : ''} />
    );
  }

  const cerradasFranja = r.franjas.reduce((a, f) => a + (f.n || 0), 0);

  return (
    <>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
        <KpiMini label="Incidencias" value={kpiValor(r.total)} detail={etiquetaRango} />
        <KpiMini label="Resueltas" value={hayDato(r.resueltas) && hayDato(r.total) && r.total > 0
            ? `${intFmt(r.resueltas)} · ${Math.round(r.resueltas * 100 / r.total)}%` : kpiValor(r.resueltas)}
          tone={r.resueltas ? 'ok' : undefined} detail="Del total del periodo" />
        <KpiMini label="Resolución mediana" value={kpiValor(r.medianaHoras, duracion)}
          detail={hayDato(r.medianaHoras)
            ? `${hayDato(r.promedioHoras) ? `Promedio ${duracion(r.promedioHoras)}` : ''}${hayDato(r.resolucionMuestra) ? ` · ${intFmt(r.resolucionMuestra)} casos` : ''}` || undefined
            : 'Sin incidencias cerradas que medir'} />
        <KpiMini label="Aún abiertas" value={kpiValor(r.abiertas)} tone={r.abiertas ? 'warn' : 'ok'}
          detail={hayDato(r.atencion?.sinTecnico) ? `${intFmt(r.atencion.sinTecnico)} sin técnico asignado`
            : (hayDato(r.antiguedadAbiertas) ? `Antigüedad media ${duracion(r.antiguedadAbiertas)}` : undefined)}
          detailTone={r.atencion?.sinTecnico ? 'warn' : undefined} />
      </div>

      <div className="cash-tabs" style={{ margin: '12px 0' }}>
        {TABS_REPORTE.map(([k, label]) => (
          <button key={k} type="button" className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>

      {/* ---------------- Tiempos ---------------- */}
      {tab === 'tiempos' && (
        <>
          <div className="grid-12" style={{ gap: 12 }}>
            <div className="span-5" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <strong style={{ fontSize: 13 }}>Cuánto se demora en resolver</strong>
              <div style={{ display: 'flex', gap: 18, alignItems: 'stretch' }}>
                <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', padding: '6px 18px 6px 0', borderRight: '1px solid var(--line,#eef2f7)' }}>
                  <span style={{ ...num, fontSize: 28, fontWeight: 800, lineHeight: 1.1 }}>{kpiValor(r.medianaHoras, duracion)}</span>
                  <span className="muted" style={{ fontSize: 11, fontWeight: 600 }}>mediana del periodo</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7, justifyContent: 'center', flex: 1 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ fontSize: 12, color: 'var(--text-2,#475569)' }}>Promedio</span>
                    <span style={{ ...num, fontSize: 12, fontWeight: 700 }}><Metrica valor={r.promedioHoras} formato={duracion} /></span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ fontSize: 12, color: 'var(--text-2,#475569)' }}>Casos medidos</span>
                    <span style={{ ...num, fontSize: 12, fontWeight: 700 }}>
                      {hayDato(r.resolucionMuestra) ? `${intFmt(r.resolucionMuestra)}${hayDato(r.total) ? ` de ${intFmt(r.total)}` : ''}` : '—'}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
                    <span style={{ fontSize: 12, color: 'var(--text-2,#475569)' }}>Primera respuesta</span>
                    <span style={{ ...num, fontSize: 12, fontWeight: 700 }}>
                      {hayDato(r.primeraRespuesta)
                        ? <>{duracion(r.primeraRespuesta)}{hayDato(r.primeraMuestra) && r.primeraMuestra < 10
                            ? <span style={{ color: '#c2780a', fontWeight: 600 }}> · solo {intFmt(r.primeraMuestra)} casos</span> : null}</>
                        : <span className="muted" style={{ fontWeight: 500, fontSize: 11.5 }}>Aún sin registro</span>}
                    </span>
                  </div>
                </div>
              </div>
              <Lectura>
                {hayDato(r.medianaHoras) && hayDato(r.promedioHoras)
                  ? (Math.abs(r.promedioHoras - r.medianaHoras) <= Math.max(1, r.medianaHoras * 0.2)
                    ? 'mediana y promedio casi iguales — el ritmo es parejo, sin casos extremos que arrastren la media.'
                    : 'promedio y mediana se separan: hay casos extremos que arrastran el promedio; la mediana es el caso típico.')
                  : null}
              </Lectura>
            </div>

            <div className="span-7" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 12 }}>
                <strong style={{ fontSize: 13 }}>Distribución de la resolución</strong>
                {cerradasFranja ? <span className="muted" style={{ fontSize: 11 }}>Sobre las {intFmt(cerradasFranja)} resueltas</span> : null}
              </div>
              {r.franjas.length === 0 ? (
                <p className="muted" style={{ fontSize: 12.5 }}>
                  El reporte no trae la distribución por franjas de tiempo. La mediana y el promedio de la izquierda sí llegan.
                </p>
              ) : (
                <div style={{ display: 'grid', gap: 9 }}>
                  {r.franjas.map((f, i) => (
                    <ConTip key={f.clave} texto={hayDato(f.n) ? <><b>{f.label}</b> · {intFmt(f.n)} incidencias{cerradasFranja && f.n ? ` · ${Math.round(f.n * 100 / cerradasFranja)}% de lo resuelto` : ''}</> : null}
                      style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'default' }}>
                      <span style={{ fontSize: 12, minWidth: 104, color: f.n ? 'inherit' : 'var(--muted,#94a3b8)' }}>{f.label}</span>
                      <div style={{ flex: 1 }}>
                        <BarraRanking valor={f.n || 0} max={cerradasFranja || 1} color={(FRANJAS[i] || FRANJAS[FRANJAS.length - 1]).color} />
                      </div>
                      <span style={{ ...num, fontSize: 12, fontWeight: 700, minWidth: 74, textAlign: 'right', color: f.n ? 'inherit' : 'var(--muted,#94a3b8)' }}>
                        {hayDato(f.n) ? `${intFmt(f.n)}${cerradasFranja && f.n ? ` · ${Math.round(f.n * 100 / cerradasFranja)}%` : ''}` : '—'}
                      </span>
                    </ConTip>
                  ))}
                </div>
              )}
              <Lectura color="#2b7fd4">
                {cerradasFranja
                  ? (((r.franjas[2]?.n || 0) + (r.franjas[3]?.n || 0)) === 0
                    ? 'nada resuelto pasó de 24 horas. Si algún día aparece la franja de 3 días, esa es la alarma que mirar.'
                    : `${intFmt((r.franjas[2]?.n || 0) + (r.franjas[3]?.n || 0))} casos tardaron más de un día en resolverse.`)
                  : null}
              </Lectura>
            </div>
          </div>

          {r.porEstado && typeof r.porEstado === 'object' && (
            <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px', marginTop: 12 }}>
              <strong style={{ fontSize: 13 }}>En qué estado quedaron las incidencias del periodo</strong>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
                {Object.entries(r.porEstado).map(([estado, n]) => (
                  <div key={estado} style={{ border: '1px solid var(--line)', borderRadius: 10, padding: '8px 12px', minWidth: 130 }}>
                    <ChipEstado estado={estado} />
                    <div style={{ ...num, fontSize: 20, fontWeight: 700, marginTop: 6 }}>{kpiValor(aNumero(n))}</div>
                    <div className="muted" style={{ fontSize: 11.5 }}>
                      {hayDato(r.total) && r.total > 0 && hayDato(aNumero(n))
                        ? `${Math.round(aNumero(n) * 100 / r.total)}% del periodo`
                        : ''}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <NotaFuente>
            Cómo se mide: los números los calcula el sistema sobre el periodo completo; esta
            pantalla no los recalcula. Una raya «—» significa que la métrica llegó vacía
            —normalmente porque no hubo casos cerrados que medir— y por eso no se escribe un 0,
            que se leería como un dato real.
          </NotaFuente>
        </>
      )}

      {/* ---------------- Cortes ---------------- */}
      {tab === 'sedes' && (
        r.porSede.length ? <TablaCorte filas={r.porSede} titulo="Sede" color={MARCA_AZUL} /> : <CorteAusente nombre="por sede" />
      )}
      {tab === 'sistemas' && (
        r.porSistema.length ? <TablaCorte filas={r.porSistema} titulo="Sistema" color="#2b7fd4" /> : <CorteAusente nombre="por sistema" />
      )}
      {tab === 'tecnicos' && (
        r.porTecnico.length ? <TablaCorte filas={r.porTecnico} titulo="Técnico" color="#6d34b8" /> : <CorteAusente nombre="por técnico" />
      )}
      {(tab === 'sedes' || tab === 'sistemas' || tab === 'tecnicos') && (
        <NotaFuente>
          Las filas «Sin asignar» son reales: una incidencia puede entrar por teléfono antes de saber
          a qué sede o equipo corresponde, y llega con el campo en nulo. No se reparten entre las
          demás para cuadrar el total.
        </NotaFuente>
      )}

    </>
  );
}

export function InnomaxReportesView({ toast: toastProp }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});

  const [rango, setRango] = useState('mes');
  const [desdeManual, setDesdeManual] = useState('');
  const [hastaManual, setHastaManual] = useState('');
  const [tab, setTab] = useState('tiempos');

  const [tickets, setTickets] = useState([]);
  const [leidoEn, setLeidoEn] = useState(null);
  const [truncado, setTruncado] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // Reporte del backend. `fuente` dice de dónde salen los números que se están
  // viendo: 'api' = los calculó el servidor sobre todo el periodo; 'local' =
  // /innomax/reportes no respondió y se recalcularon aquí con los tickets que
  // caben en memoria. Se distingue en pantalla porque el alcance no es el
  // mismo y confundirlos lleva a discutir cifras que nadie puede reproducir.
  const [reporte, setReporte] = useState(null);
  const [fuente, setFuente] = useState('api');
  const [motivoLocal, setMotivoLocal] = useState('');

  const { desde, hasta } = useMemo(
    () => rangoFechas(rango, desdeManual, hastaManual),
    [rango, desdeManual, hastaManual],
  );

  const cargar = useCallback(async () => {
    setLoading(true); setError(''); setTruncado(false); setMotivoLocal('');

    // Primero el reporte del servidor: si contesta, es la fuente buena (calcula
    // sobre el periodo COMPLETO, no sobre las páginas que quepan aquí) y no se
    // piden los tickets, que serían miles de filas para nada.
    try {
      const qs = new URLSearchParams();
      if (desde) qs.set('desde', desde);
      if (hasta) qs.set('hasta', hasta);
      const r = await apiFetch(`/innomax/reportes${qs.toString() ? `?${qs.toString()}` : ''}`);
      setReporte(normalizarReporte(r));
      setFuente('api');
      setLeidoEn(new Date());
      setTickets([]);
      setLoading(false);
      return;
    } catch (e) {
      // No se cae la pantalla: se baja al cálculo local y se dice por qué.
      setReporte(null);
      setFuente('local');
      setMotivoLocal(e?.message || 'El endpoint de reportes no respondió.');
    }

    try {
      const base = new URLSearchParams({ per_page: '200' });
      if (desde) base.set('desde', desde);
      if (hasta) base.set('hasta', hasta);

      // Se recorren hasta 5 páginas de 200: con un tope fijo el navegador nunca
      // queda colgado pidiendo el histórico entero, y si aún así falta data se
      // avisa en pantalla en vez de mostrar un total corto sin decir nada.
      const acumulado = [];
      let pagina = 1, ultima = 1;
      do {
        base.set('page', String(pagina));
        const r = await apiFetch(`/innomax/tickets?${base.toString()}`);
        acumulado.push(...asArray(r?.items));
        ultima = Number(r?.last_page || 1);
        pagina += 1;
      } while (pagina <= ultima && pagina <= 5);
      if (ultima > 5) setTruncado(true);

      setTickets(acumulado);
      // Sello del momento de lectura, no de la hora de pintado: así el pie dice
      // cuándo se consultó de verdad y no la hora de cada re-render.
      setLeidoEn(new Date());
    } catch (e) {
      setError(e?.message || 'La API de tickets no respondió.');
      setTickets([]);
    } finally {
      setLoading(false);
    }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [desde, hasta]);

  useEffect(() => { cargar(); }, [cargar]);

  // El corte por técnico solo existe en el reporte del servidor: si el endpoint
  // se cae mientras se está mirando esa pestaña, se vuelve a la primera en vez
  // de dejar el panel en blanco sin explicación.
  useEffect(() => {
    if (fuente === 'local' && tab === 'tecnicos') setTab('tiempos');
  }, [fuente, tab]);

  // --- Métricas de tiempo ----------------------------------------------------
  const tiempos = useMemo(() => {
    const ahora = new Date();
    const horasCierre = [];
    const franjas = FRANJAS.map((f) => ({ ...f, n: 0 }));
    const abiertas = [];
    const porEstado = Object.fromEntries(ORDEN_ESTADOS.map((e) => [e, 0]));

    for (const t of tickets) {
      if (porEstado[t.estado] == null) porEstado[t.estado] = 0;
      porEstado[t.estado] += 1;

      const abierto = aFecha(t.created_at);
      const cerrado = aFecha(t.cerrado_at);
      if (abierto && cerrado && cerrado >= abierto) {
        const h = (cerrado.getTime() - abierto.getTime()) / 3600000;
        horasCierre.push(h);
        (franjas.find((f) => h <= f.tope) || franjas[franjas.length - 1]).n += 1;
      } else if (abierto && !cerrado) {
        abiertas.push((ahora.getTime() - abierto.getTime()) / 3600000);
      }
    }

    return {
      cerradas: horasCierre.length,
      promedio: promedio(horasCierre),
      mediana: mediana(horasCierre),
      mejor: horasCierre.length ? Math.min(...horasCierre) : null,
      peor: horasCierre.length ? Math.max(...horasCierre) : null,
      franjas,
      abiertas: abiertas.length,
      antiguedadAbiertas: promedio(abiertas),
      porEstado,
    };
  }, [tickets]);

  // --- Agrupación por sede / por sistema -------------------------------------
  const agrupar = useCallback((campoNombre) => {
    const mapa = new Map();
    for (const t of tickets) {
      const nombre = t[campoNombre] || 'Sin asignar';
      if (!mapa.has(nombre)) mapa.set(nombre, { nombre, total: 0, abiertas: 0, resueltas: 0, horas: [] });
      const g = mapa.get(nombre);
      g.total += 1;
      if (t.estado === 'resuelta') g.resueltas += 1; else g.abiertas += 1;
      const a = aFecha(t.created_at), c = aFecha(t.cerrado_at);
      if (a && c && c >= a) g.horas.push((c.getTime() - a.getTime()) / 3600000);
    }
    return [...mapa.values()]
      .map((g) => ({ ...g, medio: mediana(g.horas) }))
      .sort((a, b) => b.total - a.total);
  }, [tickets]);

  const porSede = useMemo(() => agrupar('sede'), [agrupar]);
  const porSistema = useMemo(() => agrupar('sistema'), [agrupar]);

  const maxSede = Math.max(1, ...porSede.map((g) => g.total));
  const maxSistema = Math.max(1, ...porSistema.map((g) => g.total));

  const etiquetaRango = desde && hasta
    ? `${fecha(desde)} — ${fecha(hasta)}`
    : 'Todo el histórico disponible';

  return (
    <section className="panel span-12 inx">
      <Cabecera
        titulo="Reporte operativo"
        bajada="Tiempos de respuesta e incidencias por sede, sistema y técnico. El panorama con gráficos está en Gerencia; el control de informes, en Informes técnicos."
      >
        {RANGOS.map(([k, label]) => (
          <button key={k} type="button" className={`pos-sale-chip ${rango === k ? 'active' : ''}`} onClick={() => setRango(k)}>{label}</button>
        ))}
        <Button size="sm" variant="primary" onClick={cargar} disabled={loading}>{loading ? '…' : 'Actualizar'}</Button>
      </Cabecera>
      {rango === 'custom' && (
        <div style={{ display: 'flex', gap: 10, marginBottom: 4 }}>
          <div style={{ minWidth: 160 }}>
            <Field label="Desde">
              <input type="date" value={desdeManual} onChange={(e) => setDesdeManual(e.target.value)} />
            </Field>
          </div>
          <div style={{ minWidth: 160 }}>
            <Field label="Hasta">
              <input type="date" value={hastaManual} onChange={(e) => setHastaManual(e.target.value)} />
            </Field>
          </div>
        </div>
      )}
      <p className="muted" style={{ fontSize: 12, margin: '6px 0 12px' }}>
        Periodo: <strong>{etiquetaRango}</strong> · el rango se aplica sobre la fecha de apertura del ticket.
        {fuente === 'local' && truncado && ' ⚠️ El periodo supera los 1.000 tickets: los cálculos usan los 1.000 más recientes.'}
      </p>

      {/* El aviso va ARRIBA de los números, no al pie: quien mira una cifra
          tiene que saber antes de leerla que no la calculó el servidor. */}
      {fuente === 'local' && !loading && (
        <div style={{
          border: '1.5px solid #e0a109', background: '#e0a10914', borderRadius: 12,
          padding: '12px 14px', marginBottom: 14,
        }}>
          <strong style={{ fontSize: 13.5 }}>Estos números NO los calculó el sistema central</strong>
          <p style={{ margin: '5px 0 0', fontSize: 12.5, lineHeight: 1.55 }}>
            El cálculo central no respondió{motivoLocal ? ` (${motivoLocal})` : ''}. Para no dejar la
            pantalla en blanco, lo que sigue se calculó aquí en el navegador con las incidencias y la
            agenda que alcanzaron a cargarse: son datos reales, pero el alcance es parcial y no
            incluye el corte por técnico. Vuelve a intentar con «Actualizar».
          </p>
        </div>
      )}

      {error ? (
        <CajaError mensaje={error} onReintentar={cargar} />
      ) : loading ? (
        <Cargando texto="Calculando indicadores del periodo…" />
      ) : fuente === 'api' && reporte ? (
        <ReporteServidor r={reporte} tab={tab} setTab={setTab} etiquetaRango={etiquetaRango} cambiarRango={setRango} />
      ) : tickets.length === 0 ? (
        <Vacio
          icono="📊"
          titulo="No hubo incidencias en este periodo"
          texto="No es un error: la consulta respondió bien y no encontró tickets abiertos entre esas fechas. Prueba a ampliar el rango con «Últimos 3 meses» o «Año en curso»."
        />
      ) : (
        <>
          <section className="kpi-grid">
            <Kpi title="Incidencias del periodo" value={intFmt(tickets.length)} detail={etiquetaRango} />
            <Kpi title="Resueltas" value={intFmt(tiempos.cerradas)} detail={`${Math.round(tiempos.cerradas * 100 / tickets.length)}% del total`} tone="success" />
            <Kpi title="Tiempo mediano de resolución" value={duracion(tiempos.mediana)} detail={`Promedio ${duracion(tiempos.promedio)}`} />
            <Kpi
              title="Aún abiertas"
              value={intFmt(tiempos.abiertas)}
              detail={tiempos.antiguedadAbiertas != null ? `Antigüedad media ${duracion(tiempos.antiguedadAbiertas)}` : 'Sin pendientes'}
              tone={tiempos.abiertas ? 'warning' : 'success'}
            />
          </section>

          <div className="cash-tabs" style={{ margin: '12px 0' }}>
            {TABS_REPORTE_LOCAL.map(([k, label]) => (
              <button key={k} type="button" className={tab === k ? 'active' : ''} onClick={() => setTab(k)}>{label}</button>
            ))}
          </div>

          {/* ---------------- Tiempos ---------------- */}
          {tab === 'tiempos' && (
            <>
              <div className="grid-12" style={{ gap: 12 }}>
                <div className="span-6" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px' }}>
                  <strong style={{ fontSize: 13 }}>Cuánto se demora en resolver</strong>
                  {tiempos.cerradas === 0 ? (
                    <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>
                      Ninguna incidencia del periodo se ha cerrado todavía, así que no hay tiempos que promediar.
                    </p>
                  ) : (
                    <table className="std-table" style={{ marginTop: 8 }}>
                      <tbody>
                        <tr><td>Mediana</td><td style={{ ...num, textAlign: 'right', fontWeight: 700 }}>{duracion(tiempos.mediana)}</td></tr>
                        <tr><td>Promedio</td><td style={{ ...num, textAlign: 'right' }}>{duracion(tiempos.promedio)}</td></tr>
                        <tr><td>La más rápida</td><td style={{ ...num, textAlign: 'right', color: MARCA_VERDE }}>{duracion(tiempos.mejor)}</td></tr>
                        <tr><td>La más lenta</td><td style={{ ...num, textAlign: 'right', color: '#dc2626' }}>{duracion(tiempos.peor)}</td></tr>
                        <tr><td>Casos medidos</td><td style={{ ...num, textAlign: 'right' }}>{intFmt(tiempos.cerradas)} de {intFmt(tickets.length)}</td></tr>
                      </tbody>
                    </table>
                  )}
                </div>

                <div className="span-6" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px' }}>
                  <strong style={{ fontSize: 13 }}>Distribución de la resolución</strong>
                  {tiempos.cerradas === 0 ? (
                    <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>Sin incidencias cerradas en el periodo.</p>
                  ) : (
                    <div style={{ marginTop: 10, display: 'grid', gap: 8 }}>
                      {tiempos.franjas.map((f) => (
                        <div key={f.label} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span style={{ fontSize: 12, minWidth: 110 }}>{f.label}</span>
                          <div style={{ flex: 1 }}><BarraRanking valor={f.n} max={tiempos.cerradas} color={f.color} /></div>
                          <span style={{ ...num, fontSize: 12, fontWeight: 700, minWidth: 74, textAlign: 'right' }}>
                            {intFmt(f.n)} · {Math.round(f.n * 100 / tiempos.cerradas)}%
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px', marginTop: 12 }}>
                <strong style={{ fontSize: 13 }}>En qué estado quedaron las incidencias del periodo</strong>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
                  {Object.entries(tiempos.porEstado).map(([estado, n]) => (
                    <div key={estado} style={{
                      border: '1px solid var(--line)', borderRadius: 10, padding: '8px 12px', minWidth: 130,
                    }}>
                      <ChipEstado estado={estado} />
                      <div style={{ ...num, fontSize: 20, fontWeight: 700, marginTop: 6 }}>{intFmt(n)}</div>
                      <div className="muted" style={{ fontSize: 11.5 }}>
                        {tickets.length ? `${Math.round(n * 100 / tickets.length)}% del periodo` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              </div>

              <NotaFuente>
                Cómo se mide: <code>/innomax/tickets</code> solo entrega la apertura
                (<code>created_at</code>) y el cierre (<code>cerrado_at</code>), así que esto es
                <strong> tiempo de resolución</strong>, no tiempo de primera respuesta —el backend no
                registra ese momento. Las incidencias sin cerrar no entran en los promedios; se
                cuentan aparte como «aún abiertas» con su antigüedad.
              </NotaFuente>
            </>
          )}

          {/* ---------------- Por sede / por sistema ---------------- */}
          {(tab === 'sedes' || tab === 'sistemas') && (() => {
            const filas = tab === 'sedes' ? porSede : porSistema;
            const max = tab === 'sedes' ? maxSede : maxSistema;
            const titulo = tab === 'sedes' ? 'Sede' : 'Sistema';
            return (
              <>
                <TablaScroll>
                  <table className="std-table" style={{ minWidth: 720 }}>
                    <thead>
                      <tr>
                        <th>{titulo}</th>
                        <th style={{ width: '28%' }}>Participación</th>
                        <th style={{ textAlign: 'right' }}>Incidencias</th>
                        <th style={{ textAlign: 'right' }}>Resueltas</th>
                        <th style={{ textAlign: 'right' }}>Abiertas</th>
                        <th style={{ textAlign: 'right' }}>Tiempo mediano</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filas.map((g) => (
                        <tr key={g.nombre}>
                          <td><strong>{g.nombre}</strong></td>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <BarraRanking valor={g.total} max={max} color={tab === 'sedes' ? MARCA_AZUL : '#2b7fd4'} />
                              <span style={{ ...num, fontSize: 11.5 }}>{Math.round(g.total * 100 / tickets.length)}%</span>
                            </div>
                          </td>
                          <td style={{ ...num, textAlign: 'right', fontWeight: 700 }}>{intFmt(g.total)}</td>
                          <td style={{ ...num, textAlign: 'right', color: MARCA_VERDE }}>{intFmt(g.resueltas)}</td>
                          <td style={{ ...num, textAlign: 'right', color: g.abiertas ? '#e0a109' : 'inherit', fontWeight: g.abiertas ? 700 : 400 }}>
                            {intFmt(g.abiertas)}
                          </td>
                          <td style={{ ...num, textAlign: 'right' }}>
                            {g.medio != null ? duracion(g.medio) : <span className="muted">sin cierres</span>}
                          </td>
                        </tr>
                      ))}
                      <tr style={{ borderTop: '2px solid var(--ink, #16202b)', fontWeight: 700 }}>
                        <td colSpan={2}>Total del periodo</td>
                        <td style={{ ...num, textAlign: 'right' }}>{intFmt(tickets.length)}</td>
                        <td style={{ ...num, textAlign: 'right' }}>{intFmt(filas.reduce((a, g) => a + g.resueltas, 0))}</td>
                        <td style={{ ...num, textAlign: 'right' }}>{intFmt(filas.reduce((a, g) => a + g.abiertas, 0))}</td>
                        <td></td>
                      </tr>
                    </tbody>
                  </table>
                </TablaScroll>
                <NotaFuente>
                  Las filas «Sin asignar» son reales: <code>/innomax/tickets</code> une sede, sistema y
                  cliente con LEFT JOIN porque una incidencia puede entrar por teléfono antes de
                  saber a qué equipo corresponde, y ese ticket llega con el campo en nulo.
                </NotaFuente>
              </>
            );
          })()}

        </>
      )}

      {leidoEn && (
        <p className="muted" style={{ fontSize: 11.5, marginTop: 14 }}>
          {fuente === 'api'
            ? <>Calculado por el sistema sobre el periodo completo · última actualización: {fechaHora(leidoEn)}.</>
            : <>Calculado en este navegador con datos parciales · última actualización: {fechaHora(leidoEn)} · {intFmt(tickets.length)} incidencias en memoria.</>}
        </p>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 4) GERENCIA — panorama del periodo con KPIs y gráficos (división del
//    /reportes saturado, 2026-09-01: lo operativo queda en Reporte operativo,
//    los informes en su propia pantalla, y aquí lo que mira el dueño).
// ---------------------------------------------------------------------------

/** KPI en píldora compacta (mismo tamaño que aprobó el dueño en Clientes v2). */
function KpiMini({ label, value, detail, tone, detailTone }) {
  const color = tone === 'warn' ? '#c2780a' : tone === 'err' ? '#dc2626' : tone === 'ok' ? MARCA_VERDE : 'var(--text,#0f172a)';
  const borde = tone === 'warn' ? 'rgba(194,120,10,.4)' : tone === 'err' ? 'rgba(220,38,38,.35)' : 'var(--line,#dde4ec)';
  return (
    <div style={{ border: `1px solid ${borde}`, borderRadius: 10, padding: '7px 13px', minWidth: 118, background: 'var(--panel,#fff)' }}>
      <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.05em', textTransform: 'uppercase', color: 'var(--muted,#64748b)' }}>{label}</div>
      <div style={{ ...num, fontSize: 17, fontWeight: 800, lineHeight: 1.25, color }}>{value}</div>
      {detail && (
        <div style={{ fontSize: 10.5, marginTop: 1, color: detailTone === 'warn' ? '#c2780a' : 'var(--muted,#94a3b8)', fontWeight: detailTone === 'warn' ? 600 : 400 }}>{detail}</div>
      )}
    </div>
  );
}

/** La interpretación al pie de cada gráfico: UNA frase que dice qué significa
 *  el dato. Si no hay conclusión honesta que escribir, no se renderiza. */
function Lectura({ color = MARCA_AZUL, children }) {
  if (!children) return null;
  return (
    <p style={{ margin: 0, fontSize: 12, color: 'var(--text-2,#475569)', display: 'flex', gap: 7, alignItems: 'baseline' }}>
      <span style={{ width: 6, height: 6, borderRadius: 999, background: color, flex: 'none', position: 'relative', top: -2 }} />
      <span>Lectura: {children}</span>
    </p>
  );
}

/** Tooltip navy al pasar el cursor (el title nativo tarda y no se puede estilar). */
function ConTip({ texto, style, children }) {
  const [on, setOn] = useState(false);
  return (
    <div onMouseEnter={() => setOn(true)} onMouseLeave={() => setOn(false)}
      style={{ position: 'relative', ...style }}>
      {on && texto && (
        <div style={{ position: 'absolute', bottom: 'calc(100% + 8px)', left: '50%', transform: 'translateX(-50%)',
          background: '#0d2340', color: '#fff', borderRadius: 7, padding: '6px 11px', fontSize: 11,
          whiteSpace: 'nowrap', boxShadow: '0 4px 12px rgba(13,35,64,.25)', zIndex: 30, pointerEvents: 'none' }}>
          {texto}
          <div style={{ position: 'absolute', bottom: -4, left: '50%', transform: 'translateX(-50%) rotate(45deg)', width: 9, height: 9, background: '#0d2340' }} />
        </div>
      )}
      {children}
    </div>
  );
}

/** true por debajo de `px` de ancho: las tablas de corte se vuelven tarjetas. */
function useAngosto(px = 640) {
  const [v, setV] = useState(() => typeof window !== 'undefined' && window.matchMedia(`(max-width: ${px}px)`).matches);
  useEffect(() => {
    const m = window.matchMedia(`(max-width: ${px}px)`);
    const f = (e) => setV(e.matches);
    m.addEventListener('change', f);
    return () => m.removeEventListener('change', f);
  }, [px]);
  return v;
}

/**
 * Barras apiladas por mes: resueltas (verde) + sin resolver (ámbar). Sin
 * librería: son pocas barras y así el gráfico hereda el tema. Si el reporte
 * no distingue resueltas, la barra va entera en azul marca y se dice.
 */
function GraficoMensual({ serie }) {
  const datos = serie.filter((x) => hayDato(x.total));
  if (!datos.length) {
    return <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>El reporte no trae la serie para este periodo.</p>;
  }
  const max = Math.max(1, ...datos.map((x) => x.total || 0));
  const ALTO = 128;
  const conDesglose = datos.some((x) => hayDato(x.resueltas));
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ display: 'flex', gap: 14, fontSize: 11, fontWeight: 600, color: 'var(--muted,#64748b)', marginBottom: 10 }}>
        {conDesglose ? (
          <>
            <span><span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 2, background: MARCA_VERDE, marginRight: 5 }} />Resueltas</span>
            <span><span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 2, background: '#e0a109', marginRight: 5 }} />Sin resolver</span>
          </>
        ) : (
          <span><span style={{ display: 'inline-block', width: 9, height: 9, borderRadius: 2, background: MARCA_AZUL, marginRight: 5 }} />Incidencias (sin desglose de resueltas)</span>
        )}
      </div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 4, overflowX: 'auto', paddingBottom: 2 }}>
        {datos.map((x) => {
          const total = x.total || 0;
          const res = conDesglose && hayDato(x.resueltas) ? Math.min(x.resueltas, total) : null;
          const hTot = Math.max(total > 0 ? 3 : 0, Math.round((total / max) * ALTO));
          const hRes = res != null && total > 0 ? Math.round((res / total) * hTot) : 0;
          return (
            <ConTip key={x.clave}
              texto={<><b>{x.label}</b> · {intFmt(total)} incidencias{res != null ? <> · {intFmt(res)} resueltas</> : null}</>}
              style={{ flex: '1 0 52px', maxWidth: 96, display: 'flex', flexDirection: 'column', alignItems: 'center', cursor: 'default' }}>
              <span style={{ ...num, fontSize: 11.5, fontWeight: 700 }}>{intFmt(total)}</span>
              <div style={{ height: ALTO, display: 'flex', alignItems: 'flex-end', marginTop: 2 }}>
                <div style={{ width: 30, height: hTot, display: 'flex', flexDirection: 'column', borderRadius: '4px 4px 0 0', overflow: 'hidden' }}>
                  {res != null ? (
                    <>
                      <div style={{ flex: 1, background: '#e0a109' }} />
                      {hRes > 0 && <div style={{ height: hRes, background: MARCA_VERDE, marginTop: total > res ? 2 : 0 }} />}
                    </>
                  ) : (
                    <div style={{ flex: 1, background: MARCA_AZUL }} />
                  )}
                </div>
              </div>
              <span className="muted" style={{ fontSize: 10.5, marginTop: 5, borderTop: '1px solid var(--line,#dde4ec)', paddingTop: 4, width: '100%', textAlign: 'center', whiteSpace: 'nowrap' }}>{x.label}</span>
            </ConTip>
          );
        })}
      </div>
    </div>
  );
}

/** Top N de un corte, compacto: nombre, barra de participación y pendientes. */
function TopCorte({ titulo, filas, color, verMas, lectura }) {
  const top = filas.slice(0, 5);
  const max = Math.max(1, ...top.map((f) => f.total || 0));
  return (
    <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '12px 14px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8 }}>
        <strong style={{ fontSize: 13 }}>{titulo}</strong>
        {verMas}
      </div>
      {top.length === 0 ? (
        <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>El reporte no trae este corte para el periodo.</p>
      ) : (
        <div style={{ marginTop: 10, display: 'grid', gap: 7 }}>
          {top.map((f) => (
            <div key={f.clave} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ fontSize: 12, minWidth: 130, maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={f.nombre}>{f.nombre}</span>
              <div style={{ flex: 1 }}><BarraRanking valor={f.total || 0} max={max} color={color} /></div>
              <span style={{ ...num, fontSize: 12, fontWeight: 700, minWidth: 30, textAlign: 'right' }}>{intFmt(f.total || 0)}</span>
              <span style={{ ...num, fontSize: 11, minWidth: 74, textAlign: 'right', color: f.abiertas ? '#c2780a' : 'var(--muted,#94a3b8)' }}>
                {hayDato(f.abiertas) ? (f.abiertas ? `${intFmt(f.abiertas)} abiertas` : 'al día') : ''}
              </span>
            </div>
          ))}
        </div>
      )}
      <Lectura color={color}>{lectura}</Lectura>
    </div>
  );
}

export function InnomaxGerenciaView({ toast: toastProp, navigate }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});

  // Mes por defecto: la serie llega POR SEMANA en rangos cortos y la pantalla
  // cuenta el mes que el dueño tiene en la cabeza. Rangos largos → por mes.
  const [rango, setRango] = useState('mes');
  const [desdeManual, setDesdeManual] = useState('');
  const [hastaManual, setHastaManual] = useState('');
  const [reporte, setReporte] = useState(null);
  const [clientes, setClientes] = useState([]);
  const [leidoEn, setLeidoEn] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const { desde, hasta } = useMemo(
    () => rangoFechas(rango, desdeManual, hastaManual),
    [rango, desdeManual, hastaManual],
  );

  const cargar = useCallback(async () => {
    setLoading(true); setError('');
    const qs = new URLSearchParams();
    if (desde) qs.set('desde', desde);
    if (hasta) qs.set('hasta', hasta);
    const [rep, cli] = await Promise.allSettled([
      apiFetch(`/innomax/reportes${qs.toString() ? `?${qs.toString()}` : ''}`),
      apiFetch('/innomax/clientes?per_page=50'),
    ]);
    if (rep.status === 'fulfilled') {
      setReporte(normalizarReporte(rep.value));
      setLeidoEn(new Date());
    } else {
      // Sin respaldo local a propósito: esta pantalla es la que mira el dueño
      // y un cálculo parcial del navegador aquí sería un número discutible.
      setReporte(null);
      setError(rep.reason?.message || 'El servidor de reportes no respondió.');
    }
    setClientes(cli.status === 'fulfilled'
      ? asArray(cli.value?.items).filter((c) => Number(c.abiertas_count) > 0)
          .sort((a, b) => Number(b.abiertas_count) - Number(a.abiertas_count)).slice(0, 4)
      : []);
    setLoading(false);
  }, [desde, hasta]);

  useEffect(() => { cargar(); }, [cargar]);

  const etiquetaRango = desde && hasta ? `${fecha(desde)} — ${fecha(hasta)}` : 'Todo el histórico disponible';
  const r = reporte;
  const at = r?.atencion || {};
  const hayAtencion = hayDato(at.sinTecnico);
  const gran = r?.granularidad === 'semana' ? 'semana' : 'mes';

  const cerradasFranja = r?.franjas?.length ? r.franjas.reduce((a, f) => a + (f.n || 0), 0) : 0;
  const cierreMismoDia = cerradasFranja
    ? Math.round(((r.franjas[0]?.n || 0) + (r.franjas[1]?.n || 0)) * 100 / cerradasFranja)
    : null;

  // Lecturas: cada una se calcula con los números reales y se omite si no hay
  // conclusión honesta que escribir (null → Lectura no renderiza).
  const lecturaSerie = (() => {
    const d = (r?.serie || []).filter((x) => hayDato(x.total));
    if (d.length < 2) return null;
    const tot = d.map((x) => x.total || 0);
    const pend = d.map((x) => (x.total || 0) - (x.resueltas || 0));
    const maxPend = Math.max(...pend);
    const donde = maxPend > 0 ? d[pend.indexOf(maxPend)].label : null;
    return `el volumen va de ${intFmt(Math.min(...tot))} a ${intFmt(Math.max(...tot))} por ${gran}` +
      (donde ? `; lo sin resolver se concentra en ${donde}.` : ', y todo está resuelto.');
  })();
  const abiertasHoy = hayDato(at.abiertas) ? at.abiertas : r?.abiertas;
  const lecturaAtencion = (() => {
    if (!hayAtencion || !hayDato(abiertasHoy)) return null;
    if (!abiertasHoy) return 'sin pendientes: no hay ninguna incidencia abierta ahora.';
    if (at.sinTecnico >= abiertasHoy / 2 && at.sinTecnico > 0) {
      return `el cuello no es resolver sino asignar: ${intFmt(at.sinTecnico)} de ${intFmt(abiertasHoy)} pendientes no tienen técnico.`;
    }
    return `${intFmt(at.sinTecnico)} de ${intFmt(abiertasHoy)} pendientes están sin técnico asignado.`;
  })();
  const lecturaFranjas = (() => {
    if (!cerradasFranja) return null;
    const lentas = (r.franjas[2]?.n || 0) + (r.franjas[3]?.n || 0);
    if (!lentas) return 'todo lo resuelto se cerró el mismo día. Ninguna resolución pasó de 24 horas.';
    return `el ${cierreMismoDia}% se cerró dentro de las 24 horas; ${intFmt(lentas)} casos tardaron más de un día.`;
  })();
  const lecturaCorte = (filas, verbo) => {
    const f = filas || [];
    if (!f.length) return null;
    const tot = f.reduce((a, x) => a + (x.total || 0), 0);
    if (!tot) return null;
    const top = f[0];
    let t = `${top.nombre} ${verbo} el ${Math.round((top.total || 0) * 100 / tot)}% del volumen`;
    const maxAb = f.reduce((m, x) => ((x.abiertas || 0) > (m?.abiertas || 0) ? x : m), null);
    if (maxAb && (maxAb.abiertas || 0) > 0 && maxAb.nombre !== top.nombre) t += `; lo pendiente está en ${maxAb.nombre}`;
    return t + '.';
  };

  const irOperativo = navigate
    ? <button type="button" onClick={() => navigate('innomax_reportes')}
        style={{ border: 0, background: 'none', padding: 0, fontSize: 11, fontWeight: 700, color: 'var(--primary,#067a6f)', cursor: 'pointer' }}>
        Ver detalle
      </button>
    : null;
  const btnAccion = (label, destino) => (
    <button type="button" onClick={() => navigate?.(destino)}
      style={{ border: 0, background: 'none', padding: 0, fontSize: 11.5, fontWeight: 700, color: 'var(--primary,#067a6f)', cursor: 'pointer', flex: 'none' }}>
      {label}
    </button>
  );

  return (
    <section className="panel span-12 inx">
      <Cabecera
        titulo="Gerencia"
        bajada={`El estado del servicio en una mirada · ${etiquetaRango}`}
      >
        {RANGOS.map(([k, label]) => (
          <button key={k} type="button" className={`pos-sale-chip ${rango === k ? 'active' : ''}`} onClick={() => setRango(k)}>{label}</button>
        ))}
        <Button size="sm" variant="primary" onClick={cargar} disabled={loading}>{loading ? '…' : 'Actualizar'}</Button>
      </Cabecera>
      {rango === 'custom' && (
        <div style={{ display: 'flex', gap: 10, marginBottom: 12 }}>
          <div style={{ minWidth: 160 }}><Field label="Desde"><input type="date" value={desdeManual} onChange={(e) => setDesdeManual(e.target.value)} /></Field></div>
          <div style={{ minWidth: 160 }}><Field label="Hasta"><input type="date" value={hastaManual} onChange={(e) => setHastaManual(e.target.value)} /></Field></div>
        </div>
      )}

      {error ? (
        <CajaError mensaje={error} onReintentar={cargar} />
      ) : loading ? (
        <Cargando texto="Armando el panorama del periodo…" />
      ) : !r ? null : (
        <>
          {/* ── KPIs mini: seis píldoras ── */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10, marginBottom: 14 }}>
            <KpiMini label="Incidencias" value={kpiValor(r.total)} detail={etiquetaRango} />
            <KpiMini label="Resueltas" value={hayDato(r.resueltas) && hayDato(r.total) && r.total > 0
                ? `${intFmt(r.resueltas)} · ${Math.round(r.resueltas * 100 / r.total)}%` : kpiValor(r.resueltas)}
              tone={r.resueltas ? 'ok' : undefined} detail="Del total del periodo" />
            <KpiMini label="Abiertas hoy" value={hayDato(at.abiertas) ? intFmt(at.abiertas) : kpiValor(r.abiertas)}
              tone={(hayDato(at.abiertas) ? at.abiertas : r.abiertas) ? 'warn' : 'ok'}
              detail={hayAtencion ? `${intFmt(at.sinTecnico)} sin técnico asignado` : (hayDato(r.antiguedadAbiertas) ? `Antigüedad media ${duracion(r.antiguedadAbiertas)}` : undefined)}
              detailTone={hayAtencion && at.sinTecnico ? 'warn' : undefined} />
            <KpiMini label="Cierre mismo día" value={cierreMismoDia != null ? `${cierreMismoDia}%` : '—'} tone={cierreMismoDia != null && cierreMismoDia >= 80 ? 'ok' : undefined}
              detail={cerradasFranja ? `De las ${intFmt(cerradasFranja)} resueltas` : 'Sin resueltas que medir'} />
            <KpiMini label="Más antigua" value={at.masAntigua ? `${intFmt(at.masAntigua.dias)} días` : '—'}
              tone={at.masAntigua && at.masAntigua.dias >= 5 ? 'err' : undefined}
              detail={at.masAntigua ? `${at.masAntigua.numero}${at.masAntigua.sede ? ` · ${at.masAntigua.sede}` : ''}` : 'Sin pendientes'} />
            <KpiMini label="Visitas a tiempo" value={hayDato(r.cumplimiento?.porcentaje) ? `${r.cumplimiento.porcentaje}%` : '—'}
              tone={r.cumplimiento?.vencidos ? 'warn' : undefined}
              detail={hayDato(r.cumplimiento?.programados) && r.cumplimiento.programados > 0
                ? `${intFmt(r.cumplimiento.realizados)} de ${intFmt(r.cumplimiento.programados)} programadas`
                : 'Sin visitas programadas'} />
          </div>

          <div className="grid-12" style={{ gap: 14 }}>
            {/* ── Tendencia (solo si el periodo tuvo movimiento) ── */}
            {hayDato(r.total) && r.total === 0 ? (
              <div className={hayAtencion ? 'span-7' : 'span-12'}>
                <PeriodoVacio etiquetaRango={etiquetaRango} cambiarRango={setRango} />
              </div>
            ) : (
              <div className={hayAtencion ? 'span-7' : 'span-12'} style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <strong style={{ fontSize: 13 }}>{gran === 'semana' ? 'Incidencias por semana' : 'Incidencias por mes'}</strong>
                <GraficoMensual serie={r.serie} />
                <Lectura>{lecturaSerie}</Lectura>
              </div>
            )}

            {/* ── Atención ahora ── */}
            {hayAtencion && (
              <div className="span-5" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 10 }}>
                  <strong style={{ fontSize: 13 }}>Atención ahora</strong>
                  <span className="muted" style={{ fontSize: 11 }}>Lo que espera respuesta hoy</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, border: '1px solid rgba(194,120,10,.35)', background: 'rgba(224,161,9,.06)', borderRadius: 10, padding: '9px 12px' }}>
                    <span style={{ ...num, fontSize: 20, fontWeight: 800, color: '#c2780a', minWidth: 34 }}>{intFmt(at.sinTecnico)}</span>
                    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 700 }}>abiertas sin técnico asignado</span>
                      <span className="muted" style={{ fontSize: 11 }}>Asignar es el primer paso del reloj</span>
                    </div>
                    <span style={{ flex: 1 }} />
                    {btnAccion('Asignar', 'innomax_incidencias')}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, border: at.criticas ? '1px solid rgba(220,38,38,.3)' : '1px solid var(--line)', background: at.criticas ? 'rgba(220,38,38,.05)' : 'transparent', borderRadius: 10, padding: '9px 12px' }}>
                    <span style={{ ...num, fontSize: 20, fontWeight: 800, color: at.criticas ? '#dc2626' : 'var(--muted,#94a3b8)', minWidth: 34 }}>{intFmt(at.criticas || 0)}</span>
                    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 700 }}>críticas en curso</span>
                      <span className="muted" style={{ fontSize: 11 }}>{at.criticas ? 'De prioridad alta, aún abiertas' : 'Ninguna de prioridad alta abierta'}</span>
                    </div>
                    <span style={{ flex: 1 }} />
                    {at.criticas ? btnAccion('Ver', 'innomax_incidencias') : null}
                  </div>
                  {at.masAntigua && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, border: '1px solid var(--line)', borderRadius: 10, padding: '9px 12px' }}>
                      <span style={{ ...num, fontSize: 20, fontWeight: 800, color: MARCA_AZUL, minWidth: 34 }}>{intFmt(at.masAntigua.dias)}<span style={{ fontSize: 11 }}>d</span></span>
                      <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                        <span style={{ fontSize: 12.5, fontWeight: 700 }}>lleva la más antigua sin cerrar</span>
                        <span className="muted" style={{ fontSize: 11 }}><span className="num-inc">{at.masAntigua.numero}</span>{at.masAntigua.sede ? ` · ${at.masAntigua.sede}` : ''}</span>
                      </div>
                      <span style={{ flex: 1 }} />
                      {btnAccion('Abrir', 'innomax_incidencias')}
                    </div>
                  )}
                </div>
                <Lectura color="#c2780a">{lecturaAtencion}</Lectura>
              </div>
            )}

            {/* ── Franjas + tops (solo si el periodo tuvo movimiento) ── */}
            {hayDato(r.total) && r.total === 0 ? null : (<>
            <div className="span-4" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <strong style={{ fontSize: 13 }}>Cuánto tardan en resolverse</strong>
              {r.franjas.length === 0 ? (
                <p className="muted" style={{ fontSize: 12.5, marginTop: 8 }}>El reporte no trae la distribución por franjas para este periodo.</p>
              ) : (
                <div style={{ marginTop: 4, display: 'grid', gap: 8 }}>
                  {r.franjas.map((f, i) => (
                    <ConTip key={f.clave} texto={hayDato(f.n) ? <><b>{f.label}</b> · {intFmt(f.n)} incidencias{cerradasFranja ? ` · ${Math.round(f.n * 100 / cerradasFranja)}% de lo resuelto` : ''}</> : null}
                      style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'default' }}>
                      <span style={{ fontSize: 12, minWidth: 96, color: f.n ? 'inherit' : 'var(--muted,#94a3b8)' }}>{f.label}</span>
                      <div style={{ flex: 1 }}><BarraRanking valor={f.n || 0} max={cerradasFranja || 1} color={(FRANJAS[i] || FRANJAS[FRANJAS.length - 1]).color} /></div>
                      <span style={{ ...num, fontSize: 12, fontWeight: 700, minWidth: 66, textAlign: 'right', color: f.n ? 'inherit' : 'var(--muted,#94a3b8)' }}>
                        {hayDato(f.n) ? `${intFmt(f.n)}${cerradasFranja && f.n ? ` · ${Math.round(f.n * 100 / cerradasFranja)}%` : ''}` : '—'}
                      </span>
                    </ConTip>
                  ))}
                </div>
              )}
              <Lectura color={MARCA_VERDE}>{lecturaFranjas}</Lectura>
            </div>
            <div className="span-4"><TopCorte titulo="Sedes con más incidencias" filas={r.porSede} color={MARCA_AZUL} verMas={irOperativo} lectura={lecturaCorte(r.porSede, 'concentra')} /></div>
            <div className="span-4"><TopCorte titulo="Sistemas con más incidencias" filas={r.porSistema} color="#2b7fd4" verMas={irOperativo} lectura={lecturaCorte(r.porSistema, 'genera')} /></div>
            </>)}

            {/* ── Pendientes por cliente ── */}
            <div className="span-6" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <strong style={{ fontSize: 13 }}>Pendientes por cliente</strong>
                <span className="muted" style={{ fontSize: 11 }}>{abiertasHoy ? `Las ${intFmt(abiertasHoy)} abiertas, vistas como las ve el cliente` : 'Incidencias abiertas por cliente'}</span>
              </div>
              {clientes.length === 0 ? (
                <p className="muted" style={{ fontSize: 12.5, margin: '6px 0 0' }}>Ningún cliente tiene incidencias abiertas ahora.</p>
              ) : clientes.map((c, i) => (
                <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 2px', borderBottom: i < clientes.length - 1 ? '1px solid var(--line,#eef2f7)' : 'none' }}>
                  <span style={{ fontSize: 12.5, fontWeight: 700, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.nombre}</span>
                  <span className="muted" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>{intFmt(c.sedes_count || 0)} {Number(c.sedes_count) === 1 ? 'sede' : 'sedes'} · {intFmt(c.equipos_count || 0)} equipos</span>
                  <span style={{ ...num, fontSize: 12, fontWeight: 800, color: '#c2780a', background: 'rgba(224,161,9,.1)', borderRadius: 999, padding: '2px 11px', whiteSpace: 'nowrap' }}>{intFmt(c.abiertas_count)} abiertas</span>
                  {navigate ? (
                    <button type="button" onClick={() => navigate('innomax_cliente_detalle', { id: c.id })}
                      style={{ border: 0, background: 'none', padding: 0, fontSize: 11, fontWeight: 700, color: 'var(--primary,#067a6f)', cursor: 'pointer' }}>Ficha</button>
                  ) : null}
                </div>
              ))}
            </div>

            {/* ── Cumplimiento de visitas ── */}
            <div className="span-6" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: 10 }}>
              <strong style={{ fontSize: 13 }}>Cumplimiento de visitas</strong>
              {hayDato(r.cumplimiento?.programados) && r.cumplimiento.programados > 0 ? (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: 10 }}>
                  <KpiMini label="Programadas" value={intFmt(r.cumplimiento.programados)} detail={etiquetaRango} />
                  <KpiMini label="Realizadas" value={intFmt(r.cumplimiento.realizados)} tone="ok"
                    detail={hayDato(r.cumplimiento.porcentaje) ? `${r.cumplimiento.porcentaje}% a tiempo` : undefined} />
                  <KpiMini label="Vencidas sin hacer" value={intFmt(r.cumplimiento.vencidos || 0)} tone={r.cumplimiento.vencidos ? 'warn' : undefined} />
                </div>
              ) : (
                <div style={{ display: 'flex', alignItems: 'center', gap: 14, border: '1px dashed var(--line,#dde4ec)', borderRadius: 10, padding: '13px 16px' }}>
                  <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="var(--muted,#94a3b8)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M8 3v4M16 3v4M3 10h18" /></svg>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}>
                    <span style={{ fontSize: 12.5, fontWeight: 700 }}>No hay visitas programadas en el periodo</span>
                    <span className="muted" style={{ fontSize: 11.5 }}>Cuando programes mantenimientos preventivos, aquí verás cuántos se hicieron a tiempo y cuáles vencieron sin hacerse.</span>
                  </div>
                  <span style={{ flex: 1 }} />
                  <Button size="sm" onClick={() => navigate?.('innomax_mantenimientos')}>Programar</Button>
                </div>
              )}
              {(!hayDato(r.cumplimiento?.programados) || !r.cumplimiento.programados) && r.total ? (
                <Lectura color="var(--muted,#94a3b8)">sin preventivos programados, todo el trabajo del periodo fue reactivo (correctivo).</Lectura>
              ) : null}
            </div>
          </div>

          {/* ── Lo abierto que más espera (Pase): el detalle detrás del panel
              de arriba. Reemplaza a los widgets viejos, que duplicaban KPIs
              y leían mal el endpoint (mostraban 0 junto a 16 sin técnico). ── */}
          {(at.espera || []).length > 0 && (
            <PaseGate>
              <div style={{ border: '1px solid var(--line)', borderRadius: 12, padding: '14px 16px', marginTop: 14 }}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, marginBottom: 8 }}>
                  <strong style={{ fontSize: 13 }}>Lo abierto que más espera</strong>
                  <span className="muted" style={{ fontSize: 11 }}>Las {Math.min(5, at.espera.length)} incidencias abiertas más antiguas, de todo el historial</span>
                  <span style={{ flex: 1 }} />
                  <PaseRibbon>Innomax Pase</PaseRibbon>
                </div>
                <TablaScroll>
                  <table className="std-table" style={{ minWidth: 680 }}>
                    <thead>
                      <tr>
                        <th>Nº</th>
                        <th>Falla</th>
                        <th>Sede</th>
                        <th>Prioridad</th>
                        <th>Técnico</th>
                        <th style={{ textAlign: 'right' }}>Días abierta</th>
                      </tr>
                    </thead>
                    <tbody>
                      {at.espera.map((t) => (
                        <tr key={t.numero}>
                          <td><span className="num-inc">{t.numero}</span></td>
                          <td style={{ maxWidth: 320 }}>{t.falla || <span className="muted">Sin descripción</span>}</td>
                          <td>{t.sede || <span className="muted">—</span>}</td>
                          <td>
                            <Chip color={t.prioridad === 'alta' ? '#dc2626' : t.prioridad === 'media' ? '#e0a109' : '#64748b'}>
                              {t.prioridad || 'sin prioridad'}
                            </Chip>
                          </td>
                          <td>{t.tecnico || <span style={{ color: '#c2780a', fontWeight: 700, fontSize: 12 }}>Sin asignar</span>}</td>
                          <td style={{ ...num, textAlign: 'right', fontWeight: 800, color: t.dias >= 7 ? '#dc2626' : t.dias >= 3 ? '#c2780a' : 'inherit' }}>
                            {intFmt(t.dias)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TablaScroll>
                <Lectura color="#c2780a">
                  {at.espera.every((t) => !t.tecnico)
                    ? 'ninguna de las que más esperan tiene técnico: asignar es el paso que las mueve.'
                    : `la más antigua lleva ${intFmt(at.espera[0]?.dias || 0)} días abierta.`}
                </Lectura>
              </div>
            </PaseGate>
          )}

          <p className="muted" style={{ fontSize: 11, marginTop: 14 }}>
            Calculado por el servidor sobre el periodo completo{leidoEn ? ` · última lectura: ${fechaHora(leidoEn)}` : ''} · «—» significa que no hubo casos que medir, no un cero.
          </p>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// 5) INFORMES TÉCNICOS — control del papeleo de las visitas realizadas.
//    Antes era una pestaña perdida dentro de Reportes; el que persigue
//    informes pendientes no necesita pasar por los tiempos de respuesta.
// ---------------------------------------------------------------------------
export function InnomaxInformesView({ toast: toastProp }) {
  const ft = useToast();
  const aviso = toastProp || ft?.toast || (() => {});

  const [rango, setRango] = useState('mes');
  const [desdeManual, setDesdeManual] = useState('');
  const [hastaManual, setHastaManual] = useState('');
  const [visitas, setVisitas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [soloPendientes, setSoloPendientes] = useState(false);

  const { desde, hasta } = useMemo(
    () => rangoFechas(rango, desdeManual, hastaManual),
    [rango, desdeManual, hastaManual],
  );

  const cargar = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const r = await apiFetch('/innomax/mantenimientos?pendientes=0&limit=300');
      setVisitas(asArray(r?.items));
    } catch (e) {
      setVisitas([]);
      setError(e?.message || 'No se pudo cargar la agenda de mantenimientos.');
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  // Solo visitas REALIZADAS dentro del periodo: un preventivo aún por hacer no
  // puede tener informe y contarlo como pendiente sería injusto.
  const informes = useMemo(() => {
    const d = desde ? aFecha(desde) : null;
    const h = hasta ? aFecha(hasta) : null;
    if (h) h.setHours(23, 59, 59, 999);
    const realizadas = visitas.filter((m) => {
      const f = aFecha(m.realizado_at);
      if (!f) return false;
      if (d && f < d) return false;
      if (h && f > h) return false;
      return true;
    }).sort((a, b) => (aFecha(b.realizado_at) - aFecha(a.realizado_at)));
    const con = realizadas.filter((m) => m.informe_ruta).length;
    return { realizadas, con, sin: realizadas.length - con };
  }, [visitas, desde, hasta]);

  const filas = soloPendientes ? informes.realizadas.filter((m) => !m.informe_ruta) : informes.realizadas;
  const etiquetaRango = desde && hasta ? `${fecha(desde)} — ${fecha(hasta)}` : 'Todo el histórico disponible';

  return (
    <section className="panel span-12 inx">
      <Cabecera
        titulo="Informes técnicos"
        bajada="Qué visitas realizadas ya tienen su informe y cuáles quedaron con el papel pendiente. Los informes se suben desde la pantalla de Mantenimientos."
      >
        <Button size="sm" onClick={cargar} disabled={loading}>{loading ? '…' : 'Actualizar'}</Button>
      </Cabecera>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {RANGOS.map(([k, label]) => (
            <button key={k} type="button" className={`pos-sale-chip ${rango === k ? 'active' : ''}`} onClick={() => setRango(k)}>{label}</button>
          ))}
        </div>
        {rango === 'custom' && (
          <>
            <div style={{ minWidth: 160 }}><Field label="Desde"><input type="date" value={desdeManual} onChange={(e) => setDesdeManual(e.target.value)} /></Field></div>
            <div style={{ minWidth: 160 }}><Field label="Hasta"><input type="date" value={hastaManual} onChange={(e) => setHastaManual(e.target.value)} /></Field></div>
          </>
        )}
        <span style={{ flex: 1 }} />
        <button type="button" onClick={() => setSoloPendientes((v) => !v)}
          style={{ cursor: 'pointer', border: '1.5px solid', borderRadius: 999, padding: '3px 11px', fontSize: 11.5, fontWeight: 700,
            borderColor: soloPendientes ? '#c2780a' : 'var(--line,#dde4ec)',
            background: soloPendientes ? 'rgba(194,120,10,.08)' : 'transparent', color: '#c2780a' }}>
          Solo sin informe {informes.sin ? intFmt(informes.sin) : ''}
        </button>
      </div>
      <p className="muted" style={{ fontSize: 12, margin: '6px 0 12px' }}>
        Periodo: <strong>{etiquetaRango}</strong> · el rango se aplica sobre la fecha en que se realizó la visita.
      </p>

      {error ? (
        <CajaError mensaje={error} onReintentar={cargar} />
      ) : loading ? (
        <Cargando texto="Revisando la agenda de visitas…" />
      ) : (
        <>
          <section className="kpi-grid">
            <Kpi title="Visitas realizadas" value={intFmt(informes.realizadas.length)} detail={etiquetaRango} />
            <Kpi title="Con informe adjunto" value={intFmt(informes.con)} detail="Tienen archivo registrado" tone="success" />
            <Kpi title="Sin informe" value={intFmt(informes.sin)} detail="Trabajo hecho, papel pendiente" tone={informes.sin ? 'warning' : 'neutral'} />
          </section>

          <div style={{ marginTop: 12 }}>
            {filas.length === 0 ? (
              <Vacio
                titulo={soloPendientes ? 'Sin informes pendientes en el periodo' : 'No hay visitas realizadas en este periodo'}
                texto={soloPendientes
                  ? 'Todas las visitas realizadas del rango tienen su informe registrado.'
                  : 'Se cuentan los mantenimientos con fecha de realización dentro del rango. Prueba a ampliar el periodo.'}
              />
            ) : (
              <TablaScroll>
                <table className="std-table" style={{ minWidth: 860 }}>
                  <thead>
                    <tr>
                      <th>Realizado</th><th>Tipo</th><th>Descripción</th><th>Sede</th><th>Sistema</th><th>Técnico</th><th>Informe</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filas.map((m, i) => (
                      <tr key={m.id ?? i}>
                        <td style={num}>{fecha(m.realizado_at)}</td>
                        <td><Chip color={m.tipo === 'correctivo' ? '#6d34b8' : MARCA_AZUL}>{m.tipo || 'sin tipo'}</Chip></td>
                        <td style={{ maxWidth: 300 }}>{m.descripcion || <span className="muted">Sin descripción</span>}</td>
                        <td>{m.sede || <span className="muted">—</span>}</td>
                        <td>{m.sistema || <span className="muted">—</span>}</td>
                        <td>{m.tecnico || <span className="muted">—</span>}</td>
                        <td>
                          {m.informe_ruta
                            ? <span title={m.informe_ruta}><Chip color={MARCA_VERDE}>Adjunto</Chip></span>
                            : <Chip color="#e0a109">Pendiente</Chip>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </TablaScroll>
            )}
          </div>

          <NotaFuente>
            «Adjunto» significa que la visita tiene su archivo de informe registrado —la ruta se ve
            al pasar el cursor—, pero no hay descarga desde aquí: el sistema aún no publica el
            archivo para bajarlo. Se listan hasta 300 visitas por consulta.
          </NotaFuente>
        </>
      )}
    </section>
  );
}

export default InnomaxMantenimientosView;
