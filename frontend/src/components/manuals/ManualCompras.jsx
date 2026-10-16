import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockButton, MockToolbar, MockTabs, MockTable, MockBadge,
} from '../manualKit.jsx';

const { React } = Shared;

// Manual de Compras: ciclo de abastecimiento por pestañas.
export function ManualCompras({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Compras cubre todo el abastecimiento: desde la cotización y la orden de compra hasta la
        recepción con control de calidad, las facturas y la reposición. Se organiza en pestañas.
      </Callout>

      <Paso n={1} titulo="Las pestañas del módulo">
        <Maqueta caption="Pestañas de Compras (según tu rol verás más o menos).">
          <MockTabs tabs={['Resumen', 'Proveedores', 'Cotizaciones', 'Órdenes', 'Recepción', 'Reposición', 'Facturas', 'Reportes']} active={3} demo={demo} />
        </Maqueta>
      </Paso>

      <Paso n={2} titulo="Órdenes de compra (OC)">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Cada OC muestra su estado, el seguimiento y cuánto se recibió vs. lo pendiente. Una OC pasa
          por: Borrador → Enviada → Por aprobar → Aprobada → Recibida → Facturada → Pagada.
        </p>
        <Maqueta caption="Columnas de la tabla de Órdenes.">
          <MockTable
            columns={['OC', 'Estado', 'Tracking', 'Recibido', 'Pendiente', 'Total']}
            rows={[
              ['OC-0231', <MockBadge tone="info">Aprobada</MockBadge>, 'En ruta', 'S/ 0.00', 'S/ 1,200.00', 'S/ 1,200.00'],
              ['OC-0230', <MockBadge tone="ok">Recibida</MockBadge>, 'Entregada', 'S/ 890.00', 'S/ 0.00', 'S/ 890.00'],
            ]}
          />
        </Maqueta>
      </Paso>

      <Paso n={3} titulo="Recepción con control de calidad">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          En <strong>Recepción</strong> registras lo que llegó contra la OC (matching) y apruebas o pones
          en cuarentena cada lote. Solo lo aprobado entra a venta. Se guarda con <strong>Guardar recepción</strong>.
        </p>
      </Paso>

      <Paso n={4} titulo="Reposición (qué pedir)">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          La pestaña <strong>Reposición</strong> sugiere qué reponer según stock, mínimo y proveedor, y
          permite convertir la sugerencia en OC.
        </p>
        <Maqueta caption="Columnas de Reposición.">
          <MockTable
            columns={['Producto', 'Stock', 'Mínimo', 'Proveedor', 'Costo', 'Estado']}
            rows={[
              ['Amoxicilina 500mg', '0', '20', 'DistFarma', 'S/ 2.40', <MockBadge tone="danger">Urgente</MockBadge>],
              ['Ibuprofeno 400mg', '9', '15', 'MediSur', 'S/ 1.10', <MockBadge tone="warning">Bajo</MockBadge>],
            ]}
          />
        </Maqueta>
      </Paso>

      <Callout tone="tip">Los botones clave: <strong>Convertir RFQ a OC</strong>, <strong>Aprobar OC</strong>, <strong>Guardar recepción</strong> y <strong>Exportar filtrado/todo</strong>.</Callout>
    </div>
  );
}
