import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockField, MockForm, MockButton, MockToolbar, MockTabs, MockTable, MockBadge, MockKpi,
} from '../manualKit.jsx';

const { React } = Shared;

// ── Promos y fidelidad ──────────────────────────────────────────────────────
export function ManualPromosFidelidad({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Aquí creas los descuentos y marcas a tus clientes frecuentes. Los descuentos se aplican solos en
        el POS al cobrar. Dos pestañas: Descuentos y Clientes frecuentes.
      </Callout>
      <Paso n={1} titulo="Las dos pestañas">
        <Maqueta caption="Pestañas y métricas de descuentos.">
          <MockTabs tabs={['🏷️ Descuentos', '⭐ Clientes frecuentes']} active={0} demo={demo} />
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
            <MockKpi label="Descuentos activos" value="5" tone="ok" />
            <MockKpi label="Automáticos" value="3" />
            <MockKpi label="Solo frecuentes" value="2" />
          </div>
        </Maqueta>
      </Paso>
      <Paso n={2} titulo="Crear un descuento">
        <Maqueta caption="Formulario de nuevo descuento.">
          <MockForm cols={2}>
            <MockField label="Nombre del descuento" placeholder="Ej. 10% en toda la compra" demo={demo} />
            <MockField label="Código" placeholder="DESC-1234" demo={demo} />
            <MockField label="Beneficio" type="select" value="% de descuento" demo={demo} hint="% de descuento · Monto fijo S/ · 2x1 · NxM · Precio de pack" />
            <MockField label="¿Para quién es?" type="select" value="Todos los clientes" demo={demo} hint="Todos los clientes · Solo clientes frecuentes" />
            <MockField label="Compra mínima (S/) — opcional" placeholder="0.00" demo={demo} />
            <MockField label="Vence (opcional)" type="select" value="Sin vencimiento" demo={demo} />
          </MockForm>
          <div style={{ marginTop: 10 }}><MockButton demo={demo} variant="primary" small>Guardar descuento</MockButton></div>
        </Maqueta>
        <Maqueta caption="Columnas de la tabla de descuentos.">
          <MockTable
            columns={['Descuento', 'Beneficio', 'Para quién', 'Vence', 'Estado']}
            rows={[
              ['10% toda la compra', '10%', <MockBadge>Todos</MockBadge>, '—', <MockBadge tone="ok">activo</MockBadge>],
              ['Pack 2x1 genéricos', '2x1', <MockBadge tone="info">Solo frecuentes</MockBadge>, '31/08', <MockBadge tone="ok">activo</MockBadge>],
            ]}
          />
        </Maqueta>
      </Paso>
      <Paso n={3} titulo="Clientes frecuentes">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          En la pestaña Clientes frecuentes conviertes a un cliente en frecuente con
          <strong> Hacer frecuente</strong> (o lo quitas con <strong>Quitar del club</strong>). Los
          descuentos "solo frecuentes" se activan solos para ellos en el POS.
        </p>
        <Maqueta caption="Columnas de clientes frecuentes.">
          <MockTable
            columns={['Cliente', 'Documento', 'Compras', 'Total gastado', 'Frecuente']}
            rows={[
              ['TORRES QUISPE, MARÍA', '44556677', '23', 'S/ 620.00', <MockBadge tone="ok">⭐ Frecuente</MockBadge>],
              ['RAMOS DÍAZ, LUIS', '40112233', '4', 'S/ 88.00', <MockBadge>Regular</MockBadge>],
            ]}
          />
        </Maqueta>
      </Paso>
    </div>
  );
}

// ── Ventas avanzadas ────────────────────────────────────────────────────────
export function ManualVentasAvanzadas({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Ventas avanzadas es el panel para filtrar, importar y exportar tus ventas sin sobrecargar la
        pantalla: la mirada completa del ciclo comercial.
      </Callout>
      <Paso n={1} titulo="Filtrar las ventas">
        <Maqueta caption="Filtros del panel de ventas.">
          <MockForm cols={3}>
            <MockField label="Estado" type="select" value="Todos" demo={demo} hint="emitido, aceptado, anulado…" />
            <MockField label="Tipo" type="select" value="Todos" demo={demo} />
            <MockField label="Pago" type="select" value="Todos" demo={demo} />
            <MockField label="Desde" type="select" value="01/07/2026" demo={demo} />
            <MockField label="Hasta" type="select" value="21/07/2026" demo={demo} />
            <MockField label="Buscar en ventas" placeholder="cliente, comprobante, producto…" demo={demo} />
          </MockForm>
        </Maqueta>
      </Paso>
      <Paso n={2} titulo="Importar y exportar">
        <Maqueta caption="Barra de acciones.">
          <MockToolbar>
            <MockField label="Alcance" type="select" value="Exportar filtrado" demo={demo} />
            <MockButton demo={demo} variant="ghost" small>Excel</MockButton>
            <MockButton demo={demo} variant="ghost" small>PDF</MockButton>
            <MockButton demo={demo} variant="ghost" small>Importar Excel</MockButton>
            <MockButton demo={demo} variant="ghost" small>Actualizar</MockButton>
          </MockToolbar>
        </Maqueta>
        <Lista items={[
          { t: 'Exportar filtrado', d: 'baja solo lo que estás viendo con los filtros aplicados.' },
          { t: 'Exportar todo', d: 'baja el histórico completo.' },
        ]} />
      </Paso>
    </div>
  );
}

// ── Metas de ventas ─────────────────────────────────────────────────────────
export function ManualMetasVentas({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Define la meta de ventas del mes por sucursal y por vendedor, y sigue el avance con un semáforo
        de cumplimiento.
      </Callout>
      <Paso n={1} titulo="Meta de la sucursal">
        <Maqueta caption="Tarjeta de meta mensual + resumen.">
          <MockForm cols={2}>
            <MockField label="Meta mensual" placeholder="0.00" value="15000.00" demo={demo} />
            <MockField label="Estado" type="select" value="En proceso" demo={demo} hint="Cumplida · En proceso · Sin meta" />
          </MockForm>
          <div style={{ marginTop: 8 }}><MockButton demo={demo} variant="primary" small>💾 Guardar</MockButton></div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
            <MockKpi label="Ventas" value="S/ 9,120" />
            <MockKpi label="Meta" value="S/ 15,000" />
            <MockKpi label="Avance" value="61%" tone="warning" />
            <MockKpi label="Tickets" value="372" />
          </div>
        </Maqueta>
      </Paso>
      <Paso n={2} titulo="Metas por usuario">
        <Maqueta caption="Tabla de metas por vendedor.">
          <MockTable
            columns={['Nombres', 'Rol', 'Sucursal', 'Ventas del usuario', 'Estado', 'Meta mensual']}
            rows={[
              ['Ana Vega', 'Vendedor', 'Tienda principal', 'S/ 4,200', <MockBadge tone="warning">En proceso</MockBadge>, 'S/ 6,000'],
              ['Luis Ramos', 'Vendedor', 'Tienda principal', 'S/ 3,100', <MockBadge tone="ok">Cumplida</MockBadge>, 'S/ 3,000'],
            ]}
          />
        </Maqueta>
      </Paso>
    </div>
  );
}

// ── Órdenes de venta ────────────────────────────────────────────────────────
export function ManualOrdenesVenta({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Las Órdenes de venta (SO) son pedidos que se preparan antes de entregar o facturar. Desde cada
        una puedes reservar stock, despachar, entregar, emitir el comprobante o devolver.
      </Callout>
      <Paso n={1} titulo="La tabla de órdenes">
        <Maqueta caption="Columnas de Órdenes de venta.">
          <MockTable
            columns={['SO', 'Estado', 'Reserva', 'Delivery', 'Factura', 'Total']}
            rows={[
              ['SO-0044', <MockBadge tone="info">Confirmada</MockBadge>, <MockBadge tone="ok">reservado</MockBadge>, 'Sí', '—', 'S/ 240.00'],
              ['SO-0043', <MockBadge tone="warning">Pendiente</MockBadge>, <MockBadge tone="warning">pendiente</MockBadge>, 'No', 'F001-0221', 'S/ 88.00'],
            ]}
          />
        </Maqueta>
      </Paso>
      <Paso n={2} titulo="Acciones sobre una orden">
        <Maqueta caption="Botones por orden.">
          <MockToolbar>
            {['Reservar', 'Delivery', 'Entregar', 'Emitir', 'Devolver', 'Cancelar'].map(b => (
              <MockButton key={b} demo={demo} small variant={b === 'Cancelar' ? 'danger' : b === 'Emitir' ? 'primary' : 'ghost'}>{b}</MockButton>
            ))}
          </MockToolbar>
        </Maqueta>
      </Paso>
    </div>
  );
}

// ── Entregas y envíos ───────────────────────────────────────────────────────
export function ManualEntregas({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Despacho y entrega: confirma pedidos, controla el tracking del transportista y cierra las
        entregas. Dos pestañas: Despachos y Órdenes.
      </Callout>
      <Paso n={1} titulo="Los despachos">
        <Maqueta caption="Pestañas, chips y tabla de despachos.">
          <MockTabs tabs={['Despachos', 'Órdenes']} active={0} demo={demo} />
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', margin: '10px 0' }}>
            <MockKpi label="Envíos" value="14" />
            <MockKpi label="Pendientes" value="5" tone="warning" />
            <MockKpi label="Entregadas" value="9" tone="ok" />
          </div>
          <MockTable
            columns={['Código', 'Transportista', 'Dirección', 'Tracking', 'Estado']}
            rows={[
              ['DSP-0091', 'Olva', 'Av. Brasil 1200', 'TRK-55812', <MockBadge tone="warning">en ruta</MockBadge>],
              ['DSP-0090', 'Propio', 'Jr. Lima 340', '—', <MockBadge tone="ok">entregado</MockBadge>],
            ]}
          />
        </Maqueta>
      </Paso>
      <Paso n={2} titulo="Cerrar una entrega">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Con <strong>✓ Marcar entregado</strong> cierras el despacho. Puedes anotar quién recibió
          (nombre y DNI) para dejar constancia.
        </p>
      </Paso>
    </div>
  );
}

// ── Facturación ventas ──────────────────────────────────────────────────────
export function ManualFacturacionVentas({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Convierte tus órdenes y entregas en comprobantes electrónicos, y gestiona sus notas de crédito
        y débito.
      </Callout>
      <Paso n={1} titulo="Cómo facturar">
        <Maqueta caption="Panel de emisión.">
          <MockForm cols={2}>
            <MockField label="Tipo" type="select" value="Boleta" demo={demo} hint="Factura · Boleta" />
            <MockField label="Política" type="select" value="Facturar lo entregado" demo={demo} hint="Facturar lo entregado · Facturar orden completa" />
          </MockForm>
        </Maqueta>
      </Paso>
      <Paso n={2} titulo="Los comprobantes">
        <Maqueta caption="Tabla de comprobantes electrónicos.">
          <MockTable
            columns={['Documento', 'Tipo', 'SUNAT', 'Total', 'NC', 'ND']}
            rows={[
              ['B001-1314', 'Boleta', <MockBadge tone="ok">aceptado</MockBadge>, 'S/ 7.20', '—', '—'],
              ['F001-0221', 'Factura', <MockBadge tone="warning">pendiente</MockBadge>, 'S/ 1,240.00', '—', '—'],
            ]}
          />
          <MockToolbar>
            {['SUNAT', 'NC', 'ND', 'Anular'].map(b => (
              <MockButton key={b} demo={demo} small variant={b === 'Anular' ? 'danger' : b === 'SUNAT' ? 'primary' : 'ghost'}>{b}</MockButton>
            ))}
          </MockToolbar>
        </Maqueta>
        <Lista items={[
          { t: 'NC / ND', d: 'emite notas de crédito o débito sobre un comprobante.' },
          { t: 'Anular', d: 'anula un comprobante emitido.' },
        ]} />
      </Paso>
    </div>
  );
}
