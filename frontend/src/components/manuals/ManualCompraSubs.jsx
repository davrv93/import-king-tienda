import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockField, MockForm, MockButton, MockToolbar, MockTable, MockBadge,
} from '../manualKit.jsx';

const { React } = Shared;

// Sub-accesos de Compras: cada uno abre PurchasesView en su pestaña.

export function ManualProveedores({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Proveedores es tu directorio de quién te surte: sus datos, condiciones de entrega e historial.
        Vive en la pestaña <strong>Proveedores</strong> de Compras.
      </Callout>
      <Paso n={1} titulo="La lista de proveedores">
        <Maqueta caption="Columnas y acción principal.">
          <MockToolbar><MockButton demo={demo} variant="primary" small>Nuevo proveedor real</MockButton></MockToolbar>
          <MockTable
            columns={['Proveedor', 'Entrega']}
            rows={[
              ['DistFarma S.A.C.', '24-48 h'],
              ['MediSur E.I.R.L.', '3-5 días'],
            ]}
          />
        </Maqueta>
      </Paso>
      <Paso n={2} titulo="Crear o editar un proveedor">
        <Maqueta caption="Ficha del proveedor.">
          <MockForm cols={2}>
            <MockField label="Razón social" value="DistFarma S.A.C." demo={demo} />
            <MockField label="RUC" value="20512345678" demo={demo} />
            <MockField label="Contacto" value="Ventas" demo={demo} />
            <MockField label="Condición de pago" type="select" value="Crédito 30 días" demo={demo} />
          </MockForm>
          <div style={{ marginTop: 10 }}><MockButton demo={demo} variant="primary" small>Guardar proveedor</MockButton></div>
        </Maqueta>
      </Paso>
    </div>
  );
}

export function ManualOrdenesCompra({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Las Órdenes de compra (OC) son los pedidos formales a tus proveedores. Cada una sigue su estado
        y cuánto se recibió vs. lo pendiente.
      </Callout>
      <Paso n={1} titulo="Estados de una OC">
        <Lista items={[
          'Borrador → Enviada → Por aprobar → Aprobada → Recibida (parcial/total) → Facturada → Pagada.',
        ]} />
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
      <Paso n={2} titulo="Aprobar y recibir">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Con <strong>Aprobar OC</strong> la orden queda lista para recibir. Puedes convertir una
          cotización (RFQ) en OC con <strong>Convertir RFQ a OC</strong>.
        </p>
      </Paso>
    </div>
  );
}

export function ManualRecepcion({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Recepción y calidad es donde registras lo que llegó del proveedor y decides qué lote entra a
        venta. Solo lo <strong>aprobado</strong> se puede vender.
      </Callout>
      <Paso n={1} titulo="Registrar la recepción">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Anota lo recibido contra la orden de compra (matching). Para cada lote defines el estado de
          calidad y guardas con <strong>Guardar recepción</strong>.
        </p>
        <Maqueta caption="Recepción de un lote.">
          <MockForm cols={3}>
            <MockField label="Producto" value="Amoxicilina 500mg" demo={demo} />
            <MockField label="Lote" value="A-2501" demo={demo} />
            <MockField label="Cantidad recibida" value="200" demo={demo} />
            <MockField label="Vence" type="select" value="03/2027" demo={demo} />
            <MockField label="Estado de calidad" type="select" value="✓ Aprobado" demo={demo} hint="Aprobado · Observado · Cuarentena" />
            <MockField label="Costo unitario" value="2.40" demo={demo} />
          </MockForm>
          <div style={{ marginTop: 10 }}><MockButton demo={demo} variant="primary" small>Guardar recepción</MockButton></div>
        </Maqueta>
      </Paso>
      <Callout tone="warning">Un lote en cuarentena no se vende hasta que lo apruebes: protege a tus clientes y tu cumplimiento.</Callout>
    </div>
  );
}

export function ManualReabastecimiento({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Reabastecimiento te dice qué reponer según el stock, el mínimo y el proveedor, y te deja
        convertir la sugerencia en orden de compra.
      </Callout>
      <Paso n={1} titulo="Leer la sugerencia">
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
      <Paso n={2} titulo="Generar la orden">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Marca lo que quieres pedir y genera la OC directamente desde aquí. Ajusta mínimo, máximo y
          múltiplo de compra por producto para afinar las sugerencias.
        </p>
      </Paso>
    </div>
  );
}
