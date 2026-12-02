// ═══════════════════════════════════════════════════════════════════════════
// PESTAÑA «BOT» (Tienda → WhatsApp · Import King)
//
// Dos piezas en una pantalla:
//   · La configuración del bot de ventas: el interruptor general, los datos del
//     negocio (cuentas, preventa, consolidado, remate, pausa) y lo que le falta
//     a cada modalidad. El bot NUNCA saca precios, cuentas ni fechas del modelo
//     de IA: salen de aquí, y lo que no esté configurado lo deriva al asesor.
//   · El simulador: un chat de ensayo contra el motor. «Simular» no envía nada a
//     nadie, no encola y no deja trazas ni conversaciones (garantía del motor,
//     que recibe simular=true); aquí solo se pinta lo que devuelve.
//
//   · El modo menú (BotMenuFijo.jsx): el menú que diseña el dueño; encendido, el
//     bot solo responde a sus números. Va arriba y a todo el ancho.
//
//   · Los guiones (BotGuiones.jsx): conversaciones armadas por el dueño con
//     texto, fotos y videos; «Evidencia» es la opción 6 del menú del bot.
//
//   · El aprendizaje (BotAprendizaje.jsx): lo que el bot no entendió, analizado con
//     Gemini, para que el dueño apruebe qué aprende. Interruptor `ia.aprendizaje`.
//
// API: GET/PUT /botica/whatsapp/bot · POST /botica/whatsapp/bot/simular · /botica/whatsapp/bot/guiones…
// ═══════════════════════════════════════════════════════════════════════════

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { apiFetch, asArray, Badge, Button, Field } from '../core/shared.jsx';
import BotGuiones, { MedioVista } from './BotGuiones.jsx';
import BotAprendizaje from './BotAprendizaje.jsx';
import BotConocimiento from './BotConocimiento.jsx';
import BotMenuFijo from './BotMenuFijo.jsx';

/** Interruptor del sistema (mismo patrón que Ajustes de WhatsApp). */
export function Interruptor({ on, onChange, titulo, children, disabled }) {
  return (
    <label className={`wv-ajuste${disabled ? ' off' : ''}`}>
      <input type="checkbox" checked={!!on} onChange={(e) => onChange(e.target.checked)} disabled={disabled} />
      <span className="wv-switch" aria-hidden="true" />
      <span><b>{titulo}</b><small className="muted">{children}</small></span>
    </label>
  );
}

const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

const CUENTA = [
  { k: 'banco', label: 'Banco', ph: 'BCP' },
  { k: 'titular', label: 'Titular', ph: 'Persona natural a la que se paga' },
  { k: 'cuenta', label: 'N.º de cuenta', mode: 'numeric' },
  { k: 'cci', label: 'CCI', mode: 'numeric' },
  { k: 'yape', label: 'Yape', mode: 'tel', ph: '9 dígitos' },
  { k: 'plin', label: 'Plin', mode: 'tel', ph: '9 dígitos' },
];

/**
 * Secciones de la pantalla. `modalidad` enlaza con `faltantes` del API; `cierre`
 * es el interruptor que enciende la modalidad (apagada no se le exige nada).
 */
const SECCIONES = [
  {
    id: 'negocio', titulo: 'Negocio', modalidad: 'stock',
    resumen: 'Nombre, tienda web, recojo y reglas de volumen',
    campos: [
      { k: 'nombre', label: 'Nombre del negocio' },
      { k: 'tienda_url', label: 'Tienda web (https://…)', tipo: 'url', hint: 'Los pedidos se arman ahí; el bot manda este enlace.' },
      { k: 'direccion_recojo', label: 'Dirección de recojo' },
      { k: 'horario', label: 'Horario de atención', ph: 'Lun a sáb, 10:00 a 19:00' },
      { k: 'grupo_link', label: 'Enlace del grupo (https://…)', tipo: 'url', hint: 'Para invitar al grupo de ofertas.' },
      { k: 'minimo_mayorista', label: 'Mínimo mayorista (unidades)', tipo: 'number', hint: '0 = sin definir: el bot no cita ninguna cifra.' },
      { k: 'descuento_desde', label: 'Descuento desde S/', tipo: 'number', hint: 'Única regla de descuento confirmada: compras desde este monto.' },
    ],
  },
  { id: 'pagos', titulo: 'Pagos', modalidad: 'pagos', resumen: 'La cuenta que el bot da para pagar', cuenta: true },
  {
    id: 'preventa', titulo: 'Preventa', modalidad: 'preventa', interruptor: 'abierta',
    titulo_sw: 'Preventa abierta', ayuda_sw: 'Apagada, el bot no ofrece preventa.',
    resumen: 'Campaña, separación y fechas',
    campos: [
      { k: 'campana', label: 'Campaña', ph: 'Preventa Hawas' },
      { k: 'llegada', label: 'Llegada estimada', ph: 'Diciembre' },
      { k: 'porcentaje', label: '% de separación', tipo: 'number', max: 100, hint: 'Si no paga el saldo a tiempo, pierde su separación: el bot lo dice antes de cobrar.' },
      { k: 'fecha_pago_total', label: 'Fecha de pago total', ph: '30 de noviembre' },
      { k: 'fecha_cierre', label: 'Fecha de cierre', ph: '15 de noviembre' },
    ],
    cuenta: true, otraCuenta: true,
  },
  {
    id: 'consolidado', titulo: 'Consolidado', modalidad: 'consolidado', interruptor: 'abierto',
    titulo_sw: 'Consolidado abierto', ayuda_sw: 'Apagado, el bot no ofrece el consolidado.',
    resumen: 'Proveedor, cierre, recargo y DNI',
    campos: [
      { k: 'proveedor', label: 'Proveedor', ph: 'ZIMAX' },
      { k: 'cierre', label: 'Cierre', ph: 'Domingo 12:00 m.' },
      { k: 'catalogo_url', label: 'Catálogo del proveedor (https://…)', tipo: 'url' },
      { k: 'recargo_usd', label: 'Recargo US$ por perfume', mode: 'decimal', ph: '10.30', hint: 'Se suma al precio del catálogo, en dólares.' },
      { k: 'unidades_por_dni', label: 'Unidades por DNI', tipo: 'number', hint: 'Aduana: 1 DNI por cada tantas unidades.' },
    ],
    cuenta: true, otraCuenta: true,
  },
  {
    id: 'remate', titulo: 'Remate', modalidad: 'remate', interruptor: 'activo',
    titulo_sw: 'Remate activo', ayuda_sw: 'Apagado, el bot no habla de remates.',
    resumen: 'Lotes con precio bajo',
    campos: [{ k: 'texto', label: 'Texto del remate', tipo: 'textarea', hint: 'Tal como lo dirá el bot: lotes, precios y cómo apartar.' }],
  },
  {
    id: 'pausa', titulo: 'Pausa de viernes a sábado', interruptor: 'activa',
    titulo_sw: 'Pausa activa', ayuda_sw: 'Durante la pausa no hay envíos ni atención automática (hora de Lima).',
    resumen: 'Sin envíos ni atención en esa franja',
    campos: [
      { k: 'desde_dia', label: 'Desde (día)', tipo: 'dia' },
      { k: 'desde_hora', label: 'Desde (hora)', tipo: 'time' },
      { k: 'hasta_dia', label: 'Hasta (día)', tipo: 'dia' },
      { k: 'hasta_hora', label: 'Hasta (hora)', tipo: 'time' },
      { k: 'mensaje', label: 'Mensaje durante la pausa', tipo: 'textarea', ancho: true, hint: 'Opcional. Vacío = el bot usa su texto estándar.' },
    ],
  },
  {
    id: 'ia', titulo: 'IA', interruptor: 'activa',
    titulo_sw: 'Usar IA para entender mensajes libres', ayuda_sw: 'Si se apaga, lo que el bot no entiende pasa al asesor.',
    resumen: 'Qué hace con lo que no entiende',
    campos: [
      // 20-10: el agente con herramientas (Bot\Agente, ficha resources/bot/agente.md). «Sombra» corre y deja traza, pero responde el motor de siempre.
      { k: 'agente', label: 'Agente con herramientas (Gemini)', tipo: 'select', opciones: [[false, 'Apagado'], ['sombra', 'Sombra (solo traza)'], [true, 'Encendido']],
        hint: 'Entiende lo que escriben como sea y actúa con herramientas del catálogo. Primero en sombra: la traza bot.agente muestra qué habría contestado.' },
      // 21-10: el aprendizaje manda a Gemini los mensajes que el bot no entendió, ya sin datos personales (ver docs/APRENDIZAJE_BOT.md).
      { k: 'aprendizaje', label: 'Aprendizaje (Gemini)', tipo: 'interruptor',
        hint: 'De noche revisa lo que el bot no entendió y propone qué aprender. Manda a Gemini los mensajes sin celulares, DNI, cuentas, correos ni nombres; nunca imágenes. Lo ves y apruebas en «Aprendizaje».' },
    ],
  },
  {
    id: 'derivacion', titulo: 'Derivación', interruptor: 'avisar',
    titulo_sw: 'Avisar al validador', ayuda_sw: 'Cuando el bot pasa una conversación a una persona, le escribe al validador.',
    resumen: 'Cuando pasa a un asesor',
  },
];

const FALTA_ETQ = {
  titular: 'titular', cuenta_o_yape: 'una cuenta, CCI, Yape o Plin', tienda_url: 'enlace de la tienda',
  campana: 'campaña', llegada: 'llegada', porcentaje: '% de separación', fecha_pago_total: 'fecha de pago total',
  fecha_cierre: 'fecha de cierre', proveedor: 'proveedor', cierre: 'cierre', catalogo_url: 'enlace del catálogo',
  recargo_usd: 'recargo US$', unidades_por_dni: 'unidades por DNI', texto: 'texto del remate',
};
const MODALIDAD_ETQ = { pagos: 'pagos', stock: 'la tienda', preventa: 'preventa', consolidado: 'el consolidado', remate: 'remates' };
const APAGADA = new Set(['abierta', 'abierto', 'activo']); // «modalidad apagada» no es un dato que falte

const norm = (o) => JSON.stringify(Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, String(v ?? '')])));
const clonar = (o) => JSON.parse(JSON.stringify(o));
const telefono = (n) => { const d = String(n || '').replace(/\D/g, ''); return d.length === 11 && d.startsWith('51') ? d.slice(2).replace(/(\d{3})(\d{3})(\d{3})/, '$1 $2 $3') : d; };
const lista = (xs) => xs.map((x) => FALTA_ETQ[x] || x).join(', ');

export default function BotKingTab({ aviso, dialog }) {
  const [d, setD] = useState(null);                 // lo guardado en el servidor
  const [borrador, setBorrador] = useState({});     // lo que se está editando, por sección
  const [abiertas, setAbiertas] = useState({});
  const [guardando, setGuardando] = useState('');   // id de sección o 'maestro'
  const [error, setError] = useState('');

  const aplicar = useCallback((r, soloSecciones) => {
    setD(r);
    setBorrador((b) => {
      const sig = { ...b };
      for (const s of SECCIONES) if (!soloSecciones || soloSecciones.includes(s.id) || !sig[s.id]) sig[s.id] = clonar(r.config[s.id] || {});
      return sig;
    });
  }, []);

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const r = await apiFetch('/botica/whatsapp/bot', { requireNetwork: true });
        if (!vivo) return;
        aplicar(r);
        // Se abren solas las secciones a las que les falta algo.
        const ab = {};
        for (const s of SECCIONES) if (s.modalidad && faltasDe(r, s).length) ab[s.id] = true;
        setAbiertas(ab);
      } catch (e) { if (vivo) setError(e.message || 'No se pudo leer la configuración del bot.'); }
    })();
    return () => { vivo = false; };
  }, [aplicar]);

  const maestro = async (activo, confirmar = false) => {
    setGuardando('maestro');
    try {
      const r = await apiFetch('/botica/whatsapp/bot', { method: 'PUT', body: { activo, ...(confirmar ? { confirmar: true } : {}) } });
      aplicar(r, []);
      aviso(activo ? 'El bot quedó encendido.' : 'El bot quedó apagado.', 'success');
      if (activo && r.aviso) aviso(r.aviso, 'warning');
    } catch (e) {
      if (e?.status === 409 || /TODOS los clientes/.test(e.message || '')) {
        setGuardando('');
        const ok = await dialog.confirm({ title: '¿Encender el bot sin piloto?', text: e.message, danger: true, confirmText: 'Encender para todos' });
        if (ok) maestro(activo, true);
        return;
      }
      aviso(e.message || 'No se pudo cambiar el bot.', 'danger');
    } finally { setGuardando(''); }
  };

  const guardar = async (s) => {
    setGuardando(s.id);
    try {
      const r = await apiFetch('/botica/whatsapp/bot', { method: 'PUT', body: { config: { [s.id]: borrador[s.id] } } });
      aplicar(r, [s.id]);
      aviso(`${s.titulo}: guardado.`, 'success');
    } catch (e) { aviso(e.message || 'No se pudo guardar.', 'danger'); }
    finally { setGuardando(''); }
  };

  // «Aprendizaje (Gemini)»: se guarda aparte del resto de la sección IA para que el interruptor de la tarjeta Aprendizaje responda al instante.
  const cambiarAprendizaje = async (on) => {
    try {
      const r = await apiFetch('/botica/whatsapp/bot', { method: 'PUT', body: { config: { ia: { aprendizaje: !!on } } } });
      setD(r);
      setBorrador((b) => ({ ...b, ia: { ...(b.ia || {}), aprendizaje: !!r.config?.ia?.aprendizaje } }));
      aviso(r.config?.ia?.aprendizaje ? 'Aprendizaje encendido: esta noche revisa lo que el bot no entendió.' : 'Aprendizaje apagado: no se manda nada a Gemini.', 'success');
      return !!r.config?.ia?.aprendizaje === !!on;
    } catch (e) {
      aviso(e.message || 'No se pudo cambiar el aprendizaje.', 'danger');
      return false;
    }
  };

  // Abre la sección de la configuración que falta cargar (p. ej. Pagos) y la muestra.
  const irA = (id) => {
    setAbiertas((a) => ({ ...a, [id]: true }));
    setTimeout(() => document.getElementById(`bk-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80);
  };

  if (error) return <div className="wv-panel"><p className="muted">{error}</p></div>;
  if (!d) return <p className="muted">Cargando…</p>;

  const piloto = asArray(d.piloto);
  const pendientes = ['pagos', 'stock', 'preventa', 'consolidado', 'remate']
    .map((m) => [m, asArray(d.faltantes?.[m]).filter((x) => !APAGADA.has(x))])
    .filter(([, f]) => f.length);

  return (
    <div className="bk">
      <section className="bk-maestro wv-panel" aria-label="Estado del bot">
        <Interruptor on={d.activo} disabled={guardando === 'maestro'} onChange={maestro} titulo="El bot responde">
          {d.activo ? 'Atiende a los clientes que escriben, con los datos de abajo.' : 'Apagado: los clientes solo los atiende una persona.'}
        </Interruptor>
        <ul className="bk-estado">
          <li><span className={`wv-punto ${d.canal ? 'on' : 'off'}`} />{d.canal ? 'Canal de WhatsApp encendido: el sistema puede enviar.' : 'Canal de WhatsApp apagado: el bot no puede enviar nada hasta que lo enciendas en Ajustes.'}</li>
          <li>
            <span className={`wv-punto ${piloto.length ? 'on' : 'off'}`} />
            {piloto.length
              ? `Piloto activo: lo automático solo sale a ${piloto.map(telefono).join(', ')}.`
              : 'Sin piloto: el bot le responderá a todos los clientes que escriban (se define en Ajustes).'}
          </li>
          {d.motor === false && <li><span className="wv-punto off" />El motor del bot aún no está instalado en esta instalación: el simulador solo muestra un aviso.</li>}
          {pendientes.map(([m, f]) => (
            <li key={m} className="bk-falta-linea"><span className="wv-punto off" />{`Faltan datos para responder de ${MODALIDAD_ETQ[m]}: ${lista(f)}.`}</li>
          ))}
        </ul>
        {d.aviso && <p className="wv-nota">{d.aviso}</p>}
      </section>

      <BotMenuFijo aviso={aviso} dialog={dialog} Interruptor={Interruptor} />

      <div className="bk-cuerpo">
        <div className="bk-secciones">
          {SECCIONES.map((s) => (
            <Seccion key={s.id} s={s} d={d} valor={borrador[s.id] || {}} abierta={!!abiertas[s.id]}
              guardando={guardando === s.id}
              onToggle={() => setAbiertas((a) => ({ ...a, [s.id]: !a[s.id] }))}
              onCambio={(k, v) => setBorrador((b) => ({ ...b, [s.id]: { ...b[s.id], [k]: v } }))}
              onGuardar={() => guardar(s)} />
          ))}
          <BotConocimiento aviso={aviso} dialog={dialog} Interruptor={Interruptor} abierta={!!abiertas.conocimiento} onToggle={() => setAbiertas(a => ({ ...a, conocimiento: !a.conocimiento }))}
            config={d.config?.ia} onConfig={async cambios => { const r = await apiFetch('/botica/whatsapp/bot', { method: 'PUT', body: { config: { ia: cambios } } }); setD(r); setBorrador(b => ({ ...b, ia: { ...b.ia, ...cambios } })); return r; }} />
          <BotGuiones aviso={aviso} dialog={dialog} Interruptor={Interruptor} abierta={!!abiertas.guiones} onToggle={() => setAbiertas((a) => ({ ...a, guiones: !a.guiones }))} />
          <BotAprendizaje aviso={aviso} dialog={dialog} Interruptor={Interruptor} abierta={!!abiertas.aprendizaje} onToggle={() => setAbiertas((a) => ({ ...a, aprendizaje: !a.aprendizaje }))}
            encendido={!!d.config?.ia?.aprendizaje} onEncender={cambiarAprendizaje} onIrA={irA} />
        </div>
        <Simulador aviso={aviso} />
      </div>
    </div>
  );
}

function faltasDe(d, s) {
  if (!s.modalidad) return [];
  // Una modalidad apagada no «falta»: simplemente no se ofrece.
  return asArray(d.faltantes?.[s.modalidad]).filter((x) => !APAGADA.has(x));
}

// ── Tarjeta de una sección ──────────────────────────────────────────────────
function Seccion({ s, d, valor, abierta, guardando, onToggle, onCambio, onGuardar }) {
  const guardado = d.config[s.id] || {};
  const sucio = norm(valor) !== norm(guardado);
  const faltas = faltasDe(d, s);
  const encendida = s.interruptor ? !!guardado[s.interruptor] : true;
  const idCuerpo = `bk-${s.id}`;

  return (
    <article className={`bk-card${abierta ? ' abierta' : ''}`}>
      <button type="button" className="bk-card-cab" aria-expanded={abierta} aria-controls={idCuerpo} onClick={onToggle}>
        <span className="bk-flecha" aria-hidden="true" />
        <span className="bk-card-titulo">
          <b>{s.titulo}</b>
          <small className="muted">{s.resumen}</small>
        </span>
        <span className="bk-card-marcas">
          {s.interruptor && <Badge type={encendida ? 'success' : 'neutral'}>{encendida ? 'Activa' : 'Apagada'}</Badge>}
          {faltas.length > 0 && <span title={`Falta: ${lista(faltas)}`}><Badge type="warning">Falta</Badge></span>}
          {sucio && <Badge type="info">Sin guardar</Badge>}
        </span>
      </button>

      {abierta && (
        <div className="bk-card-cuerpo" id={idCuerpo}>
          {s.interruptor && (
            <Interruptor on={valor[s.interruptor]} onChange={(v) => onCambio(s.interruptor, v)} titulo={s.titulo_sw}>{s.ayuda_sw}</Interruptor>
          )}
          {faltas.length > 0 && <p className="bk-falta">{`Falta: ${lista(faltas)}.`}</p>}

          {s.campos && (
            <div className="bk-campos">
              {s.campos.map((c) => <Campo key={c.k} c={c} valor={valor[c.k]} onChange={(v) => onCambio(c.k, v)} />)}
            </div>
          )}

          {s.cuenta && s.otraCuenta && (
            <Interruptor on={valor.cuenta_distinta} onChange={(v) => onCambio('cuenta_distinta', v)} titulo="Usa otra cuenta">
              Apagado, esta modalidad cobra en la cuenta de Pagos.
            </Interruptor>
          )}
          {s.cuenta && (!s.otraCuenta || valor.cuenta_distinta) && (
            <fieldset className="bk-cuenta">
              <legend>{s.otraCuenta ? `Cuenta propia de ${s.titulo.toLowerCase()}` : 'Cuenta de pago'}</legend>
              <div className="bk-campos">
                {CUENTA.map((c) => <Campo key={c.k} c={c} valor={valor[c.k]} onChange={(v) => onCambio(c.k, v)} />)}
              </div>
            </fieldset>
          )}

          <div className="bk-card-pie">
            <span className="muted">{sucio ? 'Hay cambios sin guardar.' : 'Todo guardado.'}</span>
            <Button variant="primary" onClick={onGuardar} disabled={!sucio || guardando}>{guardando ? 'Guardando…' : 'Guardar'}</Button>
          </div>
        </div>
      )}
    </article>
  );
}

function Campo({ c, valor, onChange }) {
  const v = valor ?? '';
  let input;
  if (c.tipo === 'interruptor') return <div className="bk-ancho"><Interruptor on={!!valor} onChange={onChange} titulo={c.label}>{c.hint}</Interruptor></div>;
  if (c.tipo === 'textarea') {
    input = <textarea rows={3} value={v} onChange={(e) => onChange(e.target.value)} maxLength={1500} />;
  } else if (c.tipo === 'dia') {
    input = <select value={Number(v)} onChange={(e) => onChange(Number(e.target.value))}>{DIAS.map((n, i) => <option key={n} value={i}>{n}</option>)}</select>;
  } else if (c.tipo === 'time') {
    input = <input type="time" value={v} onChange={(e) => onChange(e.target.value)} />;
  } else if (c.tipo === 'select') {
    // Opciones [valor, etiqueta]; el valor viaja como texto y se devuelve con su tipo original (booleano o cadena).
    const actual = c.opciones.find(([val]) => String(val) === String(v ?? false)) || c.opciones[0];
    input = <select value={String(actual[0])} onChange={(e) => onChange((c.opciones.find(([val]) => String(val) === e.target.value) || c.opciones[0])[0])}>{c.opciones.map(([val, etq]) => <option key={String(val)} value={String(val)}>{etq}</option>)}</select>;
  } else if (c.tipo === 'number') {
    input = <input type="number" min={0} max={c.max} inputMode="numeric" value={v} onChange={(e) => onChange(e.target.value === '' ? '' : Number(e.target.value))} />;
  } else {
    input = <input type={c.tipo === 'url' ? 'url' : 'text'} inputMode={c.mode} value={v} placeholder={c.ph} maxLength={c.tipo === 'url' ? 300 : 200} onChange={(e) => onChange(e.target.value)} />;
  }
  return <Field label={c.label} hint={c.hint} className={c.ancho || c.tipo === 'textarea' ? 'bk-ancho' : ''}>{input}</Field>;
}

// ── Simulador ───────────────────────────────────────────────────────────────
const ATAJOS = ['Hola', '¿Tienes khamra?', 'Preventa', 'Consolidado', 'OV01-000045', 'Quiero un descuento'];

/**
 * Las filas de una respuesta interactiva. El motor puede describir la lista de
 * varias maneras (secciones con filas, opciones, botones): se busca cualquier
 * arreglo de objetos con un id y un título, sin depender del nombre exacto.
 */
export function filasDe(interactivo) {
  const filas = [];
  const visto = new Set();
  const recorre = (n) => {
    if (!n || typeof n !== 'object' || visto.has(n)) return;
    visto.add(n);
    if (Array.isArray(n)) { n.forEach(recorre); return; }
    const id = n.id ?? n.rowId ?? n.row_id ?? n.codigo ?? n.value;
    const titulo = n.titulo ?? n.title ?? n.label ?? n.text ?? n.texto ?? n.displayText;
    if (id != null && titulo != null && typeof id !== 'object' && typeof titulo !== 'object') {
      filas.push({ id: String(id), titulo: String(titulo), descripcion: n.descripcion ?? n.description ?? n.desc ?? '' });
      return;
    }
    Object.values(n).forEach(recorre);
  };
  recorre(interactivo);
  return filas;
}

function Simulador({ aviso }) {
  const [mensajes, setMensajes] = useState([]);   // {rol:'cliente'|'bot', texto, interactivo?, info?, stub?}
  const [sesion, setSesion] = useState({});
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const cajaRef = useRef(null);
  const idRef = useRef(0);
  const sesionRef = useRef({});
  sesionRef.current = sesion;

  useEffect(() => { const el = cajaRef.current; if (el) el.scrollTop = el.scrollHeight; }, [mensajes, enviando]);

  const enviar = async (t) => {
    const msj = String(t ?? texto).trim();
    if (!msj || enviando) return;
    setTexto('');
    setMensajes((m) => [...m, { id: ++idRef.current, rol: 'cliente', texto: msj }]);
    setEnviando(true);
    try {
      const r = await apiFetch('/botica/whatsapp/bot/simular', { method: 'POST', body: { texto: msj, tipo: 'texto', sesion: sesionRef.current } });
      const resp = asArray(r.respuestas).map((x) => (typeof x === 'string' ? { texto: x } : { texto: x?.texto ?? '', interactivo: x?.interactivo }));
      const info = { intencion: r.intencion, regla: r.regla, plantilla: r.plantilla, modelo: r.modelo, derivar: !!r.derivar, motivo: r.motivo_derivacion, pasos: asArray(r.pasos) };
      setSesion(r.sesion && typeof r.sesion === 'object' ? r.sesion : {});
      setMensajes((m) => [...m, ...(resp.length ? resp : [{ texto: '(el bot no respondió nada)' }]).map((x, i, a) => ({
        id: ++idRef.current, rol: 'bot', texto: x.texto, interactivo: x.interactivo, stub: !!r.stub, info: i === a.length - 1 ? info : null,
      }))]);
    } catch (e) {
      aviso(e.message || 'No se pudo simular.', 'danger');
    } finally { setEnviando(false); }
  };

  const reiniciar = () => { setMensajes([]); setSesion({}); setTexto(''); };

  return (
    <aside className="bk-sim" aria-label="Simulador del bot">
      <header className="bk-sim-cab">
        <div>
          <b>Simulador: no envía nada a nadie</b>
          <small className="muted">Ensayo con la configuración guardada; no deja rastro en las conversaciones.</small>
        </div>
        <Button size="sm" onClick={reiniciar} disabled={!mensajes.length && !Object.keys(sesion).length}>Reiniciar</Button>
      </header>

      <div className="bk-atajos">
        {ATAJOS.map((a) => <button key={a} type="button" className="wv-chip" onClick={() => enviar(a)} disabled={enviando}>{a}</button>)}
      </div>

      <div className="bk-chat" ref={cajaRef} role="log" aria-live="polite">
        {mensajes.length === 0 && <p className="muted bk-chat-vacio">Escribe como si fueras un cliente, o toca un atajo.</p>}
        {mensajes.map((m) => (
          <div key={m.id} className={`bk-fila ${m.rol}`}>
            <div className={`bk-burbuja ${m.rol}${m.stub ? ' stub' : ''}`}>
              {m.interactivo?.medio?.ruta && <MedioVista clave={m.interactivo.medio.guion || 'evidencia'} imagen={m.interactivo.medio} tipo={m.interactivo.medio.tipo} />}
              <span className="bk-texto">{m.texto}</span>
              {m.interactivo && <Filas interactivo={m.interactivo} onElige={enviar} deshabilitado={enviando} />}
            </div>
            {m.info && <Decision info={m.info} />}
          </div>
        ))}
        {enviando && <div className="bk-fila bot"><div className="bk-burbuja bot"><span className="muted">Escribiendo…</span></div></div>}
      </div>

      <form className="bk-entrada" onSubmit={(e) => { e.preventDefault(); enviar(); }}>
        <input value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Escribe un mensaje de cliente…" aria-label="Mensaje de prueba" maxLength={1000} />
        <Button variant="primary" type="submit" disabled={enviando || !texto.trim()}>Enviar</Button>
      </form>
    </aside>
  );
}

function Filas({ interactivo, onElige, deshabilitado }) {
  const filas = useMemo(() => filasDe(interactivo), [interactivo]);
  if (!filas.length) return null;
  return (
    <ul className="bk-filas">
      {filas.map((f) => (
        <li key={f.id}>
          <button type="button" className="bk-fila-op" disabled={deshabilitado} onClick={() => onElige(f.id)} title={`Envía «${f.id}»`}>
            <b>{f.titulo}</b>
            {f.descripcion ? <small className="muted">{f.descripcion}</small> : null}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Decision({ info }) {
  const filas = [
    ['Intención', info.intencion], ['Regla', info.regla], ['Plantilla', info.plantilla], ['Modelo', info.modelo],
    ['Deriva a un asesor', info.derivar ? `Sí${info.motivo ? `: ${info.motivo}` : ''}` : 'No'],
  ].filter(([, v]) => v);
  return (
    <details className="bk-decision">
      <summary>Cómo decidió</summary>
      <dl>
        {filas.map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd>{String(v)}</dd></React.Fragment>)}
      </dl>
      {info.pasos.length > 0 && (
        <ol className="bk-pasos">
          {info.pasos.map((p, i) => <li key={i}>{typeof p === 'string' ? p : (p?.resumen ? `${p.paso ? `${p.paso}: ` : ''}${p.resumen}` : JSON.stringify(p))}</li>)}
        </ol>
      )}
    </details>
  );
}
