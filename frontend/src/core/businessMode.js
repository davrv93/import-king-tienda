import { envVal } from './runtimeEnv.js';
// ══════════════════════════════════════════════════════════════════════════
// Modo de negocio (rubro) del build: 'farmacia' (default) o 'market'.
//
// Se fija en tiempo de compilación vía VITE_BUSINESS_MODE (ver
// frontend/Dockerfile y el servicio docker-compose `frontend-market`), y
// puede sobreescribirse por empresa con `company.businessType` que el
// backend devuelve en /oauth/token, /auth/me y /public/company.
//
// La versión market reutiliza TODO el núcleo comercial (POS, SUNAT,
// inventario, compras, caja, CRM, reportes, IA de negocio) y oculta la capa
// farmacéutica (DIGEMID, receta, tamizaje clínico, formatos sanitarios).
// ══════════════════════════════════════════════════════════════════════════

export const BUILD_BUSINESS_MODE = String(envVal('VITE_BUSINESS_MODE', 'farmacia')).toLowerCase();

// Rubro efectivo: la empresa activa manda; si no declara rubro, manda el build.
export function resolveBusinessMode(company) {
  const fromCompany = (company?.businessType || company?.business_type || '').toLowerCase();
  return fromCompany || BUILD_BUSINESS_MODE;
}

export function isMarketMode(company) {
  return resolveBusinessMode(company) === 'market';
}

// Vistas 100% farmacéuticas que el modo market no muestra ni rutea.
export const MARKET_HIDDEN_VIEWS = ['digemid', 'digemid_retiros', 'compliance', 'diagnostics', 'receipts_report'];

// Branding por rubro (sidebar, login, breadcrumbs).
export const BUSINESS_BRANDING = {
  farmacia: {
    appName: 'JMD Salud',
    tagline: 'Sistema de gestión farmacéutica',
    productsLabel: 'Productos',
    productsIcon: '💊',
    searchPlaceholder: 'Buscar medicamento o escanear código',
    // Las tres cadenas del login. Van como DATO del rubro y no como
    // ternarios dentro de LoginView: así añadir un vertical nuevo no
    // obliga a tocar la pantalla de entrada de todos los demás.
    loginEyebrow: 'SISTEMA FARMACÉUTICO',
    loginBadges: ['SUNAT ✓','DIGEMID ✓','Multi-caja','Térmica ESC/POS'],
    loginSubtitle: 'Ingresa con un usuario de esta botica',
  },
  market: {
    appName: 'PjgFactMarket',
    tagline: 'Sistema de gestión para minimarket',
    productsLabel: 'Productos',
    productsIcon: '🛒',
    searchPlaceholder: 'Escanear código de barras o buscar producto',
    // Las tres cadenas del login. Van como DATO del rubro y no como
    // ternarios dentro de LoginView: así añadir un vertical nuevo no
    // obliga a tocar la pantalla de entrada de todos los demás.
    loginEyebrow: 'MINIMARKET · PUNTO DE VENTA',
    loginBadges: ['SUNAT ✓','Escáner EAN ✓','Multi-caja','Ticket ESC/POS'],
    loginSubtitle: 'Ingresa con tu usuario del minimarket',
  },
  frigorifico: {
    appName: 'PjgFactFrío',
    tagline: 'Gestión para frigorífico y cámaras de frío',
    productsLabel: 'Productos',
    productsIcon: '🧊',
    searchPlaceholder: 'Buscar carne, pollo o pescado · vender por kilo',
    // Las tres cadenas del login. Van como DATO del rubro y no como
    // ternarios dentro de LoginView: así añadir un vertical nuevo no
    // obliga a tocar la pantalla de entrada de todos los demás.
    loginEyebrow: 'FRIGORÍFICO · CADENA DE FRÍO',
    loginBadges: ['SUNAT ✓','Cadena de frío ✓','Multi-cámara','Térmica ESC/POS'],
    loginSubtitle: 'Ingresa con un usuario de tu empresa',
  },
  // Servicios técnicos de campo (CCTV, contra incendios, control de acceso,
  // redes, UPS). Lo que se cataloga aquí no es mercadería de mostrador sino
  // líneas de servicio y repuestos, y por eso `productsLabel` no dice
  // "Productos": el usuario busca el equipo instalado o el repuesto, no un SKU.
  servicio: {
    appName: 'PjgFactServicios',
    tagline: 'Gestión de mantenimiento y servicios técnicos',
    productsLabel: 'Servicios y repuestos',
    productsIcon: '🛠️',
    searchPlaceholder: 'Buscar servicio, repuesto o equipo',
    // Las tres cadenas del login. Van como DATO del rubro y no como
    // ternarios dentro de LoginView: así añadir un vertical nuevo no
    // obliga a tocar la pantalla de entrada de todos los demás.
    loginEyebrow: 'MANTENIMIENTO · SOPORTE TÉCNICO',
    loginBadges: ['Tickets ✓','WhatsApp ✓','Multisede','Informes técnicos'],
    loginSubtitle: 'Ingresa con un usuario de tu empresa',
  },
  perfumeria: {
    appName: 'Perfumería',
    tagline: 'Gestión de perfumería y tienda web',
    productsLabel: 'Perfumes',
    productsIcon: '🧴',
    searchPlaceholder: 'Buscar perfume, marca o código',
    loginEyebrow: 'PERFUMERÍA · TIENDA WEB',
    loginBadges: ['SUNAT ✓','Tienda web ✓','Pedidos con orden','Ticket ESC/POS'],
    loginSubtitle: 'Ingresa con tu usuario de la tienda',
  },
};

// ── Marca propia de la instancia (opcional) ─────────────────────────────────
// Con VITE_BRAND_APP_NAME / VITE_BRAND_TAGLINE, ESTE build muestra el nombre
// del negocio en el sidebar y el login en vez de la marca del rubro. Es un
// override del build (una instancia = un cliente), así que no afecta a las
// demás. Vacío = comportamiento actual intacto.
const BRAND_APP_NAME = String(envVal('VITE_BRAND_APP_NAME', '') || '').trim();
const BRAND_TAGLINE = String(envVal('VITE_BRAND_TAGLINE', '') || '').trim();
if (BRAND_APP_NAME || BRAND_TAGLINE) {
  for (const b of Object.values(BUSINESS_BRANDING)) {
    if (BRAND_APP_NAME) {
      b.appName = BRAND_APP_NAME;
      // El login del rubro dice «minimarket»/«botica»: con marca propia deja de
      // tener sentido. Se cambia por el nombre del negocio.
      b.loginSubtitle = `Ingresa con tu usuario de ${BRAND_APP_NAME}`;
    }
    if (BRAND_TAGLINE) {
      b.tagline = BRAND_TAGLINE;
      b.loginEyebrow = BRAND_TAGLINE.toUpperCase();
    }
  }
}

export function getBranding(company) {
  return BUSINESS_BRANDING[resolveBusinessMode(company)] || BUSINESS_BRANDING.farmacia;
}
