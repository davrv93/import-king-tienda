import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockField, MockForm, MockButton, MockToolbar, MockTable, MockBadge,
} from '../manualKit.jsx';

const { React } = Shared;

// Manual de Productos (catálogo): lista + ficha del producto.
export function ManualProductos({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Productos es el catálogo maestro: aquí das de alta y editas cada producto con su precio, lote,
        stock y datos sanitarios. Es de donde el POS toma todo para vender.
      </Callout>

      <Paso n={1} titulo="La lista de productos">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Arriba tienes los contadores (productos, sin stock, bajo, con receta) y los botones de acción.
          Cada fila se edita con el botón <strong>Editar</strong>.
        </p>
        <Maqueta caption="Barra de acciones de la lista.">
          <MockToolbar>
            <MockButton demo={demo} variant="ghost" small>Excel</MockButton>
            <MockButton demo={demo} variant="ghost" small>PDF</MockButton>
            <MockButton demo={demo} variant="ghost" small>⬆ Importar</MockButton>
            <MockButton demo={demo} variant="primary" small>+ Nuevo producto</MockButton>
          </MockToolbar>
        </Maqueta>
        <Maqueta caption="Columnas de la tabla de productos.">
          <MockTable
            columns={['Código', 'Producto', 'Precio', 'Stock', 'Ubicación', 'Venta / IGV', 'Acciones']}
            rows={[
              ['P-0012', 'Paracetamol 500mg', 'S/ 1.50', <MockBadge tone="ok">120</MockBadge>, 'A-3', 'Libre / Gravado', <MockButton demo={demo} small>Editar</MockButton>],
              ['P-0048', 'Amoxicilina 500mg', 'S/ 4.20', <MockBadge tone="warning">9</MockBadge>, 'B-1', 'Receta / Gravado', <MockButton demo={demo} small>Editar</MockButton>],
            ]}
          />
        </Maqueta>
      </Paso>

      <Paso n={2} titulo="La ficha del producto (4 secciones)">
        <Lista items={[
          { t: '1. Datos principales', d: 'nombre, genérico/DCI, principio activo, registro sanitario, código DIGEMID.' },
          { t: '2. Presentaciones, venta y lotes', d: 'precio, costo, IGV, stock mínimo y el lote inicial.' },
          { t: '3. Proveedor y cuidados', d: 'laboratorio, titular del registro, proveedor, categoría.' },
          { t: '4. Cuidados especiales', d: 'requiere receta, controlado, cadena de frío, temperatura.' },
        ]} />
        <Maqueta caption="Sección 1 — Datos principales (campos reales).">
          <MockForm cols={2}>
            <MockField label="Nombre comercial *" value="Paracetamol 500mg" demo={demo} />
            <MockField label="Principio activo (IFA)" value="Paracetamol" demo={demo} />
            <MockField label="Registro sanitario *" value="EN-12345" demo={demo} />
            <MockField label="Código DIGEMID" value="DG-0099" demo={demo} />
            <MockField label="Estado registro" type="select" value="Vigente" demo={demo} />
            <MockField label="Código de barras" value="7501234567890" demo={demo} />
          </MockForm>
        </Maqueta>
        <Maqueta caption="Sección 2 — Precio, IGV y lote inicial.">
          <MockForm cols={3}>
            <MockField label="Afectación IGV" type="select" value="Gravado" demo={demo} />
            <MockField label="Costo unitario" value="0.90" demo={demo} />
            <MockField label="Precio unitario" value="1.50" demo={demo} />
            <MockField label="Lote inicial *" value="L-2405" demo={demo} />
            <MockField label="Cantidad inicial *" value="120" demo={demo} />
            <MockField label="Stock mínimo" value="20" demo={demo} />
          </MockForm>
          <MockToolbar>
            <MockButton demo={demo} variant="ghost" small>← Volver a productos</MockButton>
            <MockButton demo={demo} variant="primary" small>Guardar producto</MockButton>
          </MockToolbar>
        </Maqueta>
      </Paso>

      <Callout tone="tip">
        ¿Muchos productos? Usa <strong>⬆ Importar</strong> para cargar el catálogo desde Excel en lugar
        de crearlos uno por uno.
      </Callout>
    </div>
  );
}
