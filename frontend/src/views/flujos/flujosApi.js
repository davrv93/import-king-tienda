// Llamadas al motor de flujos vía el proxy del pod (/api/avisos/flujos/*).
// Devuelven el `data` ya desempaquetado; los errores traen el texto del motor.

import { apiFetch } from '../../core/shared.jsx';

const BASE = '/avisos/flujos'; // apiFetch ya antepone /api

async function va(url, opciones) {
  const r = await apiFetch(url, opciones);
  return r?.data ?? r;
}

export function listarFlujos() { return va(BASE); }

export function crearFlujo({ nombre, descripcion, entrada, def }) {
  return va(BASE, { method: 'POST', body: JSON.stringify({ nombre, descripcion, entrada, def }) });
}

export function verFlujo(id) { return va(`${BASE}/${id}`); }

export function actualizarFlujo(id, { nombre, descripcion, entrada, def }) {
  return va(`${BASE}/${id}`, { method: 'PUT', body: JSON.stringify({ nombre, descripcion, entrada, def }) });
}

export function eliminarFlujo(id) {
  return apiFetch(`${BASE}/${id}`, { method: 'DELETE' });
}

export function activarFlujo(id) { return va(`${BASE}/${id}/activar`, { method: 'POST' }); }

export function pausarFlujo(id) { return va(`${BASE}/${id}/pausar`, { method: 'POST' }); }

export function probarDef(def) {
  return va(`${BASE}/probar`, { method: 'POST', body: JSON.stringify(def) });
}

export function probarFlujo(id) { return va(`${BASE}/${id}/probar`, { method: 'POST' }); }

export function enviarFlujo(id, remitentes) {
  return va(`${BASE}/${id}/enviar`, { method: 'POST', body: JSON.stringify({ remitentes }) });
}

// Votos por opción y votantes de cada encuesta/botones/lista, agregados en el
// motor sobre todos los runs (no solo los 50 que trae runsDeFlujo).
export function resultadosDeFlujo(id) { return va(`${BASE}/${id}/resultados`); }

export function runsDeFlujo(id, estado = '') {
  return va(`${BASE}/${id}/runs${estado ? `?estado=${estado}` : ''}`);
}

export function descargarJSON(nombre, valor) {
  const texto = JSON.stringify(valor, null, 2);
  const url = URL.createObjectURL(new Blob([texto], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `${nombre || 'flujo'}.flujo.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function leerJSONArchivo(archivo) {
  return new Promise((resolve, reject) => {
    const lector = new FileReader();
    lector.onload = () => {
      try { resolve(JSON.parse(String(lector.result))); }
      catch { reject(new Error('El archivo no es un JSON válido.')); }
    };
    lector.onerror = () => reject(new Error('No se pudo leer el archivo.'));
    lector.readAsText(archivo);
  });
}
