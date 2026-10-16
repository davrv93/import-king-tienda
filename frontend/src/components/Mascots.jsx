/**
 * Sistema de Mascotas de PigFactSalud
 * Cada mascota tiene su propio diseño y personalidad
 */

const SVG_STYLE = { display: 'block' };

export const MASCOTS = {
  // Mascota del vertical MARKET (minimarket) — llama andina lila/dorada,
  // a juego con la identidad del login market. La declara verticals/market.js.
  kipu: {
    id: 'kipu',
    name: 'Kipu',
    description: 'Llama andina, contadora de la tienda',
    color: '#7a68c9',
    emoji: '🦙',
    Component: ({ size = 64 }) => (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={SVG_STYLE}>
        {/* Silueta única cuerpo+cuello+cabeza con contorno definido */}
        <path
          d="M22 78
             Q20 62 30 56
             L52 54
             L52 30
             Q52 16 63 15
             Q75 14 76 26
             L76 40
             Q78 54 72 58
             L74 62
             Q80 66 78 74
             Q76 82 64 84
             L34 84
             Q23 84 22 78 Z"
          fill="#cbc0f0"
          stroke="#4a3a8c"
          strokeWidth="3"
          strokeLinejoin="round"
        />
        {/* Orejas con interior rosado */}
        <path d="M55 16 Q53 6 58 4 Q62 7 61 15 Z" fill="#cbc0f0" stroke="#4a3a8c" strokeWidth="2.6" strokeLinejoin="round" />
        <path d="M70 15 Q70 5 75 4 Q79 8 76 16 Z" fill="#cbc0f0" stroke="#4a3a8c" strokeWidth="2.6" strokeLinejoin="round" />
        <path d="M57 13 Q56.5 8 58.5 6.5 Q60 9 59.5 13 Z" fill="#e8a0b4" />
        <path d="M72 12 Q72.5 8 74.5 6.8 Q76 10 74.5 13 Z" fill="#e8a0b4" />
        {/* Mechón de lana */}
        <path d="M60 14 Q63 8 68 13" stroke="#4a3a8c" strokeWidth="2.4" strokeLinecap="round" fill="none" />
        {/* Ojos con brillo */}
        <circle cx="60" cy="26" r="2.6" fill="#2a2140" />
        <circle cx="70" cy="26" r="2.6" fill="#2a2140" />
        <circle cx="61" cy="25" r="0.9" fill="#fff" />
        <circle cx="71" cy="25" r="0.9" fill="#fff" />
        {/* Mejillas y sonrisa */}
        <circle cx="56.5" cy="31" r="2.4" fill="#e8a0b4" opacity="0.75" />
        <circle cx="73.5" cy="31" r="2.4" fill="#e8a0b4" opacity="0.75" />
        <path d="M62 33 Q65 35.5 68 33" stroke="#2a2140" strokeWidth="2" fill="none" strokeLinecap="round" />
        {/* Manta dorada con flecos y greca andina */}
        <path d="M30 58 L58 58 L60 76 L30 76 Q26 68 30 58 Z" fill="#d9ae4f" stroke="#4a3a8c" strokeWidth="2.6" strokeLinejoin="round" />
        <path d="M33 64 L56 64 M34 70 L57 70" stroke="#fdf3dd" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M36 67 L39 67 M43 67 L46 67 M50 67 L53 67" stroke="#b3122e" strokeWidth="2.2" strokeLinecap="round" />
        <path d="M31 76 L31 80 M38 76 L38 81 M45 76 L45 81 M52 76 L52 81 M58 76 L58 80" stroke="#d9ae4f" strokeWidth="2.4" strokeLinecap="round" />
        {/* Patas con pezuñas */}
        <path d="M30 84 L30 93 Q30 96 33 96 L35 96 L35 84 Z" fill="#b7a9ea" stroke="#4a3a8c" strokeWidth="2.4" strokeLinejoin="round" />
        <path d="M42 84 L42 93 Q42 96 45 96 L47 96 L47 84 Z" fill="#b7a9ea" stroke="#4a3a8c" strokeWidth="2.4" strokeLinejoin="round" />
        <path d="M56 84 L56 93 Q56 96 59 96 L61 96 L61 84 Z" fill="#b7a9ea" stroke="#4a3a8c" strokeWidth="2.4" strokeLinejoin="round" />
        <path d="M66 84 L66 93 Q66 96 69 96 L71 96 L71 84 Z" fill="#b7a9ea" stroke="#4a3a8c" strokeWidth="2.4" strokeLinejoin="round" />
        {/* Colita */}
        <circle cx="24" cy="62" r="5" fill="#cbc0f0" stroke="#4a3a8c" strokeWidth="2.6" />
      </svg>
    ),
  },
  saludsito: {
    id: 'saludsito',
    name: 'Saludsito',
    description: 'Amigable y accesible',
    color: '#10b981',
    Component: ({ size = 64 }) => (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={SVG_STYLE}>
        {/* Cuerpo */}
        <circle cx="50" cy="60" r="30" fill="#10b981" opacity="0.9" />
        {/* Cabeza */}
        <circle cx="50" cy="30" r="22" fill="#34d399" />
        {/* Ojos */}
        <circle cx="42" cy="26" r="4" fill="#1f2937" />
        <circle cx="58" cy="26" r="4" fill="#1f2937" />
        <circle cx="43" cy="24" r="1.5" fill="#fff" />
        <circle cx="59" cy="24" r="1.5" fill="#fff" />
        {/* Sonrisa */}
        <path d="M 42 32 Q 50 36 58 32" stroke="#1f2937" strokeWidth="2" fill="none" strokeLinecap="round" />
        {/* Cruz médica */}
        <g transform="translate(50, 60)">
          <rect x="-3" y="-12" width="6" height="24" fill="#fff" />
          <rect x="-12" y="-3" width="24" height="6" fill="#fff" />
        </g>
      </svg>
    ),
  },
  farmabot: {
    id: 'farmabot',
    name: 'FarmaBot',
    description: 'Moderno y tecnológico',
    color: '#3b82f6',
    Component: ({ size = 64 }) => (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={SVG_STYLE}>
        {/* Cabeza robot */}
        <rect x="25" y="15" width="50" height="45" rx="5" fill="#3b82f6" />
        {/* Antenas */}
        <line x1="35" y1="15" x2="35" y2="5" stroke="#3b82f6" strokeWidth="3" />
        <circle cx="35" cy="3" r="3" fill="#3b82f6" />
        <line x1="65" y1="15" x2="65" y2="5" stroke="#3b82f6" strokeWidth="3" />
        <circle cx="65" cy="3" r="3" fill="#3b82f6" />
        {/* Pantalla */}
        <rect x="30" y="25" width="40" height="25" rx="3" fill="#60a5fa" />
        {/* Píxeles */}
        <circle cx="38" cy="32" r="2" fill="#1f2937" />
        <circle cx="50" cy="32" r="2" fill="#1f2937" />
        <circle cx="62" cy="32" r="2" fill="#1f2937" />
        <circle cx="38" cy="43" r="2" fill="#1f2937" />
        <circle cx="62" cy="43" r="2" fill="#1f2937" />
        {/* Cuerpo */}
        <rect x="30" y="63" width="40" height="25" rx="3" fill="#60a5fa" />
        {/* Botones */}
        <circle cx="40" cy="75" r="3" fill="#1f2937" />
        <circle cx="60" cy="75" r="3" fill="#1f2937" />
      </svg>
    ),
  },
  saludbot: {
    id: 'saludbot',
    name: 'SaludBot',
    description: 'Experto y confiable',
    color: '#8b5cf6',
    Component: ({ size = 64 }) => (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={SVG_STYLE}>
        {/* Cabeza */}
        <circle cx="50" cy="35" r="25" fill="#8b5cf6" />
        {/* Sombrero de doctor */}
        <rect x="35" y="8" width="30" height="4" rx="2" fill="#1f2937" />
        <circle cx="50" cy="12" r="6" fill="#1f2937" />
        {/* Cara */}
        <circle cx="42" cy="32" r="4" fill="#fff" />
        <circle cx="58" cy="32" r="4" fill="#fff" />
        <circle cx="42" cy="32" r="2" fill="#1f2937" />
        <circle cx="58" cy="32" r="2" fill="#1f2937" />
        {/* Bigote */}
        <path d="M 42 40 Q 50 43 58 40" stroke="#1f2937" strokeWidth="2" fill="none" strokeLinecap="round" />
        {/* Cuerpo con bata */}
        <path d="M 35 58 L 30 95 L 70 95 L 65 58" fill="#e5e7eb" />
        {/* Botones */}
        <circle cx="50" cy="70" r="2.5" fill="#1f2937" />
        <circle cx="50" cy="80" r="2.5" fill="#1f2937" />
      </svg>
    ),
  },
  botsalud: {
    id: 'botsalud',
    name: 'BotSalud',
    description: 'Dinámico y energético',
    color: '#f59e0b',
    Component: ({ size = 64 }) => (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={SVG_STYLE}>
        {/* Cabeza redonda */}
        <circle cx="50" cy="40" r="28" fill="#f59e0b" />
        {/* Orejas */}
        <circle cx="25" cy="30" r="8" fill="#f59e0b" />
        <circle cx="75" cy="30" r="8" fill="#f59e0b" />
        {/* Cara feliz */}
        <circle cx="41" cy="36" r="5" fill="#1f2937" />
        <circle cx="59" cy="36" r="5" fill="#1f2937" />
        <circle cx="42" cy="34" r="2" fill="#fff" />
        <circle cx="60" cy="34" r="2" fill="#fff" />
        {/* Sonrisa grande */}
        <path d="M 40 46 Q 50 52 60 46" stroke="#1f2937" strokeWidth="2.5" fill="none" strokeLinecap="round" />
        {/* Cuerpo ovalado */}
        <ellipse cx="50" cy="75" rx="20" ry="25" fill="#fbbf24" />
        {/* Corazón en pecho */}
        <path d="M 48 72 L 50 70 L 52 72 L 52 74 L 48 74 Z" fill="#ef4444" />
      </svg>
    ),
  },
  pulso: {
    id: 'pulso',
    name: 'Pulso',
    description: 'Vital y energizante',
    color: '#ef4444',
    Component: ({ size = 64 }) => (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={SVG_STYLE}>
        {/* Círculo del corazón */}
        <circle cx="50" cy="50" r="35" fill="#fee2e2" />
        {/* Línea de pulso */}
        <path
          d="M 20 50 L 30 50 L 35 35 L 40 65 L 45 50 L 55 50 L 60 40 L 65 60 L 70 50 L 80 50"
          stroke="#ef4444"
          strokeWidth="2.5"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {/* Corazón central */}
        <path
          d="M 45 65 C 45 60 42 58 40 58 C 38 58 36 60 36 63 C 36 68 42 72 50 78 C 58 72 64 68 64 63 C 64 60 62 58 60 58 C 58 58 55 60 55 65"
          fill="#ef4444"
        />
      </svg>
    ),
  },
  vitalis: {
    id: 'vitalis',
    name: 'Vitalis',
    description: 'Fuerte y positivo',
    color: '#06b6d4',
    Component: ({ size = 64 }) => (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={SVG_STYLE}>
        {/* Cuerpo escudo */}
        <path
          d="M 50 15 L 30 30 L 30 55 C 30 75 50 90 50 90 C 50 90 70 75 70 55 L 70 30 Z"
          fill="#06b6d4"
        />
        {/* Cara */}
        <circle cx="43" cy="40" r="4" fill="#fff" />
        <circle cx="57" cy="40" r="4" fill="#fff" />
        <circle cx="43" cy="40" r="2" fill="#0f766e" />
        <circle cx="57" cy="40" r="2" fill="#0f766e" />
        {/* Sonrisa */}
        <path d="M 45 48 Q 50 51 55 48" stroke="#fff" strokeWidth="1.5" fill="none" strokeLinecap="round" />
        {/* Poder */}
        <path d="M 50 20 L 52 28 L 60 28 L 54 33 L 56 41 L 50 36 L 44 41 L 46 33 L 40 28 L 48 28 Z" fill="#fbbf24" />
      </svg>
    ),
  },
  biox: {
    id: 'biox',
    name: 'BioX',
    description: 'Científico y preciso',
    color: '#10b981',
    Component: ({ size = 64 }) => (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={SVG_STYLE}>
        {/* Tubo de laboratorio */}
        <rect x="38" y="20" width="24" height="60" rx="4" fill="none" stroke="#10b981" strokeWidth="2" />
        {/* Líquido */}
        <rect x="40" y="55" width="20" height="23" rx="3" fill="#10b981" opacity="0.6" />
        {/* Burbujas */}
        <circle cx="45" cy="50" r="2" fill="#10b981" opacity="0.4" />
        <circle cx="55" cy="45" r="1.5" fill="#10b981" opacity="0.5" />
        <circle cx="48" cy="35" r="1.5" fill="#10b981" opacity="0.3" />
        {/* Tapón */}
        <rect x="42" y="15" width="16" height="6" rx="2" fill="#10b981" />
        {/* Etiqueta */}
        <rect x="42" y="40" width="16" height="8" rx="1" fill="#dcfce7" />
        {/* X en etiqueta */}
        <text x="50" y="46" textAnchor="middle" fontSize="6" fontWeight="bold" fill="#10b981">X</text>
      </svg>
    ),
  },
  zent: {
    id: 'zent',
    name: 'Zent',
    description: 'Zen y equilibrado',
    color: '#14b8a6',
    Component: ({ size = 64 }) => (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={SVG_STYLE}>
        {/* Círculo meditación */}
        <circle cx="50" cy="50" r="38" fill="#f0fdfa" stroke="#14b8a6" strokeWidth="2" />
        {/* Cabeza */}
        <circle cx="50" cy="35" r="18" fill="#14b8a6" />
        {/* Ojos cerrados */}
        <path d="M 42 33 Q 45 35 48 33" stroke="#fff" strokeWidth="2" fill="none" strokeLinecap="round" />
        <path d="M 52 33 Q 55 35 58 33" stroke="#fff" strokeWidth="2" fill="none" strokeLinecap="round" />
        {/* Sonrisa tranquila */}
        <path d="M 45 40 Q 50 42 55 40" stroke="#fff" strokeWidth="1.5" fill="none" strokeLinecap="round" />
        {/* Cuerpo en loto */}
        <ellipse cx="50" cy="62" rx="15" ry="20" fill="#14b8a6" opacity="0.7" />
        {/* Manos en postura zen */}
        <circle cx="38" cy="60" r="4" fill="#14b8a6" />
        <circle cx="62" cy="60" r="4" fill="#14b8a6" />
        {/* Aura */}
        <circle cx="50" cy="50" r="42" fill="none" stroke="#14b8a6" strokeWidth="1" opacity="0.3" />
      </svg>
    ),
  },

  // ── Vertical FRIGORÍFICO ────────────────────────────────────────────────
  // Opciones alusivas al rubro cárnico que pidió el cliente (Informe
  // Ejecutivo 3.6): vaca, cerdo, pierna de pollo y corte de carne.
  charqui: {
    id: 'charqui',
    name: 'Charqui',
    description: 'Vaca del frigorífico',
    color: '#97343f',
    emoji: '🐄',
    Component: ({ size = 64 }) => (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={SVG_STYLE}>
        <circle cx="50" cy="50" r="38" fill="#fdf2f3" stroke="#97343f" strokeWidth="2" />
        {/* Orejas */}
        <ellipse cx="27" cy="42" rx="8" ry="6" fill="#97343f" transform="rotate(-25 27 42)" />
        <ellipse cx="73" cy="42" rx="8" ry="6" fill="#97343f" transform="rotate(25 73 42)" />
        {/* Cabeza */}
        <path d="M 32 44 Q 32 30 50 30 Q 68 30 68 44 L 68 58 Q 68 70 50 70 Q 32 70 32 58 Z" fill="#97343f" />
        {/* Cuernos */}
        <path d="M 36 32 Q 30 24 34 20" stroke="#e3c08b" strokeWidth="4" fill="none" strokeLinecap="round" />
        <path d="M 64 32 Q 70 24 66 20" stroke="#e3c08b" strokeWidth="4" fill="none" strokeLinecap="round" />
        {/* Hocico */}
        <ellipse cx="50" cy="60" rx="15" ry="11" fill="#f5c6cb" />
        <ellipse cx="45" cy="59" rx="2.2" ry="3" fill="#97343f" />
        <ellipse cx="55" cy="59" rx="2.2" ry="3" fill="#97343f" />
        {/* Ojos */}
        <circle cx="42" cy="45" r="3.4" fill="#fff" />
        <circle cx="58" cy="45" r="3.4" fill="#fff" />
        <circle cx="42.6" cy="45.4" r="1.8" fill="#2b1a1c" />
        <circle cx="58.6" cy="45.4" r="1.8" fill="#2b1a1c" />
        {/* Mancha */}
        <ellipse cx="62" cy="37" rx="6" ry="4" fill="#fdf2f3" opacity="0.55" />
      </svg>
    ),
  },

  chancho: {
    id: 'chancho',
    name: 'Tocino',
    description: 'Cerdo del frigorífico',
    color: '#d98a94',
    emoji: '🐖',
    Component: ({ size = 64 }) => (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={SVG_STYLE}>
        <circle cx="50" cy="50" r="38" fill="#fdf4f5" stroke="#d98a94" strokeWidth="2" />
        {/* Orejas */}
        <path d="M 33 34 L 30 22 L 43 30 Z" fill="#d98a94" />
        <path d="M 67 34 L 70 22 L 57 30 Z" fill="#d98a94" />
        {/* Cabeza */}
        <ellipse cx="50" cy="52" rx="24" ry="21" fill="#eba9b2" />
        {/* Hocico */}
        <ellipse cx="50" cy="58" rx="12" ry="9" fill="#d98a94" />
        <ellipse cx="45.5" cy="58" rx="2.2" ry="3.2" fill="#8f4a52" />
        <ellipse cx="54.5" cy="58" rx="2.2" ry="3.2" fill="#8f4a52" />
        {/* Ojos */}
        <circle cx="41" cy="44" r="3.2" fill="#fff" />
        <circle cx="59" cy="44" r="3.2" fill="#fff" />
        <circle cx="41.5" cy="44.4" r="1.7" fill="#2b1a1c" />
        <circle cx="59.5" cy="44.4" r="1.7" fill="#2b1a1c" />
      </svg>
    ),
  },

  pierna: {
    id: 'pierna',
    name: 'Pierna',
    description: 'Pierna de pollo',
    color: '#c2410c',
    emoji: '🍗',
    Component: ({ size = 64 }) => (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={SVG_STYLE}>
        <circle cx="50" cy="50" r="38" fill="#fff5ed" stroke="#c2410c" strokeWidth="2" />
        {/* Carne */}
        <path d="M 38 30 Q 58 22 66 36 Q 74 50 62 58 Q 52 64 44 56 Q 34 46 38 30 Z" fill="#c2410c" />
        <path d="M 44 32 Q 56 28 62 38" stroke="#e8763f" strokeWidth="3" fill="none" strokeLinecap="round" />
        {/* Hueso */}
        <path d="M 46 56 L 34 70" stroke="#f4e6d7" strokeWidth="8" strokeLinecap="round" />
        <circle cx="31" cy="72" r="6" fill="#f4e6d7" />
        <circle cx="36" cy="76" r="5" fill="#f4e6d7" />
        {/* Ojos */}
        <circle cx="48" cy="40" r="3.2" fill="#fff" />
        <circle cx="59" cy="40" r="3.2" fill="#fff" />
        <circle cx="48.5" cy="40.4" r="1.7" fill="#2b1a1c" />
        <circle cx="59.5" cy="40.4" r="1.7" fill="#2b1a1c" />
      </svg>
    ),
  },

  corte: {
    id: 'corte',
    name: 'Bife',
    description: 'Corte de carne',
    color: '#8f2d3a',
    emoji: '🥩',
    Component: ({ size = 64 }) => (
      <svg width={size} height={size} viewBox="0 0 100 100" fill="none" style={SVG_STYLE}>
        <circle cx="50" cy="50" r="38" fill="#fdf2f3" stroke="#8f2d3a" strokeWidth="2" />
        {/* Corte */}
        <path d="M 28 46 Q 30 28 50 26 Q 72 24 74 44 Q 76 64 56 70 Q 34 74 28 46 Z" fill="#8f2d3a" />
        {/* Grasa del borde */}
        <path d="M 28 46 Q 30 28 50 26 Q 62 25 69 32" stroke="#f4e6d7" strokeWidth="5" fill="none" strokeLinecap="round" />
        {/* Marmoleo */}
        <path d="M 44 42 Q 50 40 54 44" stroke="#c56674" strokeWidth="2.4" fill="none" strokeLinecap="round" />
        <path d="M 40 54 Q 48 51 56 55" stroke="#c56674" strokeWidth="2.4" fill="none" strokeLinecap="round" />
        {/* Ojos */}
        <circle cx="45" cy="47" r="3.4" fill="#fff" />
        <circle cx="58" cy="47" r="3.4" fill="#fff" />
        <circle cx="45.5" cy="47.4" r="1.8" fill="#2b1a1c" />
        <circle cx="58.5" cy="47.4" r="1.8" fill="#2b1a1c" />
      </svg>
    ),
  },
};

// Componente selector de mascotas
export function MascotSelector({ value, onChange, label = 'Mascota' }) {
  return (
    <div style={{ display: 'grid', gap: '12px' }}>
      <label style={{ fontSize: '12px', fontWeight: '900', color: '#64748b', textTransform: 'uppercase' }}>
        {label}
      </label>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(80px, 1fr))',
          gap: '10px',
        }}
      >
        {Object.values(MASCOTS).map((mascot) => {
          const isActive = value === mascot.id;
          return (
            <button
              key={mascot.id}
              type="button"
              onClick={() => onChange(mascot.id)}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '8px',
                padding: '10px 8px',
                border: `2px solid ${isActive ? mascot.color : '#dbe3ee'}`,
                borderRadius: '12px',
                background: isActive ? `${mascot.color}15` : '#f8fafc',
                cursor: 'pointer',
                transition: 'all 0.2s',
                fontWeight: '500',
                fontSize: '11px',
              }}
              title={mascot.description}
            >
              <mascot.Component size={48} />
              <span style={{ color: isActive ? mascot.color : '#64748b' }}>{mascot.name}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// Componente para mostrar mascota actual
export function MascotDisplay({ mascotId = 'saludsito', size = 64 }) {
  const mascot = MASCOTS[mascotId] || MASCOTS.saludsito;
  return <mascot.Component size={size} />;
}

// Mascota efectiva de la empresa: la elegida en Configuración manda; si no,
// la del vertical activo (misma resolución que el chatbot en App.jsx). Toda
// vista que "hable" con el usuario debe usar esta, nunca una hardcodeada.
export function companyMascot(activeCompany, verticalAssistant = {}) {
  const id = activeCompany?.mascot || verticalAssistant.mascotId || 'saludsito';
  const info = MASCOTS[id] || MASCOTS.saludsito;
  return {
    id: info.id,
    name: String(activeCompany?.assistantName || '').trim() || verticalAssistant.name || info.name || 'Asistente',
    color: info.color || '#3b82f6',
    emoji: info.emoji || '',
    Component: info.Component,
  };
}

export default MASCOTS;
