import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockField, MockForm, MockButton, MockToolbar, MockTabs, MockTable, MockBadge,
} from '../manualKit.jsx';

const { React } = Shared;

// Manual de Caja: apertura, movimientos, arqueo por denominaciones y cierre.
export function ManualCaja({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        La Caja controla el efectivo del turno: se apertura con un fondo inicial, registra ingresos y
        retiros, y al final se cuadra (arqueo) y se cierra. Sin caja abierta no se puede vender.
      </Callout>

      <Paso n={1} titulo="Las pestañas de Caja">
        <Maqueta caption="Pestañas superiores.">
          <MockTabs tabs={['Monitoreo', 'Arqueo', 'Movimientos', 'Historial']} active={0} demo={demo} />
        </Maqueta>
      </Paso>

      <Paso n={2} titulo="Aperturar el turno">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Elige turno y terminal e ingresa el fondo con el que empiezas. La caja queda a tu nombre:
          otro usuario no puede operar la misma caja.
        </p>
        <Maqueta caption="Apertura de caja.">
          <MockForm cols={2}>
            <MockField label="Turno" type="select" value="Mañana" demo={demo} />
            <MockField label="Sede" value="Tienda principal" demo={demo} />
            <MockField label="Terminal (único por caja)" value="CAJA-02" demo={demo} />
            <MockField label="Fondo inicial S/" value="100.00" demo={demo} />
          </MockForm>
          <div style={{ marginTop: 10 }}><MockButton demo={demo} variant="primary">Aperturar nueva caja</MockButton></div>
        </Maqueta>
      </Paso>

      <Paso n={3} titulo="Movimientos operativos">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Registra ingresos o retiros durante el turno (por ejemplo, un retiro parcial o un gasto
          menor). Cada movimiento lleva su motivo y, si aplica, su voucher.
        </p>
        <Maqueta caption="Formulario de movimiento operativo.">
          <MockForm cols={2}>
            <MockField label="Tipo" type="select" value="Retiro parcial" demo={demo} hint="Retiro parcial · Ingreso adicional · Gasto menor · Depósito bancario · Ajuste sustentado" />
            <MockField label="Método" type="select" value="Efectivo" demo={demo} hint="Efectivo · Yape · Plin · Tarjeta POS · Transferencia" />
            <MockField label="Monto S/" value="50.00" demo={demo} />
            <MockField label="Voucher / referencia" placeholder="N° de voucher / nota" demo={demo} />
          </MockForm>
          <div style={{ marginTop: 8 }}><MockField label="Motivo" placeholder="Ej: pago a proveedor de agua" demo={demo} /></div>
          <div style={{ marginTop: 10 }}><MockButton demo={demo} variant="primary">Registrar movimiento</MockButton></div>
        </Maqueta>
      </Paso>

      <Paso n={4} titulo="Arqueo por denominaciones">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          En la pestaña <strong>Arqueo</strong> cuentas billetes y monedas (S/200 a S/0.10) y el botón
          "Usar total" pasa el resultado a Efectivo contado. También registras Yape, Plin, tarjeta y
          transferencia contados.
        </p>
        <Maqueta caption="Conteo por denominaciones (billetes y monedas).">
          <MockTable
            columns={['Denominación', 'Cantidad', 'Subtotal']}
            rows={[
              ['S/ 200', '1', 'S/ 200.00'],
              ['S/ 100', '3', 'S/ 300.00'],
              ['S/ 50', '4', 'S/ 200.00'],
              ['S/ 10', '8', 'S/ 80.00'],
              ['S/ 1', '15', 'S/ 15.00'],
              ['S/ 0.50', '10', 'S/ 5.00'],
            ]}
          />
          <div style={{ marginTop: 8, textAlign: 'right', fontSize: 13 }}>Efectivo contado: <strong>S/ 800.00</strong></div>
        </Maqueta>
      </Paso>

      <Paso n={5} titulo="Cerrar caja (conciliación)">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          La tabla de Conciliación compara el Sistema contra lo Contado por cada medio y calcula la
          diferencia. Puedes adjuntar vouchers o el reporte POS como sustento. Al confirmar se imprime
          el ticket de cierre.
        </p>
        <Maqueta caption="Tabla de Conciliación de cierre.">
          <MockTable
            columns={['Método', 'Ops.', 'Sistema', 'Contado', 'Diferencia']}
            rows={[
              ['Efectivo', '31', 'S/ 800.00', 'S/ 800.00', <MockBadge tone="ok">0.00</MockBadge>],
              ['Yape', '6', 'S/ 240.00', 'S/ 240.00', <MockBadge tone="ok">0.00</MockBadge>],
              ['Tarjeta POS', '3', 'S/ 150.00', 'S/ 147.00', <MockBadge tone="warning">-3.00</MockBadge>],
            ]}
          />
          <div style={{ marginTop: 8 }}><MockField label="Observación de cierre" placeholder="Motivo de cualquier descuadre…" demo={demo} /></div>
          <MockToolbar>
            <MockButton demo={demo} variant="ghost">Subir adjunto</MockButton>
            <MockButton demo={demo} variant="primary">Cerrar caja</MockButton>
          </MockToolbar>
        </Maqueta>
        <Lista items={[
          { t: 'Diferencia mayor a S/ 5', d: 'la caja queda pendiente de aprobación administrativa.' },
          { t: 'Observaciones', d: 'anota el motivo de cualquier descuadre antes de cerrar.' },
        ]} />
      </Paso>

      <Callout tone="danger" title="Ventas offline">
        No se puede cerrar caja si quedan ventas offline sin sincronizar (descuadraría el arqueo).
        Conéctate y usa "Sincronizar ahora" en el chip del POS antes de cerrar.
      </Callout>
    </div>
  );
}
