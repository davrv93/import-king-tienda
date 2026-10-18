import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockField, MockForm, MockButton, MockToolbar, MockTabs, MockTable,
} from '../manualKit.jsx';

const { React } = Shared;

// Manual de Reportes: reportería filtrable con exportación.
export function ManualReportes({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Reportes reúne la información del negocio con filtros por fecha y estado, y la exporta a Excel,
        CSV o PDF. Se organiza en pestañas por tipo de reporte.
      </Callout>

      <Paso n={1} titulo="Tipos de reporte">
        <Maqueta caption="Pestañas de Reportes.">
          <MockTabs tabs={['Reporte de ventas', 'Ejecutivo', 'Items POS', 'Reporte de compras', 'Inventario', 'Alertas / Salud BD', 'Exportar']} active={0} demo={demo} />
        </Maqueta>
      </Paso>

      <Paso n={2} titulo="Filtrar y exportar">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Define el rango con <strong>Desde</strong> / <strong>Hasta</strong> y filtra por estado. Elige
          <strong> Exportar filtrado</strong> (lo que ves) o <strong>Exportar todo</strong>, y descarga
          en Excel o PDF.
        </p>
        <Maqueta caption="Filtros y botones de exportación.">
          <MockForm cols={3}>
            <MockField label="Desde" type="select" value="01/07/2026" demo={demo} />
            <MockField label="Hasta" type="select" value="21/07/2026" demo={demo} />
            <MockField label="Estado" type="select" value="Todos" demo={demo} />
          </MockForm>
          <MockToolbar>
            <MockField label="Alcance" type="select" value="Exportar filtrado" demo={demo} />
            <MockButton demo={demo} variant="ghost" small>Excel</MockButton>
            <MockButton demo={demo} variant="ghost" small>PDF</MockButton>
            <MockButton demo={demo} variant="ghost" small>Imprimir informe</MockButton>
          </MockToolbar>
        </Maqueta>
      </Paso>

      <Paso n={3} titulo="Ejemplo: reporte de ventas">
        <Maqueta caption="Columnas del export de ventas.">
          <MockTable
            columns={['Fecha', 'Comprobante', 'Cliente', 'Cajero', 'Estado', 'Total']}
            rows={[
              ['21/07', 'B001-1314', 'Cliente varios', 'David R.', 'Aceptado', 'S/ 7.20'],
              ['21/07', 'F001-0221', 'COMERCIAL SAN JOSÉ', 'David R.', 'Pendiente', 'S/ 1,240.00'],
            ]}
          />
        </Maqueta>
        <Lista items={[
          { t: 'Ejecutivo', d: 'utilidad, margen y semáforo de stock del periodo.' },
          { t: 'Productos por caducar', d: 'vencimientos próximos, exportable a PDF.' },
          { t: 'Reporte de recetas', d: 'recetas médicas registradas.' },
        ]} />
      </Paso>
    </div>
  );
}
