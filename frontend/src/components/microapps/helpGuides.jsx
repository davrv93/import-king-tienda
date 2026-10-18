import React, { useState } from 'react';
import { Button } from '../../core/shared.jsx';
import { Modal } from '../ui.jsx';

// ══════════════════════════════════════════════════════════════════════════
// HelpGuide — el "¿cómo funciona?" de cada microapp del hub.
// Un botón ❓ en la cabecera abre un modal con: qué hace la app, pasos de uso
// (timeline), cómo INTERPRETAR los resultados (semántica de colores/badges) y
// de dónde salen los datos. Es la guía oficial de interpretación para el
// usuario final — complementa la lupa 🔍 (trazabilidad por indicador).
// ══════════════════════════════════════════════════════════════════════════

const GUIDES = {
  'analytics-360': {
    icon: '📊', name: 'Analítica 360', tagline: 'El diagnóstico integral de tu negocio: qué va bien, dónde pierdes plata y qué hacer primero.',
    steps: [
      { icon: '📥', title: 'Alimenta tus datos', text: 'La app analiza automáticamente tus ventas, productos e inventario reales. Mientras más historia tengas cargada (ideal: 1 año o más), más precisas las conclusiones.' },
      { icon: '🤖', title: 'Lee las Conclusiones', text: 'La pestaña "Conclusiones" resume tu negocio en frases con cifras: crecimiento, margen, capital atrapado. "Qué hacer primero" ordena las 3 acciones de mayor impacto.' },
      { icon: '🔮', title: 'Revisa el Pronóstico', text: 'Proyección de ventas a 3 meses con un rango de confianza, y demanda por producto a 30 días con compra sugerida — úsala para planificar tus pedidos.' },
      { icon: '⚠️', title: 'Atiende los Hallazgos', text: 'Sobrestock, stock muerto, vencimientos y estrellas falsas, cada uno con evidencia y acción recomendada. Trabaja primero los de severidad ALTA.' },
      { icon: '💬', title: 'Pregunta al Asistente', text: 'Escribe en tus palabras ("¿cuánto tengo inmovilizado?") y responde con TUS cifras. Ideal para dudas rápidas sin navegar pestañas.' },
    ],
    interpret: [
      { tone: 'var(--success)', label: 'Verde', text: 'saludable o fortaleza — mantén el rumbo' },
      { tone: 'var(--warning)', label: 'Ámbar', text: 'atención — revísalo esta semana' },
      { tone: 'var(--danger)', label: 'Rojo', text: 'urgente — plata en riesgo hoy' },
      { tone: 'var(--info)', label: '🤖 IA', text: 'redactado por IA usando SOLO tus indicadores calculados' },
    ],
    source: 'Ventas, productos e inventario de tu sistema (se excluyen ventas anuladas). El margen usa el costo registrado en tu catálogo.',
  },
  'bi-commercial': {
    icon: '📈', name: 'BI Comercial', tagline: 'Tu tablero comercial del día a día: cuánto vendes, cuándo y qué.',
    steps: [
      { icon: '🗓️', title: 'Elige el periodo', text: 'Arriba a la derecha (3, 6, 12 o 24 meses). Cada KPI compara automáticamente contra el periodo anterior de igual duración: las flechas ▲▼ te dicen si mejoras.' },
      { icon: '📊', title: 'Recorre las pestañas', text: 'Tendencia (evolución mensual), Categorías (qué familias venden más), Productos (tu top por ingreso y margen) y Horarios (horas y días pico para turnos y ofertas).' },
      { icon: '🎯', title: 'Ajusta tu referencia', text: 'En Aplicaciones → BI Comercial → configuración puedes definir un nivel de venta de referencia. El tablero te muestra el avance contra el ritmo esperado del mes.' },
      { icon: '📄', title: 'Comparte el Informe del mes', text: 'La pestaña "Informe del mes" genera un resumen listo para WhatsApp con tus cifras y comentario del analista IA. Botón Copiar y pégalo donde quieras.' },
    ],
    interpret: [
      { tone: 'var(--success)', label: '▲ verde', text: 'subió vs el periodo anterior' },
      { tone: 'var(--danger)', label: '▼ rojo', text: 'bajó vs el periodo anterior' },
      { tone: 'var(--info)', label: 'Ticket promedio', text: 'venta ÷ tickets: si sube, cada cliente compra más por visita' },
      { tone: 'var(--warning)', label: 'Margen', text: 'utilidad ÷ ingreso: sano en una tienda ≈ 25–35%' },
    ],
    source: 'Tus ventas reales (excluye anuladas). Horarios usan la hora exacta de cada ticket.',
  },
  profitability: {
    icon: '💹', name: 'Rentabilidad y Portafolio', tagline: 'Dónde ganas de verdad — y cuánta plata extra puedes capturar con precios bien puestos.',
    steps: [
      { icon: '💡', title: 'Empieza por Oportunidades', text: 'El número grande verde es utilidad ADICIONAL por mes identificada: subiendo precios de margen flaco (alzas ≤15%) y corrigiendo productos vendidos en pérdida.' },
      { icon: '🏷️', title: 'Aplica los precios sugeridos', text: 'La tabla te da precio actual → sugerido y cuánto ganas al mes con tu venta real. Empieza por los primeros (mayor ganancia). Ajusta el precio en tu catálogo.' },
      { icon: '🩸', title: 'Corrige las pérdidas', text: 'Productos con margen negativo: primero VERIFICA el costo si sale el badge ⚠ (margen peor que -100% casi siempre es costo por caja vs precio por unidad). Si el costo es real, sube al precio mínimo o retíralo.' },
      { icon: '📊', title: 'Audita por dimensión', text: 'Pestañas Productos / Categorías / Proveedores: utilidad y margen de cada uno. GMROI te dice cuántos soles de utilidad genera cada sol invertido en inventario (bueno: ≥3).' },
    ],
    interpret: [
      { tone: 'var(--success)', label: 'Estrella', text: 'margen ≥30% y rota — protégelo con stock' },
      { tone: 'var(--warning)', label: 'Estrella falsa', text: 'vende mucho pero deja <15% — candidato a ajuste de precio' },
      { tone: 'var(--danger)', label: 'Pérdida', text: 'precio < costo: cada venta te quita plata' },
      { tone: 'var(--warning)', label: '⚠ verificar costo', text: 'margen imposible → probable error de registro, no subas precio a ciegas' },
    ],
    source: 'Ventas de los últimos 90 días × costos y precios de tu catálogo. La ganancia estimada usa tu venta mensual REAL, no supuestos.',
  },
  'inventory-guardian': {
    icon: '🛡️', name: 'Guardián de Inventario', tagline: 'Cuánta plata tienes atrapada en el anaquel y qué productos están por dejarte sin venta.',
    steps: [
      { icon: '💰', title: 'Mira el dinero en juego', text: 'El número grande = capital inmovilizado (stock que no rota) + venta mensual en riesgo por quiebres. Es la plata que puedes recuperar o proteger.' },
      { icon: '🎯', title: 'Ejecuta el plan de acción', text: 'Tres jugadas con su impacto en soles: liquidar stock muerto, congelar compras con sobrestock y reponer quiebres. Están ordenadas: haz la primera hoy.' },
      { icon: '📋', title: 'Trabaja las listas', text: 'Pestañas Sobrestock / Quiebre / Stock muerto / Baja rotación, ordenadas por capital. "Cobertura" = meses que te dura el stock al ritmo actual de venta.' },
      { icon: '🔁', title: 'Repite cada semana', text: 'El semáforo se recalcula con tus ventas al día. Un vistazo semanal evita que el capital se vuelva a acumular.' },
    ],
    interpret: [
      { tone: 'var(--danger)', label: 'Stock muerto', text: 'sin venta hace +90 días — remata, traslada o devuelve' },
      { tone: 'var(--warning)', label: 'Sobrestock', text: 'más de 6 meses de cobertura — no lo recompres' },
      { tone: 'var(--danger)', label: 'Quiebre', text: 'en o bajo stock mínimo — repón antes de perder ventas' },
      { tone: 'var(--info)', label: 'Baja rotación', text: '3–6 meses de cobertura — ajusta el próximo pedido' },
    ],
    source: 'Stock y costos de tu catálogo cruzados con la velocidad de venta real de los últimos 90 días.',
  },
  'expiry-guardian': {
    icon: '⏳', name: 'Guardián de Vencimientos', tagline: 'Convierte mermas en venta: cuánto perderás si no actúas y cuánto rescatas con remate.',
    steps: [
      { icon: '💸', title: 'Dos números que importan', text: '"Perderás esto si no actúas" = costo de lo que vencerá sin venderse. "Recuperable con remate" = lo que salvas vendiendo con el descuento sugerido. Vendido con descuento es plata; vencido es pérdida total.' },
      { icon: '🔥', title: 'Remata lo urgente HOY', text: 'El plan de rescate prioriza lotes que vencen en ≤7 días: mostrador, descuento sugerido y prioridad FEFO en caja (primero en vencer, primero en salir).' },
      { icon: '🏷️', title: 'Promociona lo próximo', text: 'Lotes de 8–30 días: descuento moderado (15–25%), exhibición visible, o negocia canje/devolución con tu proveedor ANTES del vencimiento.' },
      { icon: '📆', title: 'Cambia el horizonte', text: 'Selector de 30 a 180 días para planificar. Cada lote muestra unidades en riesgo (lo que NO alcanzarás a vender al ritmo actual) y su pérdida estimada.' },
    ],
    interpret: [
      { tone: 'var(--danger)', label: 'ALTA', text: 'vence en ≤7 días — acción hoy' },
      { tone: 'var(--warning)', label: 'MEDIA', text: 'vence en ≤30 días — planifica la promo' },
      { tone: 'var(--info)', label: 'BAJA', text: 'hay tiempo — vigilar con FEFO' },
      { tone: 'var(--success)', label: 'Recuperable', text: 'unidades en riesgo × precio rematado' },
    ],
    source: 'Lotes con vencimiento de tu inventario × velocidad de venta diaria real (90 días) de cada producto.',
  },
  'risk-audit': {
    icon: '🔒', name: 'Riesgos y Auditoría', tagline: 'Cuánta plata se te fuga por descuentos, precios mal puestos y caja — con evidencia.',
    steps: [
      { icon: '🕳️', title: 'La fuga estimada', text: 'El número grande suma tres goteras: descuentos otorgados + pérdidas por vender bajo costo + descuadres de caja, en el periodo elegido (7/30/90 días).' },
      { icon: '🚨', title: 'Revisa las alertas por severidad', text: 'Anulaciones repetidas, ventas fuera de horario, cajeros que concentran anulaciones… Cada alerta trae su evidencia (cifras y ejemplos). Empieza por las rojas.' },
      { icon: '🗣️', title: 'Conversa, no acuses', text: 'La mayoría de fugas se corta con reglas claras: tope de descuento por cajero, arqueo diario y precios mínimos. Usa la evidencia como punto de partida, no como veredicto.' },
      { icon: '📉', title: 'Compara periodos', text: 'Baja a 7 días para el pulso semanal, sube a 90 para ver patrones. La fuga ideal tiende a cero.' },
    ],
    interpret: [
      { tone: 'var(--danger)', label: 'Riesgo alto', text: 'hay al menos una alerta grave — actúa hoy' },
      { tone: 'var(--warning)', label: 'Riesgo medio', text: 'patrones a corregir esta semana' },
      { tone: 'var(--success)', label: 'Sin anomalías', text: 'operación limpia en el periodo' },
      { tone: 'var(--info)', label: 'Anulaciones', text: 'se listan aparte: pueden ser legítimas, revisa el motivo' },
    ],
    source: 'Tus ventas, líneas de venta, costos de catálogo y cierres de caja del periodo.',
  },
  'geomarket-google': {
    icon: '📍', name: 'GeoMarket Google', tagline: 'Tu mercado con precisión Google: rivales con reseñas reales, sus horarios, y las horas donde la demanda no tiene a dónde más ir.',
    steps: [
      { icon: '📍', title: 'Ubica tu botica (una vez)', text: 'Escribe tu dirección con distrito (ej.: Alameda del Corregidor 2957, La Molina) y guarda — Google la geocodifica exacto. Si tu empresa tiene dirección registrada, la app la sugiere sola.' },
      { icon: '🎯', title: 'Lee tu score', text: '0–100 con desglose visible: demanda de la zona (salud, supermercados) menos competencia — aquí los rivales FUERTES (rating ≥4★ con ≥50 reseñas) pesan doble, porque un rival bien calificado te quita más clientes que tres mal calificados.' },
      { icon: '⚔️', title: 'Estudia a tus rivales', text: 'Cada rival con su rating, número de reseñas, distancia, si está ABIERTO ahora y su horario de hoy — datos oficiales de Google. Link directo para verlo en Google Maps.' },
      { icon: '⏰', title: 'Aprovecha las ventanas de oportunidad', text: 'Cruzamos TUS horas de mayor venta (90 días reales) con los horarios de tus rivales: si a las 21h vendes fuerte y dos rivales grandes cierran, esa hora es tuya — refuerza personal y stock.' },
      { icon: '📑', title: 'Genera el estudio de mercado', text: 'Botón "Generar estudio": zona + rivales + tus ventas reales, redactado por un consultor IA con la jugada recomendada. Copiable para tu socio o el banco.' },
    ],
    interpret: [
      { tone: 'var(--success)', label: 'Score ≥70', text: 'punto defendible — crece desde aquí' },
      { tone: 'var(--warning)', label: 'Rival fuerte', text: '≥4★ y ≥50 reseñas: el que te quita clientes de verdad' },
      { tone: 'var(--danger)', label: '🔥 Calor / 🚗 Tráfico', text: 'rojo = más farmacias juntas o vías más congestionadas ahora (Google en vivo)' },
      { tone: 'var(--info)', label: '🛡️ Seguridad', text: 'denuncias REALES de la PNP (Mapa del Delito, MININTER) a 1 km, por tipo y turno' },
    ],
    source: 'Google Maps Platform (Places, Directions con tráfico en vivo, Static Maps) desde el servidor — la clave nunca llega a tu navegador — + Mapa del Delito oficial de la PNP (MININTER) + tus ventas reales de 90 días.',
  },
  geomarket: {
    icon: '🗺️', name: 'GeoMarket OSM', tagline: 'Tu mercado visto en el mapa: competencia real, demanda de la zona y dónde crecer.',
    steps: [
      { icon: '📍', title: 'Configura tu ubicación (una vez)', text: 'Busca tu dirección o pega coordenadas de Google Maps (clic derecho sobre tu local → copiar). Todo el análisis gira alrededor de ese punto.' },
      { icon: '🎯', title: 'Lee tu score de potencial', text: '0–100: parte de 50 y suma demanda (centros de salud, colegios, mercados) y flujo peatonal (paraderos, bancos, comida), resta competencia (las cadenas pesan más). La lupa 🔍 muestra tu desglose exacto.' },
      { icon: '📡', title: 'Explora el radar y los cuadrantes', text: 'Radar: tu botica al centro, competencia en rojo, salud en azul (anillos = 500 m / 1 km / 2 km). Cuadrantes: hacia qué dirección hay menos farmacias — ideal para volantear o delivery.' },
      { icon: '🚀', title: 'Aprovecha las zonas de expansión', text: 'Centros de salud SIN farmacia a menos de 400 m: candidatos para un segundo local, convenios o reparto dirigido.' },
      { icon: '📑', title: 'Genera el Estudio de Mercado', text: 'Botón "Generar estudio": cruza la zona con TUS ventas reales y un analista IA lo interpreta con recomendaciones. Copiable para compartir con tu socio o banco.' },
    ],
    interpret: [
      { tone: 'var(--success)', label: 'Score ≥70', text: 'punto fuerte — defiéndelo y crece desde ahí' },
      { tone: 'var(--warning)', label: 'Score 40–69', text: 'competitivo — diferénciate por servicio y disponibilidad' },
      { tone: 'var(--danger)', label: 'Score <40', text: 'zona saturada — evalúa delivery/expansión hacia el cuadrante libre' },
      { tone: 'var(--info)', label: 'Datos OSM', text: 'OpenStreetMap real, con caché de 24 h — puede faltar algún local no mapeado' },
    ],
    source: 'OpenStreetMap (competencia, salud, flujo peatonal) + tus ventas reales de 90 días para el estudio.',
  },
};

function StepRow({ n, icon, title, text, last }) {
  return (
    <div style={{ display: 'flex', gap: 12 }}>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
        <div style={{
          width: 30, height: 30, borderRadius: 999, flexShrink: 0,
          background: 'var(--primary-bg, rgba(6,122,111,.1))', border: '2px solid var(--primary)',
          display: 'grid', placeItems: 'center', fontSize: 12.5, fontWeight: 800, color: 'var(--primary)',
        }}>{n}</div>
        {!last && <div style={{ width: 2, flex: 1, background: 'var(--line)', margin: '4px 0' }} />}
      </div>
      <div style={{ paddingBottom: last ? 0 : 16 }}>
        <strong style={{ fontSize: 13.5 }}>{icon} {title}</strong>
        <p style={{ fontSize: 12.5, margin: '3px 0 0', lineHeight: 1.55, color: 'var(--text-2, var(--text))' }}>{text}</p>
      </div>
    </div>
  );
}

/** Botón ❓ + modal guía. Uso: <HelpButton slug="geomarket" /> en la cabecera de la vista. */
export function HelpButton({ slug }) {
  const [open, setOpen] = useState(false);
  const g = GUIDES[slug];
  if (!g) return null;

  return (
    <>
      <Button size="sm" onClick={() => setOpen(true)} title={`Cómo funciona ${g.name}`}>❓ Cómo funciona</Button>
      <Modal
        open={open}
        title={`${g.icon} ${g.name} · Guía rápida`}
        width="md"
        onClose={() => setOpen(false)}
        footer={(
          <div className="btn-row">
            <Button variant="primary" onClick={() => setOpen(false)}>¡Entendido!</Button>
          </div>
        )}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Qué hace por ti */}
          <div style={{
            padding: '12px 14px', borderRadius: 12, fontSize: 13.5, lineHeight: 1.5, fontWeight: 600,
            background: 'var(--primary-bg, rgba(6,122,111,.07))', border: '1px solid var(--primary-border, var(--line))',
          }}>
            {g.tagline}
          </div>

          {/* Pasos */}
          <div>
            <div style={{ fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: .4, color: 'var(--muted)', marginBottom: 10 }}>
              Cómo usarla, paso a paso
            </div>
            {g.steps.map((s, i) => (
              <StepRow key={i} n={i + 1} icon={s.icon} title={s.title} text={s.text} last={i === g.steps.length - 1} />
            ))}
          </div>

          {/* Cómo interpretar */}
          <div>
            <div style={{ fontSize: 11.5, fontWeight: 700, textTransform: 'uppercase', letterSpacing: .4, color: 'var(--muted)', marginBottom: 8 }}>
              Cómo leer los resultados
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8 }}>
              {g.interpret.map((it, i) => (
                <div key={i} style={{
                  display: 'flex', gap: 8, alignItems: 'flex-start', padding: '8px 10px',
                  borderRadius: 10, border: '1px solid var(--line)', background: 'var(--panel-2, transparent)', fontSize: 12,
                }}>
                  <span style={{
                    flexShrink: 0, fontSize: 10.5, fontWeight: 800, color: '#fff', background: it.tone,
                    borderRadius: 999, padding: '2px 9px', marginTop: 1, whiteSpace: 'nowrap',
                  }}>{it.label}</span>
                  <span style={{ lineHeight: 1.45 }}>{it.text}</span>
                </div>
              ))}
            </div>
          </div>

          {/* Fuente + trazabilidad */}
          <div style={{ padding: '10px 12px', borderRadius: 10, background: 'var(--panel-2, transparent)', border: '1px dashed var(--line-strong, var(--line))' }}>
            <div style={{ fontSize: 12, lineHeight: 1.5 }}>
              <strong>📡 De dónde salen los datos:</strong> {g.source}
            </div>
            <div className="muted" style={{ fontSize: 11.5, marginTop: 5, lineHeight: 1.5 }}>
              🔍 ¿Dudas de un número específico? Toca la <strong>lupa</strong> junto a cualquier indicador: verás su fórmula, los datos base y podrás pedir una explicación a la IA.
            </div>
          </div>
        </div>
      </Modal>
    </>
  );
}
