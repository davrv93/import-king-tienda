import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockField, MockForm, MockButton, MockToolbar, MockTabs, MockTable, MockBadge,
} from '../manualKit.jsx';

const { React } = Shared;

// ── Retiros del mercado (digemid_retiros) ───────────────────────────────────
export function ManualRetiros({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="danger" title="Para qué sirve">
        Los Retiros del mercado son productos que la autoridad sanitaria ordena retirar. Aquí los ves,
        revisas si tienes stock afectado y bloqueas el lote en el POS.
      </Callout>
      <Paso n={1} titulo="La lista de retiros">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Usa <strong>⟳ Buscar retiros nuevos en DIGEMID…</strong> para actualizar. La columna
          <strong> Inventario</strong> te avisa si tienes ese producto en stock (lo urgente). Filtra
          con "⚠ Solo con stock".
        </p>
        <Maqueta caption="Columnas y chips de la tabla de retiros.">
          <MockTable
            columns={['Nº Retiro', 'Producto', 'Lote', 'Inventario', 'Motivo']}
            rows={[
              ['RT-2211', 'Ranitidina 150mg', 'R-0091', <MockBadge tone="danger">3 con stock</MockBadge>, 'Retiro del mercado'],
              ['RT-2208', 'Loratadina 10mg', 'L-0442', <span className="muted">ninguno</span>, 'Nota de seguridad'],
            ]}
          />
        </Maqueta>
        <Lista items={[
          { t: '👁 Ver detalle', d: 'abre el retiro con los lotes afectados y una sugerencia de IA sobre tu inventario.' },
          { t: '⛔ Bloquear el lote en el POS', d: 'impide vender el lote afectado (o ✅ habilitarlo de nuevo).' },
          { t: '🔗 Ver en DIGEMID', d: 'abre el documento oficial.' },
        ]} />
      </Paso>
      <Paso n={2} titulo="El detalle de un retiro">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          El detalle muestra la información del retiro y del producto, los <strong>lotes afectados</strong>,
          tu inventario impactado (con estado bloqueado/revisar/vencido) y una sugerencia generada con IA.
        </p>
      </Paso>
    </div>
  );
}

// ── Complementos (extensions) ───────────────────────────────────────────────
export function ManualComplementos({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Los Complementos del navegador traen datos oficiales del Estado (DIGEMID, RENIPRESS, PNP, MINSA)
        corriendo desde tu navegador. Se instalan como userscripts sobre Tampermonkey.
      </Callout>
      <Paso n={1} titulo="Requisito: Tampermonkey">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Primero instala la extensión gratuita Tampermonkey en tu navegador. Es la base sobre la que
          corren los complementos.
        </p>
        <Maqueta caption="Paso 1 de la pantalla.">
          <MockButton demo={demo} variant="primary" small>🐒 Instalar Tampermonkey ↗</MockButton>
        </Maqueta>
      </Paso>
      <Paso n={2} titulo="Instalar un complemento">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Cada complemento (por ejemplo <strong>GeoMarket · Datos Oficiales</strong> o
          <strong> Alertas DIGEMID</strong>) tiene su botón de instalación y la opción de copiar el enlace.
        </p>
        <Maqueta caption="Tarjeta de un complemento.">
          <div style={{ border: '1.5px solid var(--line)', borderRadius: 12, padding: 12, maxWidth: 420 }}>
            <strong style={{ fontSize: 13 }}>🛡️ GeoMarket · Datos Oficiales</strong>
            <div className="muted" style={{ fontSize: 11.5, margin: '4px 0 8px' }}>Denuncias PNP · IPRESS RENIPRESS · epidemiología MINSA.</div>
            <MockToolbar>
              <MockButton demo={demo} variant="primary" small>📥 Instalar</MockButton>
              <MockButton demo={demo} variant="ghost" small>🔗 Copiar enlace</MockButton>
            </MockToolbar>
          </div>
        </Maqueta>
        <Lista items={[
          { t: 'Desinstalar', d: 'desde el panel de Tampermonkey, pestaña "Instalados", con el ícono de papelera 🗑️.' },
        ]} />
      </Paso>
    </div>
  );
}

// ── Asistente de tamizaje (diagnostics) ─────────────────────────────────────
export function ManualTamizaje({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="warning" title="Importante">
        El Asistente de tamizaje es una ayuda de orientación: <strong>no reemplaza al Químico
        Farmacéutico</strong>. Sirve para orientar la atención y sugerir productos en stock.
      </Callout>
      <Paso n={1} titulo="Describir el caso">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Escribe los síntomas y, si ayuda, la edad, talla y peso. Marca las banderas del paciente que
          apliquen para que las advertencias de seguridad sean correctas.
        </p>
        <Maqueta caption="Pantalla de ingreso.">
          <MockField label="Síntomas" placeholder="Ej: ardor al orinar, fiebre, dolor lumbar" demo={demo} />
          <MockForm cols={3}>
            <MockField label="Edad (años)" placeholder="Edad" demo={demo} />
            <MockField label="Talla (cm)" placeholder="Talla" demo={demo} />
            <MockField label="Peso (kg)" placeholder="Peso" demo={demo} />
          </MockForm>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
            {['🤰 Embarazada', '🤱 Lactancia', '🩸 Diabético', '👴 Adulto mayor', '🧒 Niño/Bebé', '🧫 Renal/diálisis'].map(f => (
              <MockButton key={f} demo={demo} small variant="ghost">{f}</MockButton>
            ))}
          </div>
          <div style={{ marginTop: 10 }}><MockButton demo={demo} variant="primary" small>🔍 Diagnosticar</MockButton></div>
        </Maqueta>
      </Paso>
      <Paso n={2} titulo="Leer el resultado">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Verás un <strong>diagnóstico presuntivo</strong>, las advertencias de seguridad y los
          productos <strong>disponibles en stock</strong>. Puedes seleccionar productos y enviarlos al POS.
        </p>
        <Maqueta caption="Acciones del resultado.">
          <MockToolbar>
            <MockButton demo={demo} variant="ghost" small>Seleccionar todo</MockButton>
            <MockButton demo={demo} variant="primary" small>🛒 Enviar selección al POS (3)</MockButton>
          </MockToolbar>
        </Maqueta>
      </Paso>
    </div>
  );
}

// ── Tutoriales guiados (tutorials) ──────────────────────────────────────────
export function ManualTutoriales({ toast }) {
  const demo = useManualDemo(toast);
  return (
    <div>
      <Callout tone="info" title="En una frase">
        Los Tutoriales guiados te enseñan trabajando sobre la pantalla real: te llevan de la mano paso a
        paso dentro de cada módulo. (Estos manuales, en cambio, explican y muestran maquetas.)
      </Callout>
      <Paso n={1} titulo="Empezar">
        <Maqueta caption="Botones de la cabecera.">
          <MockToolbar>
            <MockButton demo={demo} variant="primary" small>Iniciar flujo completo</MockButton>
            <MockButton demo={demo} variant="ghost" small>Abrir POS</MockButton>
          </MockToolbar>
        </Maqueta>
      </Paso>
      <Paso n={2} titulo="Los recorridos">
        <p style={{ fontSize: 13, lineHeight: 1.6 }}>
          Cada recorrido es una misión con pasos. Pulsa <strong>Guiarme paso a paso</strong> para el
          recorrido completo, o <strong>Guiar este paso</strong> para uno puntual. El sistema resalta
          el elemento real y te dice qué hacer.
        </p>
        <Callout tone="tip">Ideal para capacitar a un cajero nuevo: aprende haciendo, sobre datos reales.</Callout>
      </Paso>
    </div>
  );
}
