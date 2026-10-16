import * as Shared from '../../core/shared.jsx';
import { ManualOfflinePos } from '../ManualOfflinePos.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockField, MockForm, MockButton, MockToolbar, MockTabs, MockTable, MockBadge,
} from '../manualKit.jsx';

const { React } = Shared;

// Manual del Punto de venta: venta paso a paso con maquetas calcadas de la
// pantalla real, y al final el manual completo de POS offline embebido.
export function ManualPOS({ toast }) {
  const demo = useManualDemo(toast);

  return (
    <div>
      <Callout tone="info" title="En una frase">
        El Punto de venta es donde buscas productos, armas el carrito, eliges el comprobante y cobras.
        Necesitas una <strong>caja abierta</strong> para poder emitir.
      </Callout>

      <Paso n={1} titulo="Buscar y agregar productos">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Escribe el nombre o el principio activo, o escanea el código de barras. Pulsa Enter y el
          producto entra al carrito. Los botones de arriba cambian la vista de productos.
        </p>
        <Maqueta caption="Barra de búsqueda y accesos, tal como aparecen arriba del carrito.">
          <MockToolbar>
            <div style={{ flex: 1, minWidth: 220, display: 'flex', alignItems: 'center', gap: 8, border: '1.5px solid var(--line)', borderRadius: 8, padding: '7px 10px', background: 'var(--panel-bg,#fff)' }}>
              <span style={{ opacity: .5 }}>🔎</span>
              <span className="muted" style={{ fontSize: 12.5 }}>Buscar medicamento por nombre o código · escanear</span>
            </div>
            <MockButton demo={demo} small>Lista</MockButton>
            <MockButton demo={demo} small>Más vendidos</MockButton>
            <MockButton demo={demo} small>Lotes</MockButton>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, border: '1.5px solid var(--line)', borderRadius: 8, padding: '6px 9px' }}>
              <span style={{ width: 8, height: 8, borderRadius: '50%', background: '#30a46c' }} /> <span style={{ fontSize: 12 }}>En línea</span>
            </span>
          </MockToolbar>
        </Maqueta>
      </Paso>

      <Paso n={2} titulo="Revisar el carrito">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Cada línea muestra el producto y su lote (elegido por FEFO: primero el que vence antes),
          la cantidad editable, el precio unitario y el IGV. El descuento aparece si aplicaste una promo.
        </p>
        <Maqueta caption="Tabla del carrito con sus columnas reales.">
          <MockTable
            columns={['Producto / Lote', 'Cant.', 'P. Unit.', 'IGV', 'Total']}
            rows={[
              [<span><strong>Paracetamol 500mg</strong><div className="muted" style={{ fontSize: 11 }}>Lote L-2405 · vence 08/2026</div></span>, '2', 'S/ 1.50', 'S/ 0.46', 'S/ 3.00'],
              [<span><strong>Amoxicilina 500mg</strong><div className="muted" style={{ fontSize: 11 }}>Lote A-118 · vence 03/2027</div></span>, '1', 'S/ 4.20', 'S/ 0.64', 'S/ 4.20'],
            ]}
          />
        </Maqueta>
      </Paso>

      <Paso n={3} titulo="Elegir comprobante y cliente">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          En el panel derecho eliges el tipo de comprobante y su serie. "Cliente varios" es la venta
          rápida; con "Agregar DNI/RUC" registras al cliente. "Receta opcional" guarda la trazabilidad.
        </p>
        <Maqueta caption="Encabezado del panel COMPROBANTE.">
          <div style={{ display: 'grid', gap: 10, maxWidth: 380 }}>
            <MockTabs tabs={['Boleta', 'Factura', 'N. Venta']} active={0} demo={demo} />
            <div className="muted" style={{ fontSize: 12 }}>Serie activa: <strong>B001</strong> · Próximo B001-1314137</div>
            <MockToolbar>
              <MockButton demo={demo} small>Cliente varios</MockButton>
              <MockButton demo={demo} variant="ghost" small>Agregar DNI/RUC</MockButton>
              <MockButton demo={demo} variant="ghost" small>Receta opcional</MockButton>
            </MockToolbar>
          </div>
        </Maqueta>
      </Paso>

      <Paso n={4} titulo="Descuentos y cliente frecuente (opcional)">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Abre el panel de descuentos para aplicar un cupón, una promoción o activar fidelidad. El
          descuento exacto se calcula en el servidor.
        </p>
        <Maqueta caption="Fila de Descuentos y cliente frecuente.">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, border: '1.5px solid var(--line)', borderRadius: 10, padding: '10px 12px', maxWidth: 380 }}>
            <div><strong style={{ fontSize: 12.5 }}>Descuentos y cliente frecuente</strong><div className="muted" style={{ fontSize: 11 }}>Cupón, fidelidad o promoción</div></div>
            <MockButton demo={demo} small>Abrir</MockButton>
          </div>
        </Maqueta>
      </Paso>

      <Paso n={5} titulo="Cobrar">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Revisa BASE, IGV y TOTAL, elige el medio de pago y confirma. Con efectivo ingresas el monto
          recibido y el sistema calcula el vuelto. Al confirmar se emite el comprobante y se imprime el ticket.
        </p>
        <Maqueta caption="Totales y grilla de pago.">
          <div style={{ display: 'grid', gap: 10, maxWidth: 380 }}>
            <div style={{ border: '1.5px solid var(--line)', borderRadius: 10, padding: '10px 12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}><span>BASE</span><b>S/ 6.10</b></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}><span>IGV</span><b>S/ 1.10</b></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 15, marginTop: 4 }}><span><strong>TOTAL</strong></span><strong style={{ color: 'var(--primary)' }}>S/ 7.20</strong></div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {[['💵', 'Efectivo'], ['📲', 'Yape'], ['📱', 'Plin'], ['💳', 'Tarjeta']].map(([ic, l]) => (
                <button key={l} type="button" onClick={demo} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, padding: '10px', border: '1.5px solid var(--line)', borderRadius: 10, cursor: 'pointer', background: 'transparent' }}>
                  <span>{ic}</span><span style={{ fontSize: 12, fontWeight: 600 }}>{l}</span>
                </button>
              ))}
            </div>
            <MockButton demo={demo} variant="primary">✓ Confirmar y emitir</MockButton>
          </div>
        </Maqueta>
      </Paso>

      <Paso titulo="Casos especiales">
        <Lista items={[
          { t: 'Producto bloqueado', d: 'si tiene alerta DIGEMID, el sistema no deja venderlo y muestra un aviso.' },
          { t: 'Sin stock del lote', d: 'el POS avisa y puedes elegir otro producto o registrar stock.' },
          { t: 'Crédito', d: 'solo con Nota de Venta y cliente registrado con línea de crédito.' },
          { t: 'Nota de crédito', d: 'desde el ticket de una venta emitida, con el botón "Emitir NC".' },
        ]} />
        <Callout tone="warning" title="Requisitos para cobrar">
          Caja abierta, una compañía activa con RUC y una serie válida para el documento elegido.
        </Callout>
      </Paso>

      {/* Manual completo de POS offline embebido */}
      <div style={{ marginTop: 22, borderTop: '2px solid var(--line)', paddingTop: 6 }}>
        <ManualOfflinePos toast={toast} />
      </div>
    </div>
  );
}
