// ═══════════════════════════════════════════════════════════════════════════
// Trazas del canal de WhatsApp (backend: App\Support\Botica\Traza).
//
// Una línea por decisión: qué entró, qué etapa cambió y por qué, a qué orden
// fue un voucher y con qué regla, qué captura no sumó por duplicada, quién
// tomó la conversación. Se usa en el chat de un prospecto (por número) y en
// el detalle de una orden (por pedido_id) para responder «¿por qué pasó esto?».
// ═══════════════════════════════════════════════════════════════════════════

import '../styles/vistas/trazas.css';
import React, { useEffect, useState } from 'react';
import { apiFetch, asArray } from '../core/shared.jsx';

const TIPO = {
  entrada: 'Mensaje', etapa: 'Etapa', orden: 'Orden', pago: 'Pago',
  persona: 'Persona', bot: 'Bot', error: 'Error',
};
// Nombres legibles de las claves del detalle; las demás se muestran tal cual.
const CLAVE = {
  de: 'De', a: 'A', motivo: 'Motivo', regla: 'Regla', por: 'Por', estado: 'Estado', total: 'Total',
  monto: 'Monto', es_pago: '¿Es pago?', medio: 'Medio', operacion: 'Operación', lectura: 'Lectura',
  pago_id: 'Pago', duplicado_de: 'Duplica al pago', voucher_principal: 'Voucher principal', cuadra: 'Cuadra',
  user_id: 'Usuario', enviado: 'Enviado', items: 'Productos', tipo: 'Tipo', nombre: 'Perfil', sale_id: 'Venta',
  celular_de_la_orden: 'Celular de la orden',
};

function valor(v) {
  if (v === true) return 'sí';
  if (v === false) return 'no';
  if (v === null || v === undefined || v === '') return '—';
  return typeof v === 'object' ? JSON.stringify(v) : String(v);
}

// La app guarda las horas ya en hora de Lima (app.timezone): se muestran tal cual.
function hora(ts) {
  if (!ts) return '';
  const d = new Date(String(ts).replace(' ', 'T'));
  return d.toLocaleString('es-PE', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export default function TrazasLista({ numero, pedidoId, vacio = 'Sin trazas todavía.' }) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let vivo = true;
    const qs = new URLSearchParams({ limite: '200' });
    if (numero) qs.set('numero', numero);
    if (pedidoId) qs.set('pedido_id', String(pedidoId));
    apiFetch(`/botica/whatsapp/trazas?${qs}`)
      .then((r) => { if (vivo) setItems(asArray(r?.items)); })
      .catch((e) => { if (vivo) { setItems([]); setError(e.message || 'No se pudieron leer las trazas.'); } });
    return () => { vivo = false; };
  }, [numero, pedidoId]);

  if (items === null) return <p className="muted">Cargando trazas…</p>;
  if (error) return <p className="muted">{error}</p>;
  if (!items.length) return <p className="muted">{vacio}</p>;

  return (
    <ol className="tz">
      {items.map((t) => {
        const det = t.detalle && typeof t.detalle === 'object' ? Object.entries(t.detalle).filter(([, v]) => v !== null && v !== '') : [];
        return (
          <li key={t.id} className={`tz-fila tz-${t.tipo}`}>
            <span className="tz-tipo">{TIPO[t.tipo] || t.tipo}</span>
            <div className="tz-cuerpo">
              <div className="tz-resumen">{t.resumen}</div>
              <div className="tz-meta">
                <span>{hora(t.at)}</span>
                <span className="tz-paso">{t.paso}</span>
                {t.duracion_ms != null && <span>{t.duracion_ms} ms</span>}
              </div>
              {det.length > 0 && (
                <details className="tz-det">
                  <summary>Por qué</summary>
                  <dl>
                    {det.map(([k, v]) => (
                      <React.Fragment key={k}><dt>{CLAVE[k] || k}</dt><dd>{valor(v)}</dd></React.Fragment>
                    ))}
                  </dl>
                </details>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
