import * as Shared from '../../core/shared.jsx';
import {
  useManualDemo, Maqueta, Paso, Lista, Callout,
  MockField, MockToolbar, MockButton, MockTable, MockKpi, MockBadge,
} from '../manualKit.jsx';

const { React } = Shared;

// Maquetas representativas por TIPO de aplicación. Las microapps son en su
// mayoría tableros analíticos (y varias están en preparación), así que las
// maquetas son ilustrativas del tipo de pantalla, no un calco de controles
// específicos que podrían no existir aún.
function MockupPorTipo({ tipo, demo }) {
  if (tipo === 'chat') {
    return (
      <Maqueta caption="Así se conversa con la app.">
        <div style={{ display: 'grid', gap: 8, maxWidth: 460 }}>
          <div style={{ alignSelf: 'flex-end', background: 'var(--primary)', color: '#fff', padding: '8px 12px', borderRadius: '12px 12px 2px 12px', fontSize: 12.5, maxWidth: '80%' }}>
            ¿Cuánto vendí de amoxicilina este mes?
          </div>
          <div style={{ alignSelf: 'flex-start', background: 'var(--panel-2, rgba(120,130,150,.12))', padding: '8px 12px', borderRadius: '12px 12px 12px 2px', fontSize: 12.5, maxWidth: '85%' }}>
            En julio vendiste <strong>142 unidades</strong> de amoxicilina 500mg por <strong>S/ 596.40</strong>. Es un 12% más que junio.
          </div>
          <div style={{ display: 'flex', gap: 6, border: '1.5px solid var(--line)', borderRadius: 8, padding: '7px 10px' }}>
            <span className="muted" style={{ flex: 1, fontSize: 12.5 }}>Escribe tu pregunta…</span>
            <MockButton demo={demo} small variant="primary">Enviar</MockButton>
          </div>
        </div>
      </Maqueta>
    );
  }
  if (tipo === 'map') {
    return (
      <Maqueta caption="Vista de mapa con competencia y zonas.">
        <div style={{ position: 'relative', height: 160, borderRadius: 10, background: 'linear-gradient(135deg, rgba(75,159,255,.18), rgba(48,164,108,.15))', border: '1.5px solid var(--line)', overflow: 'hidden' }}>
          {[['📍', '20%', '30%'], ['📍', '55%', '55%'], ['🏥', '72%', '25%'], ['💊', '40%', '70%']].map(([ic, l, t], i) => (
            <span key={i} style={{ position: 'absolute', left: l, top: t, fontSize: 20 }}>{ic}</span>
          ))}
          <div style={{ position: 'absolute', bottom: 8, left: 8, background: 'var(--panel-bg,#fff)', border: '1px solid var(--line)', borderRadius: 8, padding: '4px 8px', fontSize: 11 }}>
            💊 Tu botica · 📍 Competencia · 🏥 Establecimiento
          </div>
        </div>
      </Maqueta>
    );
  }
  if (tipo === 'search') {
    return (
      <Maqueta caption="Buscador con resultados y equivalencias.">
        <div style={{ display: 'grid', gap: 8, maxWidth: 460 }}>
          <div style={{ display: 'flex', gap: 6, border: '1.5px solid var(--line)', borderRadius: 8, padding: '7px 10px' }}>
            <span style={{ opacity: .5 }}>🔎</span>
            <span className="muted" style={{ flex: 1, fontSize: 12.5 }}>paracetamol…</span>
          </div>
          <MockTable
            columns={['Producto', 'Principio activo', 'Equivalencia']}
            rows={[
              ['Panadol 500mg', 'Paracetamol', <MockBadge tone="info">Marca</MockBadge>],
              ['Paracetamol MK', 'Paracetamol', <MockBadge tone="ok">Genérico</MockBadge>],
            ]}
          />
        </div>
      </Maqueta>
    );
  }
  // Por defecto: tablero analítico (KPIs + filtro + mini-gráfico).
  return (
    <Maqueta caption="Tablero con indicadores y filtro de periodo.">
      <MockToolbar>
        <MockField label="Periodo" type="select" value="Este mes" demo={demo} />
        <MockButton demo={demo} small variant="ghost">Exportar</MockButton>
      </MockToolbar>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', margin: '10px 0' }}>
        <MockKpi label="Indicador principal" value="S/ 18.4k" tone="ok" />
        <MockKpi label="Variación" value="+12%" tone="ok" />
        <MockKpi label="A vigilar" value="7" tone="warning" />
      </div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: 70, padding: '0 4px' }}>
        {[40, 65, 50, 80, 72, 95, 60].map((h, i) => (
          <div key={i} style={{ flex: 1, height: `${h}%`, background: 'var(--primary)', opacity: .35 + h / 200, borderRadius: '4px 4px 0 0' }} />
        ))}
      </div>
    </Maqueta>
  );
}

// Manual paramétrico para las aplicaciones (microapps): usa el resumen y las
// funcionalidades del catálogo + una maqueta según su tipo.
export function ManualApp({ manual, toast }) {
  const demo = useManualDemo(toast);
  if (!manual) return null;
  const tipo = manual.mockup || 'dashboard';

  return (
    <div>
      <Callout tone="info" title="En una frase">{manual.summary}</Callout>

      <Paso n={1} titulo="Cómo se abre">
        <Lista items={[
          'Esta es una aplicación instalable. Aparece en el menú porque está instalada y activa en tu negocio.',
          { t: 'Desde el menú lateral', d: `entra a "${manual.title}" en la sección de Análisis.` },
          { t: 'Gestión', d: 'puedes pausarla o desinstalarla desde Aplicaciones (MicroHub).' },
        ]} />
      </Paso>

      <Paso n={2} titulo="Cómo se ve y se usa">
        <MockupPorTipo tipo={tipo} demo={demo} />
      </Paso>

      {!!(manual.features || []).length && (
        <Paso n={3} titulo="Qué te ofrece">
          <Lista items={manual.features.map(f => ({ t: f.t, d: f.d }))} />
        </Paso>
      )}

      <Callout tone="tip">
        Las aplicaciones se actualizan con el tiempo. Si una función todavía no aparece, es que está en
        preparación: vuelve a revisar más adelante.
      </Callout>
    </div>
  );
}
