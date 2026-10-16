import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockField, MockForm, MockButton, MockToolbar, MockTable, MockBadge,
} from '../manualKit.jsx';

const { React } = Shared;

// Manual de Inventario: stock por producto/lote, semáforo y registro de lotes.
export function ManualInventario({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Inventario es la vista rápida para vender y reponer: muestra el stock de cada producto con un
        semáforo, y permite ver los lotes, registrar mermas y dar ingreso a mercadería.
      </Callout>

      <Paso n={1} titulo="Leer el semáforo de stock">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          El color del Estado te dice de un vistazo qué hacer con cada producto.
        </p>
        <Maqueta caption="Tabla de inventario con el semáforo de Estado.">
          <MockTable
            columns={['Medicamento', 'Precio', 'Stock', 'Ubicación', 'Estado']}
            rows={[
              ['Paracetamol 500mg', 'S/ 1.50', '120', 'A-3', <MockBadge tone="ok">Disponible</MockBadge>],
              ['Ibuprofeno 400mg', 'S/ 2.10', '9', 'B-1', <MockBadge tone="warning">Reponer</MockBadge>],
              ['Amoxicilina 500mg', 'S/ 4.20', '0', 'B-2', <MockBadge tone="danger">No vender</MockBadge>],
            ]}
          />
        </Maqueta>
        <Lista items={[
          { t: 'Disponible (verde)', d: 'stock en orden.' },
          { t: 'Reponer (amarillo)', d: 'por debajo del mínimo: conviene pedir.' },
          { t: 'No vender (rojo)', d: 'sin stock o bloqueado.' },
        ]} />
      </Paso>

      <Paso n={2} titulo="Ver lotes y registrar merma">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Al abrir un producto ves sus lotes con vencimiento y estado. Desde ahí registras una
          <strong> merma</strong> (pérdida por rotura, vencimiento, etc.).
        </p>
        <Maqueta caption="Lotes del producto con su badge de vencimiento.">
          <MockTable
            columns={['Lote', 'Vence', 'Stock', 'Ubicación', 'Estado']}
            rows={[
              ['L-2405', '08/2026', '80', 'A-3', <MockBadge tone="ok">Vigente</MockBadge>],
              ['L-2312', '02/2026', '40', 'A-3', <MockBadge tone="warning">Vence pronto</MockBadge>],
            ]}
          />
        </Maqueta>
      </Paso>

      <Paso n={3} titulo="Dar ingreso a un lote">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Registra mercadería nueva. El estado sanitario decide si el lote entra a venta: solo los
          <strong> Aprobado</strong> se pueden vender.
        </p>
        <Maqueta caption="Formulario de ingreso de lote.">
          <MockForm cols={3}>
            <MockField label="Producto *" value="Paracetamol 500mg" demo={demo} />
            <MockField label="Número de lote *" value="L-2501" demo={demo} />
            <MockField label="Cantidad *" value="200" demo={demo} />
            <MockField label="Fecha vencimiento *" type="select" value="10/2027" demo={demo} />
            <MockField label="Almacén *" value="Principal" demo={demo} />
            <MockField label="Estado sanitario" type="select" value="✓ Aprobado" demo={demo} hint="✓ Aprobado · ⚠ Observado · 🔒 Cuarentena" />
          </MockForm>
        </Maqueta>
      </Paso>

      <Callout tone="tip">Usa los filtros (Almacén, Estado, Vencimiento, Costo/Precio) y exporta a CSV o PDF para inventarios físicos.</Callout>
    </div>
  );
}
