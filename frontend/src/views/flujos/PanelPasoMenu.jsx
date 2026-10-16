import React from 'react';
import * as Shared from '../../core/shared.jsx';
import { CONSULTAS, MENU_MAX_OPCIONES, idOpcionMenuLibre, textoMenuNumerado } from './flujoMenuEsquema.js';

/* Panel del constructor para los pasos de los menús por flujo: «menú
 * numerado» y «consulta al sistema». Y, en botones y listas que ya lo usan,
 * el destino del texto libre («defecto»). Lo pinta PanelPaso de
 * FlujosBuilder; `Destino` es su selector de paso. */

export function PanelPasoMenu({ paso, claves, onCambio, Destino }) {
  if (paso.tipo === 'consulta') {
    const conocida = CONSULTAS.some(([id]) => id === paso.accion);
    return (
      <>
        <Shared.Field label="Qué consulta" hint="La resuelve el sistema con la misma función del menú clásico.">
          <select value={paso.accion || ''} onChange={e => onCambio({ accion: e.target.value })}>
            {!conocida && <option value={paso.accion || ''}>{paso.accion || '— elige —'}</option>}
            {CONSULTAS.map(([id, etiqueta]) => <option key={id} value={id}>{etiqueta}</option>)}
          </select>
        </Shared.Field>
        <Shared.Field label="Dato (opcional)" hint="Lo que se consulta; admite {{variables}}, p. ej. {{producto}}. Vacío: lo que el cliente escribió.">
          <input value={paso.dato || ''} onChange={e => onCambio({ dato: e.target.value })} placeholder="{{producto}}" />
        </Shared.Field>
        <Destino valor={paso.siguiente} claves={claves} propio={paso.clave} onCambio={(v) => onCambio({ siguiente: v })} etiqueta="Después ir a" />
      </>
    );
  }

  if (paso.tipo === 'botones' || paso.tipo === 'lista') {
    if (!paso.defecto) return null; // solo en los menús que ya lo traen
    return (
      <Destino valor={paso.defecto} claves={claves} propio={paso.clave} onCambio={(v) => onCambio({ defecto: v })}
        etiqueta="Si escribe otra cosa, ir a" />
    );
  }

  if (paso.tipo !== 'menu') return null;
  const ops = paso.opciones || [];
  const cambiarOpcion = (i, parche) => onCambio({ opciones: ops.map((o, j) => (j === i ? { ...o, ...parche } : o)) });
  const mover = (i, d) => {
    const j = i + d;
    if (j < 0 || j >= ops.length) return;
    const nuevas = [...ops];
    [nuevas[i], nuevas[j]] = [nuevas[j], nuevas[i]];
    onCambio({ opciones: nuevas });
  };
  return (
    <>
      <Shared.Field label="Encabezado"><textarea value={paso.texto || ''} onChange={e => onCambio({ texto: e.target.value })} rows={2} /></Shared.Field>
      <Shared.Field label="Icono (opcional)"><input value={paso.icono || ''} onChange={e => onCambio({ icono: e.target.value })} placeholder="🏪" maxLength={8} /></Shared.Field>
      <div className="wfl-sub">
        <b>Opciones ({ops.length} de {MENU_MAX_OPCIONES} máx.)</b>
        <span className="wa2-linea">El cliente responde con el número, con el texto de la opción o tocando un botón de un menú anterior.</span>
        {ops.map((o, i) => (
          <div key={i} className="wfl-fila">
            <input value={o.etiqueta} aria-label={`Texto opción ${i + 1}`} maxLength={60} onChange={e => cambiarOpcion(i, { etiqueta: e.target.value })} />
            <input value={o.id} aria-label={`Id opción ${i + 1}`} onChange={e => cambiarOpcion(i, { id: e.target.value })} />
            <select value={o.ir_a || ''} aria-label={`Destino opción ${i + 1}`} onChange={e => cambiarOpcion(i, { ir_a: e.target.value })}>
              <option value="">— destino —</option>
              {claves.filter(c => c !== paso.clave).map(c => <option key={c} value={c}>{c}</option>)}
            </select>
            <button type="button" className="wfl-x" aria-label={`Subir opción ${i + 1}`} disabled={i === 0} onClick={() => mover(i, -1)}>↑</button>
            {ops.length > 1 && (
              <button type="button" className="wfl-x" aria-label={`Quitar opción ${i + 1}`} onClick={() => onCambio({ opciones: ops.filter((_, j) => j !== i) })}>✕</button>
            )}
          </div>
        ))}
        {ops.length < MENU_MAX_OPCIONES && (
          <Shared.Button size="sm" onClick={() => onCambio({ opciones: [...ops, { id: idOpcionMenuLibre(ops), etiqueta: `Opción ${ops.length + 1}`, ir_a: '' }] })}>+ Opción</Shared.Button>
        )}
      </div>
      <Shared.Field label="Pie (opcional)" hint="Vacío: «Responde con el número de la opción.»">
        <textarea value={paso.pie || ''} onChange={e => onCambio({ pie: e.target.value })} rows={2} />
      </Shared.Field>
      <Destino valor={paso.defecto} claves={claves} propio={paso.clave} onCambio={(v) => onCambio({ defecto: v })}
        etiqueta="Si escribe otra cosa, ir a (opcional)" />
      <Shared.Field label="Así lo verá">
        <pre className="wa2-linea" style={{ whiteSpace: 'pre-wrap', margin: 0, font: 'inherit', background: 'var(--panel-2)', border: '1.5px solid var(--line)', borderRadius: 'var(--radius-sm)', padding: '8px 10px' }}>{textoMenuNumerado(paso)}</pre>
      </Shared.Field>
    </>
  );
}

export default PanelPasoMenu;
