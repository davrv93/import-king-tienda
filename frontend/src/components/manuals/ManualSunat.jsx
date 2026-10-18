import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockField, MockButton, MockToolbar, MockTable, MockBadge, MockKpi,
} from '../manualKit.jsx';

const { React } = Shared;

// Manual de SUNAT (facturación electrónica): envío y seguimiento de CPE.
export function ManualSunat({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        SUNAT gestiona tus comprobantes electrónicos: los envías, sigues su estado (aceptado, pendiente,
        con error) y descargas su CDR. El IGV en Perú es 18%.
      </Callout>

      <Paso n={1} titulo="Ambiente y mecanismo de envío">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          En la cabecera eliges el <strong>Ambiente</strong> (Local, Beta SUNAT o Producción) y el
          <strong> Mecanismo</strong> (Manual, Masivo o Cron). Producción es el envío real a SUNAT.
        </p>
        <Maqueta caption="Selectores de la cabecera + KPIs.">
          <MockToolbar>
            <MockField label="Ambiente" type="select" value="Producción" demo={demo} />
            <MockField label="Mecanismo" type="select" value="Manual" demo={demo} />
          </MockToolbar>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 10 }}>
            <MockKpi label="Total" value="1,204" />
            <MockKpi label="Aceptados" value="1,180" tone="ok" />
            <MockKpi label="Pendientes" value="18" tone="warning" />
            <MockKpi label="Error de envío" value="6" tone="danger" />
          </div>
        </Maqueta>
      </Paso>

      <Paso n={2} titulo="La tabla de comprobantes">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Cada fila muestra el estado ante SUNAT. Filtra por Tipo (boletas, facturas, notas…) y Estado
          (aceptados, pendientes, con error).
        </p>
        <Maqueta caption="Columnas y estados SUNAT.">
          <MockTable
            columns={['Documento', 'Cliente', 'Fecha', 'Total', 'SUNAT', 'Origen']}
            rows={[
              ['B001-1314', 'Cliente varios', '21/07', 'S/ 7.20', <MockBadge tone="ok">Aceptado SUNAT</MockBadge>, 'POS'],
              ['F001-0221', 'COMERCIAL SAN JOSÉ', '21/07', 'S/ 1,240.00', <MockBadge tone="warning">Pendiente</MockBadge>, 'POS'],
              ['B001-1315', 'Cliente varios', '21/07', 'S/ 12.50', <MockBadge tone="danger">Error envío</MockBadge>, 'POS'],
            ]}
          />
        </Maqueta>
        <Lista items={[
          { t: 'Aceptado SUNAT', d: 'el comprobante fue validado; se guarda su CDR.' },
          { t: 'Pendiente', d: 'aún no enviado o esperando respuesta.' },
          { t: 'Error envío', d: 'SUNAT lo rechazó: revisa el detalle y reenvía.' },
          { t: 'Validado local / Anulado', d: 'validado sin enviar / comprobante anulado.' },
        ]} />
      </Paso>

      <Paso n={3} titulo="Enviar a SUNAT">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Marca comprobantes y usa <strong>Enviar seleccionados</strong>, o envía uno por su fila.
          El botón <strong>🔍 Detalle</strong> muestra el XML/PDF y el CDR.
        </p>
        <Maqueta caption="Acciones de envío.">
          <MockToolbar>
            <MockButton demo={demo} variant="primary" small>Enviar seleccionados (3)</MockButton>
            <MockButton demo={demo} variant="ghost" small>⬆ Importar documentos</MockButton>
            <MockButton demo={demo} variant="ghost" small>↻ Actualizar</MockButton>
          </MockToolbar>
        </Maqueta>
      </Paso>

      <Callout tone="warning" title="Sin conexión">
        El envío a SUNAT necesita internet. Las ventas offline se numeran y quedan como "pendiente de
        envío" hasta que sincronizas; entonces se envían normalmente.
      </Callout>
    </div>
  );
}
