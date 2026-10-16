import './styles/vistas/compliance-formats.css';
import React, { useMemo, useState } from 'react';

const todayIso = () => new Date().toISOString().slice(0, 10);

function esc(value) {
  return String(value ?? '').replace(/[&<>\"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function openCompliancePrint(title, html) {
  const w = window.open('', '_blank', 'width=980,height=720');
  if (!w) return false;
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
    <style>
      body{font-family:Arial,Helvetica,sans-serif;margin:0;background:#fff;color:#111;font-size:12px}
      .page{max-width:960px;margin:0 auto;padding:24px}.head{display:flex;justify-content:space-between;gap:16px;border-bottom:2px solid #111;padding-bottom:10px;margin-bottom:14px}
      h1{font-size:20px;margin:0}.muted{color:#555}.box{border:1px solid #999;padding:8px;margin-bottom:10px}.grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
      table{width:100%;border-collapse:collapse;margin-top:8px}th,td{border:1px solid #999;padding:6px;vertical-align:top}th{background:#f0f0f0;text-align:left}.center{text-align:center}.sign{height:42px}.small{font-size:10px;color:#555}
      @page{size:A4;margin:12mm}@media print{button{display:none}.page{padding:0;max-width:none}}
    </style></head><body>${html}<script>setTimeout(()=>window.print(),250)<\/script></body></html>`);
  w.document.close();
  return true;
}

export const COMPLIANCE_TEMPLATES = [
  {
    id: 'limpieza_diaria',
    title: 'Formato de limpieza y desinfección diaria',
    code: 'BPOF-LIM-01',
    frequency: 'Diario',
    area: 'Sala de venta / almacén / servicios higiénicos',
    basis: 'Buenas Prácticas de Oficina Farmacéutica; limpieza, orden, prevención de contaminación y conservación sanitaria.',
    fields: ['area', 'turno', 'responsable', 'supervisor'],
    items: [
      'Pisos, mostradores y vitrinas limpios y sin polvo visible.',
      'Superficies de atención desinfectadas antes de iniciar turno.',
      'Servicios higiénicos limpios, ventilados y abastecidos.',
      'Tachos limpios, con bolsa y residuos retirados.',
      'No hay alimentos, bebidas ni objetos personales en zona de productos.',
      'Productos separados de paredes/piso y sin contacto con humedad.',
      'Evidencia fotográfica o anotación de incidencias cuando aplique.',
    ],
  },
  {
    id: 'temperatura_humedad',
    title: 'Registro de temperatura y humedad',
    code: 'BPA-AMB-02',
    frequency: 'Dos veces al día',
    area: 'Almacén / vitrina / refrigeradora',
    basis: 'Buenas Prácticas de Almacenamiento: conservar productos según especificaciones autorizadas y condiciones del fabricante.',
    fields: ['area', 'hora', 'temperatura', 'humedad', 'responsable'],
    items: [
      'Termohigrómetro visible, calibrado o verificado.',
      'Temperatura ambiente dentro del rango definido para los productos.',
      'Humedad sin evidencia de condensación o deterioro.',
      'Refrigeradora/cadena de frío dentro del rango establecido cuando aplique.',
      'Acción correctiva registrada si hay desviación.',
    ],
  },
  {
    id: 'recepcion_productos',
    title: 'Checklist de recepción de productos farmacéuticos',
    code: 'BPA-REC-03',
    frequency: 'Por cada compra/ingreso',
    area: 'Recepción / almacén',
    basis: 'Verificación de procedencia, documentación, lote, vencimiento, integridad y condiciones de transporte.',
    fields: ['proveedor', 'factura', 'responsable', 'supervisor'],
    items: [
      'Proveedor autorizado o identificado en registro interno.',
      'Factura/guía coincide con producto, cantidad y presentación recibida.',
      'Registro sanitario, lote y vencimiento visibles cuando corresponde.',
      'Envases íntegros, sin manchas, roturas, manipulación o sospecha de falsificación.',
      'Fecha de vencimiento aceptable según política interna FEFO.',
      'Cadena de frío validada con temperatura de recepción si aplica.',
      'Producto ingresado al sistema con lote y vencimiento trazable.',
    ],
  },
  {
    id: 'control_vencidos_fefo',
    title: 'Control de vencidos, próximos a vencer y FEFO',
    code: 'BPA-FEFO-04',
    frequency: 'Semanal / mensual',
    area: 'Almacén y anaqueles',
    basis: 'Rotación FEFO, inmovilización de vencidos y prevención de dispensación no conforme.',
    fields: ['area', 'responsable', 'supervisor'],
    items: [
      'Productos próximos a vencer identificados y separados según política.',
      'Productos vencidos inmovilizados y rotulados como NO DISPENSAR.',
      'Anaqueles ordenados por FEFO: primero vence, primero sale.',
      'No hay productos sin lote o sin vencimiento cuando corresponde.',
      'Diferencias de stock registradas para regularización.',
      'Acta o registro de baja preparado si corresponde.',
    ],
  },
  {
    id: 'alerta_digemid_inmovilizacion',
    title: 'Acta interna de alerta DIGEMID / inmovilización de lote',
    code: 'DIG-ALT-05',
    frequency: 'Cuando se publique alerta o se detecte sospecha',
    area: 'Almacén / sala de venta',
    basis: 'Vigilancia sanitaria: inmovilizar y no dispensar productos falsificados, vencidos, robados, no conformes o sospechosos.',
    fields: ['codigoAlerta', 'producto', 'lote', 'responsable', 'supervisor'],
    items: [
      'Alerta consultada en fuente oficial o incidencia documentada internamente.',
      'Producto/lote localizado en inventario físico y sistema.',
      'Unidades inmovilizadas, rotuladas y separadas de venta.',
      'POS bloqueado para el lote/producto afectado.',
      'Responsable QF informado y acción correctiva definida.',
      'Evidencia y URL/fuente archivada.',
    ],
  },
  {
    id: 'dispensacion_receta',
    title: 'Checklist de dispensación con receta / productos controlados',
    code: 'BPD-RX-06',
    frequency: 'Por atención cuando aplique',
    area: 'Punto de venta',
    basis: 'Condición de venta, validación de receta y trazabilidad de productos que requieren prescripción.',
    fields: ['producto', 'documentoCliente', 'medico', 'responsable'],
    items: [
      'Producto identificado como venta con receta o controlado.',
      'Receta revisada por el químico farmacéutico o responsable autorizado.',
      'Datos mínimos de receta registrados según política interna.',
      'Cantidad dispensada coincide con lo autorizado.',
      'Orientación básica de uso seguro indicada sin reemplazar criterio médico.',
      'Registro de venta conservado con lote y comprobante.',
    ],
  },
  {
    id: 'residuos_segregacion',
    title: 'Registro de manejo de residuos y segregación',
    code: 'SAN-RES-07',
    frequency: 'Diario / semanal',
    area: 'Botica / almacén / zona de descarte',
    basis: 'Higiene, orden sanitario y control de productos no aptos para dispensación.',
    fields: ['area', 'responsable', 'supervisor'],
    items: [
      'Residuos comunes retirados de zona de dispensación.',
      'Productos vencidos/no conformes no mezclados con residuos comunes.',
      'Material punzocortante o biosanitario separado si existiera.',
      'Zona de descarte identificada, limpia y restringida.',
      'Empresa o procedimiento de disposición documentado cuando aplique.',
    ],
  },
  {
    id: 'autoverificacion_mensual',
    title: 'Autoinspección mensual de oficina farmacéutica',
    code: 'BPOF-AUTO-08',
    frequency: 'Mensual',
    area: 'Todo el establecimiento',
    basis: 'Autoevaluación de condiciones sanitarias, documentación, personal, almacenamiento, dispensación y vigilancia.',
    fields: ['responsable', 'supervisor'],
    items: [
      'Director técnico/QF y personal con funciones claras.',
      'Licencia, autorizaciones y documentos visibles/archivados.',
      'Ambientes limpios, ventilados, iluminados y sin plagas.',
      'Control de temperatura/humedad con registros al día.',
      'Productos ordenados, identificados, sin vencidos en venta.',
      'Compras provienen de proveedores autorizados.',
      'Alertas DIGEMID revisadas e inmovilizaciones ejecutadas.',
      'Procedimientos de limpieza, recepción, almacenamiento y dispensación disponibles.',
      'Capacitaciones o inducciones registradas.',
      'Acciones correctivas con responsable y fecha de cierre.',
    ],
  },
];

function downloadCsv(filename, rows) {
  const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function ComplianceFormatsView({ currentUser, toast }) {
  const [templateId, setTemplateId] = useState(COMPLIANCE_TEMPLATES[0].id);
  const [date, setDate] = useState(todayIso());
  const [meta, setMeta] = useState({ area: '', turno: 'Mañana', responsable: currentUser?.name || 'Administrador', supervisor: '', hora: '', temperatura: '', humedad: '', proveedor: '', factura: '', codigoAlerta: '', producto: '', lote: '', documentoCliente: '', medico: '' });
  const [checked, setChecked] = useState({});
  const [notes, setNotes] = useState('');
  const template = useMemo(() => COMPLIANCE_TEMPLATES.find((t) => t.id === templateId) || COMPLIANCE_TEMPLATES[0], [templateId]);
  const done = template.items.filter((_, i) => checked[`${template.id}-${i}`]).length;
  const progress = Math.round((done / template.items.length) * 100);

  const toggle = (idx) => setChecked((old) => ({ ...old, [`${template.id}-${idx}`]: !old[`${template.id}-${idx}`] }));
  const setField = (key, value) => setMeta((old) => ({ ...old, [key]: value }));

  const printFormat = () => {
    const fieldRows = template.fields.map((f) => `<tr><th>${esc(labelField(f))}</th><td>${esc(meta[f] || '-')}</td></tr>`).join('');
    const itemRows = template.items.map((item, idx) => `<tr><td class="center">${checked[`${template.id}-${idx}`] ? 'SI' : ''}</td><td class="center">${!checked[`${template.id}-${idx}`] ? 'NO/NA' : ''}</td><td>${esc(item)}</td><td></td></tr>`).join('');
    openCompliancePrint(template.title, `<main class="page">
      <div class="head"><div><h1>${esc(template.title)}</h1><div class="muted">${esc(template.code)} · Frecuencia: ${esc(template.frequency)}</div></div><div><strong>Fecha:</strong> ${esc(date)}<br><strong>Generado:</strong> ${esc(new Date().toLocaleString('es-PE'))}</div></div>
      <div class="box"><strong>Base operativa:</strong> ${esc(template.basis)}<br><span class="small">Formato interno referencial; validar contra la normativa aplicable, autoridad sanitaria local y procedimientos aprobados del establecimiento.</span></div>
      <table><tbody><tr><th>Área sugerida</th><td>${esc(template.area)}</td></tr>${fieldRows}</tbody></table>
      <table><thead><tr><th style="width:46px">Sí</th><th style="width:60px">No/NA</th><th>Actividad / criterio</th><th>Observación / acción correctiva</th></tr></thead><tbody>${itemRows}</tbody></table>
      <div class="box"><strong>Observaciones generales:</strong><br>${esc(notes || 'Sin observaciones.')}</div>
      <table><tbody><tr><th>Responsable</th><th>Supervisor / QF</th></tr><tr><td class="sign"></td><td class="sign"></td></tr><tr><td>${esc(meta.responsable || '')}</td><td>${esc(meta.supervisor || '')}</td></tr></tbody></table>
    </main>`);
  };

  const exportCsv = () => {
    const rows = [['codigo', 'formato', 'fecha', 'frecuencia', 'item', 'cumple', 'observacion']];
    template.items.forEach((item, idx) => rows.push([template.code, template.title, date, template.frequency, item, checked[`${template.id}-${idx}`] ? 'SI' : 'NO/NA', notes]));
    downloadCsv(`${template.code}_${date}.csv`, rows);
    if (toast) toast('Formato CSV generado.');
  };

  return (
    <div className="grid-12 ops-grid compliance-view">
      <section className="panel span-5">
        <div className="module-head">
          <div>
            <h2>Formatos sanitarios y checklist</h2>
            <p>Genera registros internos de limpieza, recepción, temperatura, vencidos, alertas, receta y autoinspección.</p>
          </div>
          <span className="badge info">{progress}% completo</span>
        </div>
        <div className="form-grid one" style={{ marginTop: 12 }}>
          <label className="field"><span>Formato</span><select value={templateId} onChange={(e) => { setTemplateId(e.target.value); setNotes(''); }}>
            {COMPLIANCE_TEMPLATES.map((t) => <option key={t.id} value={t.id}>{t.code} · {t.title}</option>)}
          </select></label>
          <label className="field"><span>Fecha</span><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
          {template.fields.map((f) => <label className="field" key={f}><span>{labelField(f)}</span><input value={meta[f] || ''} onChange={(e) => setField(f, e.target.value)} placeholder={placeholderField(f)} /></label>)}
          <label className="field"><span>Observaciones / acción correctiva</span><textarea value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anota hallazgos, desviaciones, responsable y fecha de cierre." /></label>
        </div>
      </section>
      <section className="panel span-7">
        <div className="module-head">
          <div>
            <h2>{template.title}</h2>
            <p>{template.code} · {template.frequency} · {template.area}</p>
          </div>
          <div className="kpi-inline"><button className="btn" onClick={exportCsv}>CSV</button><button className="btn primary" onClick={printFormat}>Generar / imprimir</button></div>
        </div>
        <div className="compliance-basis"><strong>Base operativa:</strong> {template.basis}<br /><small>Uso referencial para control interno; confirmar con DIGEMID/DIRIS/DIRESA/GERESA y procedimientos aprobados del establecimiento.</small></div>
        <div className="check-grid compliance-checks">
          {template.items.map((item, idx) => {
            const key = `${template.id}-${idx}`;
            return <label key={key} className="check-item"><input type="checkbox" checked={!!checked[key]} onChange={() => toggle(idx)} /> <span>{item}</span></label>;
          })}
        </div>
      </section>
      <section className="panel span-12">
        <h2>Formatos disponibles</h2>
        <div className="format-card-grid">
          {COMPLIANCE_TEMPLATES.map((t) => <button key={t.id} className={`format-card ${t.id === templateId ? 'active' : ''}`} onClick={() => setTemplateId(t.id)}>
            <strong>{t.code}</strong><span>{t.title}</span><small>{t.frequency}</small>
          </button>)}
        </div>
      </section>
    </div>
  );
}

function labelField(f) {
  return {
    area: 'Área', turno: 'Turno', responsable: 'Responsable', supervisor: 'Supervisor / QF', hora: 'Hora', temperatura: 'Temperatura °C', humedad: 'Humedad %', proveedor: 'Proveedor', factura: 'Factura / guía', codigoAlerta: 'Código de alerta', producto: 'Producto', lote: 'Lote', documentoCliente: 'Documento cliente', medico: 'Médico / CMP',
  }[f] || f;
}

function placeholderField(f) {
  return {
    area: 'Ej. almacén, sala de venta', responsable: 'Nombre del responsable', supervisor: 'Químico farmacéutico / supervisor', temperatura: 'Ej. 24.5', humedad: 'Ej. 62', proveedor: 'Distribuidora autorizada', factura: 'F001-000123', codigoAlerta: 'ALERTA DIGEMID N° ...', producto: 'Nombre comercial/genérico', lote: 'Código de lote', documentoCliente: 'DNI/RUC', medico: 'Nombre y CMP si aplica',
  }[f] || '';
}
