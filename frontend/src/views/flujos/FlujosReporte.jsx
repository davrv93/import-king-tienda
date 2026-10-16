import React, { useCallback, useEffect, useState } from 'react';
import * as Shared from '../../core/shared.jsx';
import { runsDeFlujo, verFlujo, resultadosDeFlujo } from './flujosApi.js';

/* Reporte de ejecuciones de un flujo: quién pasó, dónde quedó y con qué
 * respuestas. Exporta a CSV para Excel. Solo lectura. */

const ESTADOS_RUN = ['', 'en_curso', 'completado', 'abandonado', 'derivado'];
const TONO_RUN = { en_curso: 'warning', completado: 'ok', abandonado: 'neutral', derivado: 'info' };

function filaCSV(valor) {
  const t = valor == null ? '' : String(valor);
  return /[",\n;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}

export function FlujosReporte({ flujo, onVolver, toast = () => {} }) {
  const [estado, setEstado] = useState('');
  const [runs, setRuns] = useState(null);
  const [def, setDef] = useState(null);
  const [resultados, setResultados] = useState(null); // del motor; null = sin ellos (se agrega aquí)
  const [error, setError] = useState('');
  const [cargando, setCargando] = useState(false);

  const cargar = useCallback(async () => {
    setCargando(true);
    setError('');
    try {
      const datos = await runsDeFlujo(flujo.id, estado);
      setRuns(Array.isArray(datos) ? datos : []);
    } catch (e) {
      setError(e.message || 'No se pudo cargar el reporte.');
      setRuns([]);
    } finally { setCargando(false); }
  }, [flujo.id, estado]);

  useEffect(() => { cargar(); }, [cargar]);

  // Los agregados salen del motor (todos los runs). Si el motor es anterior
  // a /resultados, se cae al cálculo local sobre los runs de la tabla.
  useEffect(() => {
    let vivo = true;
    resultadosDeFlujo(flujo.id)
      .then(r => { if (vivo && Array.isArray(r?.preguntas)) setResultados(r.preguntas); })
      .catch(() => { if (vivo) setResultados(null); });
    return () => { vivo = false; };
  }, [flujo.id, runs]);

  useEffect(() => {
    let vivo = true;
    verFlujo(flujo.id)
      .then(rec => {
        try {
          const d = typeof rec?.steps === 'string' ? JSON.parse(rec.steps) : rec?.steps;
          if (vivo && d && Array.isArray(d.pasos)) setDef(d);
        } catch { /* definición corrupta: sin agregados */ }
      })
      .catch(() => {});
    return () => { vivo = false; };
  }, [flujo.id]);

  const exportar = () => {
    if (!runs?.length) { toast('Nada que exportar.', 'warning'); return; }
    const filas = [['remitente', 'estado', 'paso_actual', 'inicio', 'actualizado', 'contexto']];
    for (const r of runs) {
      filas.push([
        filaCSV(r.remitente), filaCSV(r.estado), filaCSV(r.stepActual),
        filaCSV(r.createdAt), filaCSV(r.updatedAt), filaCSV(JSON.stringify(r.contexto ?? {})),
      ]);
    }
    const url = URL.createObjectURL(new Blob([filas.map(f => f.join(',')).join('\n')], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `flujo-${flujo.nombre || flujo.id}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  return (
    <section className="wa2-card" aria-label={`Reporte de ${flujo.nombre}`}>
      <header className="wa2-card-hd">
        <h3>Reporte: {flujo.nombre}</h3>
        <span className="sub">Cada fila es una conversación que entró al flujo.</span>
        <span className="sp" />
        <select value={estado} onChange={e => setEstado(e.target.value)} aria-label="Filtrar por estado">
          <option value="">Todos los estados</option>
          {ESTADOS_RUN.filter(Boolean).map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        <Shared.Button size="sm" onClick={exportar}>Exportar CSV</Shared.Button>
        <Shared.Button size="sm" onClick={onVolver}>← Volver</Shared.Button>
      </header>
      <div className="wa2-card-bd">
        {resultados
          ? <Resultados preguntas={resultados} />
          : def && runs && <Resultados preguntas={preguntasLocales(def, runs)} parcial />}
        {cargando && runs === null && <div className="wa2-vacio">Cargando…</div>}
        {error && <div className="wa2-note bad" role="alert">{error} <Shared.Button size="sm" onClick={cargar}>Reintentar</Shared.Button></div>}
        {runs && runs.length === 0 && !error && <div className="wa2-vacio">Nadie entró a este flujo todavía{estado ? ' en ese estado' : ''}.</div>}
        {runs && runs.length > 0 && (
          <table className="std-table wfl-tabla">
            <thead><tr><th>Remitente</th><th>Estado</th><th>Paso actual</th><th>Respuestas</th><th>Actualizado</th></tr></thead>
            <tbody>
              {runs.map(r => (
                <tr key={r.id}>
                  <td><code>{r.remitente}</code></td>
                  <td><Shared.Badge type={TONO_RUN[r.estado] || 'neutral'}>{r.estado}</Shared.Badge></td>
                  <td><code>{r.stepActual}</code></td>
                  <td className="wa2-linea">{Object.keys(r.contexto ?? {}).filter(k => !k.startsWith('reintento_')).length} variable(s)</td>
                  <td className="wa2-linea">{r.updatedAt}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}

export default FlujosReporte;

const TIPO_PREGUNTA = { encuesta: '🗳️ Encuesta', botones: '🔘 Botones', lista: '📋 Lista' };

/* Cálculo local (motor viejo, sin /resultados): misma forma que el motor,
 * sobre los runs que trajo la tabla. Cuenta opcion_<clave> de cada run. */
export function preguntasLocales(def, runs) {
  const opcionesDe = (p) => {
    if (p.tipo === 'encuesta') return (p.opciones || []).map(o => ({ id: o.id, etiqueta: o.etiqueta }));
    if (p.tipo === 'botones') return (p.botones || []).map(o => ({ id: o.id, etiqueta: o.etiqueta }));
    const out = [];
    for (const s of (p.secciones || [])) for (const f of (s.filas || [])) out.push({ id: f.id, etiqueta: f.titulo });
    return out;
  };
  return (def.pasos || []).filter(p => ['encuesta', 'botones', 'lista'].includes(p.tipo)).map(p => {
    const opciones = opcionesDe(p).map(o => {
      const suyos = runs.filter(r => r.contexto?.[`opcion_${p.clave}`] === o.id);
      return { ...o, votos: suyos.length, votantes: suyos.map(r => ({ remitente: r.remitente, at: r.updatedAt, estado: r.estado })) };
    });
    return {
      clave: p.clave, tipo: p.tipo, pregunta: p.texto,
      enviadas: runs.filter(r => r.contexto?.[`encuesta_${p.clave}`]).length,
      respuestas: opciones.reduce((a, o) => a + o.votos, 0),
      opciones,
    };
  });
}

/* Resultados por pregunta: una barra por opción (votos y %) y, desplegable,
 * quién votó qué. `parcial` avisa que se contó solo lo que trajo la tabla. */
function Resultados({ preguntas, parcial = false }) {
  if (!preguntas?.length) return null;
  return (
    <div className="wfl-sub" aria-label="Resultados de la encuesta">
      <b>Resultados</b>
      {parcial && <span className="wa2-linea">Contado sobre las conversaciones de la tabla (las 50 más recientes).</span>}
      {preguntas.map(p => {
        const total = p.respuestas || 0;
        return (
          <div key={p.clave} className="wfl-resultado">
            <div className="wfl-resultado-hd">
              <span className="wfl-vista-tipo">{TIPO_PREGUNTA[p.tipo] || p.tipo}</span>
              <b>{p.pregunta || p.clave}</b>
              <span className="wa2-linea">
                {total} {total === 1 ? 'respuesta' : 'respuestas'}
                {p.tipo === 'encuesta' && p.enviadas ? ` de ${p.enviadas} enviadas` : ''}
              </span>
            </div>
            <table className="std-table wfl-tabla">
              <tbody>
                {(p.opciones || []).map(o => {
                  const pct = total ? Math.round((o.votos / total) * 100) : 0;
                  return (
                    <tr key={o.id}>
                      <td>{o.etiqueta}</td>
                      <td className="wfl-num"><b>{o.votos}</b> ({pct} %)</td>
                      <td className="wfl-col-barra">
                        <div className="wfl-barra-fondo" role="img" aria-label={`${o.etiqueta}: ${pct} %`}>
                          <div className="wfl-barra-lleno" style={{ width: `${pct}%` }} />
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {total > 0 && (
              <details className="wfl-votantes">
                <summary>Ver quién votó</summary>
                <ul className="wfl-vista">
                  {(p.opciones || []).filter(o => o.votos > 0).map(o => (
                    <li key={o.id}><b>{o.etiqueta}</b>: {(o.votantes || []).map(v => v.remitente).join(', ')}
                      {o.votos > (o.votantes || []).length ? ` y ${o.votos - o.votantes.length} más` : ''}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        );
      })}
    </div>
  );
}
