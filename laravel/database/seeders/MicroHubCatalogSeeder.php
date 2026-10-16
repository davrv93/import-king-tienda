<?php

namespace Database\Seeders;

use Illuminate\Database\Seeder;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Catálogo GLOBAL del MicroHub — las 24 microaplicaciones del documento
 * maestro (Ecosistema MicroHub). Es el "app store": vive en core_apps, NO
 * lleva company_id y es idéntico para todos los tenants. Cada empresa luego
 * decide cuáles INSTALA (core_app_installations, sí tenant-scoped).
 *
 * Idempotente: updateOrInsert por slug. Correrlo de nuevo actualiza metadatos
 * (nombre, descripción, orden) sin duplicar ni borrar instalaciones.
 *
 * Se ejecuta solo desde la migración create_microhub_tables y también puede
 * lanzarse manualmente:  php artisan db:seed --class=MicroHubCatalogSeeder --force
 */
class MicroHubCatalogSeeder extends Seeder
{
    public function run()
    {
        if (! Schema::hasTable('core_apps')) {
            $this->command?->warn('Falta la tabla core_apps (migración del MicroHub).');
            return;
        }

        $now = now();

        foreach ($this->catalog() as $order => $app) {
            $slug = $app['slug'];

            DB::table('core_apps')->updateOrInsert(
                ['slug' => $slug],
                [
                    'name'              => $app['name'],
                    'version'           => $app['version'] ?? '1.0.0',
                    'category'          => $app['category'],
                    'icon'              => $app['icon'] ?? '📦',
                    'color'             => $app['color'] ?? null,
                    'short_description' => $app['short'] ?? null,
                    'description'       => $app['description'] ?? ($app['short'] ?? null),
                    'publisher'         => $app['publisher'] ?? 'MicroHub',
                    'dependencies'      => json_encode($app['dependencies'] ?? []),
                    'permissions'       => json_encode($app['permissions'] ?? []),
                    'manifest'          => json_encode($app['manifest'] ?? [
                        'slug'    => $slug,
                        'version' => $app['version'] ?? '1.0.0',
                    ]),
                    'min_core_version'  => $app['min_core_version'] ?? '1.0.0',
                    'is_core'           => $app['is_core'] ?? false,
                    'is_featured'       => $app['is_featured'] ?? false,
                    'is_implemented'    => $app['is_implemented'] ?? false,
                    'status'            => $app['status'] ?? 'available',
                    // El orden del array define el orden en la tienda (salvo override).
                    'sort_order'        => $app['sort_order'] ?? (($order + 1) * 10),
                    'updated_at'        => $now,
                    // created_at solo se fija en el insert inicial.
                    'created_at'        => $now,
                ]
            );
        }

        $this->command?->info('MicroHub: catálogo con ' . count($this->catalog()) . ' aplicaciones sembrado.');
    }

    /**
     * Catálogo canónico. El orden importa: Analítica 360 va primero y
     * destacada por ser proveedora de datos del resto de apps.
     */
    private function catalog(): array
    {
        return [
            [
                'slug' => 'analytics-360',
                'name' => 'Analítica 360',
                'category' => 'business_intelligence',
                'icon' => '📊',
                'color' => '#2563eb',
                'is_featured' => true,
                'is_implemented' => true,
                'sort_order' => 1,
                'short' => 'Diagnóstico integral del negocio: sobrestock, stock muerto, rotación, vencimientos, compras excesivas, ABC/XYZ y hallazgos con evidencia.',
                'description' => 'Analiza ~3 años de historia (ventas, compras, inventario, lotes) para revelar fortalezas, debilidades, capital inmovilizado, riesgos de quiebre y vencimiento, productos fuertes y estrella falsa. DuckDB calcula, PostgreSQL persiste, Gemini explica.',
                'permissions' => ['analytics360.view', 'analytics360.configure', 'analytics360.process', 'analytics360.export', 'analytics360.use_ai'],
                'manifest' => [
                    'slug' => 'analytics-360',
                    'version' => '1.0.0',
                    'category' => 'business_intelligence',
                    'subscribes' => ['sale.completed', 'sale.cancelled', 'purchase.received', 'stock.adjusted', 'batch.updated'],
                    'publishes' => ['analytics.finding.created', 'analytics.recommendation.created'],
                    'healthcheck' => '/api/apphub/apps/analytics-360/health',
                ],
                'dependencies' => [],
            ],
            [
                'slug' => 'geomarket',
                'name' => 'GeoMarket OSM',
                'category' => 'geo_intelligence',
                'icon' => '🗺️',
                'color' => '#0891b2',
                'is_implemented' => true,
                'short' => 'Análisis geográfico del mercado con OpenStreetMap: competencia por radio, centros de salud, candidatos de expansión y score de potencial.',
                'permissions' => ['geomarket.view', 'geomarket.configure', 'geomarket.analyze', 'geomarket.export'],
                'manifest' => [
                    'slug' => 'geomarket',
                    'version' => '1.0.0',
                    'category' => 'geo_intelligence',
                    'settings' => ['lat' => null, 'lng' => null, 'address' => ''],
                    'external_sources' => ['overpass-api.de (POIs, caché 24h)', 'nominatim.openstreetmap.org (geocoder, caché 7d)'],
                    'healthcheck' => '/api/apphub/apps/geomarket/health',
                ],
                'dependencies' => [],
            ],
            [
                'slug' => 'geomarket-google',
                'name' => 'GeoMarket Google',
                'category' => 'geo_intelligence',
                'icon' => '📍',
                'color' => '#ea4335',
                'is_implemented' => true,
                'short' => 'Estudio de mercado con precisión Google Maps: rivales con rating y reseñas reales, horarios de la competencia, ventanas de oportunidad y expansión, explotado con IA.',
                'permissions' => ['geomarket_google.view', 'geomarket_google.configure', 'geomarket_google.analyze'],
                'manifest' => [
                    'slug' => 'geomarket-google',
                    'version' => '1.0.0',
                    'category' => 'geo_intelligence',
                    'settings' => ['lat' => null, 'lng' => null, 'address' => ''],
                    'external_sources' => ['Google Maps Platform: Geocoding, Places Nearby/Details, Static Maps (server-side, key nunca en el navegador; caché 12-24h)'],
                    'env' => ['GOOGLE_MAPS_API_KEY', 'GOOGLE_MAPS_URL_SECRET'],
                    'healthcheck' => '/api/apphub/apps/geomarket-google/health',
                ],
                'dependencies' => [],
            ],
            [
                'slug' => 'impulso-360',
                'name' => 'Impulso 360',
                'category' => 'geo_intelligence',
                'icon' => '🚀',
                'color' => '#7c3aed',
                'is_implemented' => true,
                'short' => 'Consultoría de apertura: busca cualquier dirección del Perú y recibe con data oficial (RENIPRESS, DIGEMID, PNP, morbilidad MINSA) el veredicto de si conviene abrir una botica ahí — con mapa, score y conclusiones IA.',
                'permissions' => ['impulso_360.view', 'impulso_360.evaluar'],
                'manifest' => [
                    'slug' => 'impulso-360',
                    'version' => '1.0.0',
                    'category' => 'geo_intelligence',
                    'reads' => ['renipress_establecimientos', 'digemid_establecimiento_geo', 'geomarket_records', 'salud_morbilidad_edad'],
                    'external_sources' => ['Google Maps Platform: Places Autocomplete/Details, Static Maps (server-side, key nunca en el navegador)'],
                    'env' => ['GOOGLE_MAPS_API_KEY', 'GEMINI_API_KEY (conclusiones IA)'],
                    'healthcheck' => '/api/apphub/apps/impulso-360/health',
                ],
                'dependencies' => [],
            ],
            [
                'slug' => 'zona-360',
                'name' => 'Zona 360',
                'category' => 'geo_intelligence',
                'icon' => '🧭',
                'color' => '#0f766e',
                'is_implemented' => true,
                'short' => 'Tu zona decide: jugadas semanales con monto en soles cruzando ventas propias, precios DIGEMID, IPRESS RENIPRESS y denuncias PNP. Acepta, pospone o descarta — y a fin de mes, el recibo.',
                'permissions' => ['zona_360.view', 'zona_360.decide'],
                'manifest' => [
                    'slug' => 'zona-360',
                    'version' => '1.0.0',
                    'category' => 'geo_intelligence',
                    // No consulta fuentes externas: lee lo que GeoMarket Google,
                    // Datos Oficiales y Precios de Mercado ya ingirieron.
                    'reads' => ['geomarket_records', 'market_prices', 'sales', 'products'],
                    'env' => ['GEMINI_API_KEY (opcional: lectura IA con flash-lite → gemma)'],
                    'healthcheck' => '/api/apphub/apps/zona-360/health',
                ],
                'dependencies' => ['geomarket-google'],
            ],
            [
                'slug' => 'bi-commercial',
                'name' => 'BI Comercial',
                'category' => 'business_intelligence',
                'icon' => '📈',
                'color' => '#4f46e5',
                'is_implemented' => true,
                'short' => 'Paneles descriptivos y comparativos: ventas por periodo, categoría y producto, ticket promedio, horarios pico y metas.',
                'permissions' => ['bi_commercial.view', 'bi_commercial.configure', 'bi_commercial.export'],
                'manifest' => [
                    'slug' => 'bi-commercial',
                    'version' => '1.0.0',
                    'category' => 'business_intelligence',
                    'subscribes' => ['sale.completed', 'sale.cancelled'],
                    'settings' => ['monthly_goal' => 0],
                    'healthcheck' => '/api/apphub/apps/bi-commercial/health',
                ],
                'dependencies' => [],
            ],
            [
                'slug' => 'management-copilot',
                'is_implemented' => true,
                'name' => 'Copiloto Gerencial',
                'category' => 'ai_assistant',
                'icon' => '🤖',
                'color' => '#7c3aed',
                'short' => 'Resumen diario y semanal, explicación de variaciones, alertas prioritarias y preguntas en lenguaje natural sobre el negocio.',
                'dependencies' => ['analytics-360'],
            ],
            [
                'slug' => 'personalizar-roles',
                'is_implemented' => true,
                'is_featured' => true,
                'name' => 'Personalizar Roles',
                'category' => 'system',
                'icon' => '🔐',
                'color' => '#0d2340',
                'publisher' => 'PJG SYSTEM',
                'short' => 'Decide qué ve, qué puede hacer y qué datos alcanza cada rol — con bitácora de acciones y simulación.',
                'description' => 'El editor de accesos por rol: módulos del menú, acciones de cada botón (con su condición, como «solo del día») y alcance de los datos (solo lo mío / de todos). Incluye la bitácora de acciones permitidas y rechazadas, y el modo simulación para probar antes de guardar. Sin la app instalada, todos los roles usan los valores de fábrica.',
                'permissions' => ['roles.customize'],
                'manifest' => ['slug' => 'personalizar-roles', 'version' => '1.0.0', 'category' => 'system', 'surfaces' => ['users_roles.accesos']],
                'dependencies' => [],
            ],
            [
                'slug' => 'forecasting',
                'is_implemented' => true,
                'name' => 'Forecasting',
                'category' => 'forecasting',
                'icon' => '📈',
                'color' => '#2a78d6',
                'short' => 'Pronóstico de ventas de los próximos 7/14/30 días a partir de los últimos 30/60/90: tendencia, volumen, utilidad y plan de acción para revertirla.',
                'description' => 'Modela la venta diaria reciente (tendencia amortiguada y patrón semanal) y proyecta venta, unidades y utilidad con banda de confianza. Incluye un plan de acción con palancas (más clientes, ticket promedio, recuperar perfiles en riesgo, descuento), meta, simulación y sugerencia con IA.',
                'permissions' => ['forecasting.view'],
                'manifest' => [
                    'slug' => 'forecasting',
                    'version' => '1.0.0',
                    'category' => 'forecasting',
                    'subscribes' => ['sale.completed', 'sale.cancelled'],
                    'surfaces' => ['microhub.view'],
                    'healthcheck' => '/api/apphub/apps/forecasting/sales',
                ],
                'dependencies' => [],
            ],
            [
                'slug' => 'demand-forecast',
                'is_implemented' => true,
                'name' => 'Pronóstico de Demanda',
                'category' => 'forecasting',
                'icon' => '🔮',
                'color' => '#0d9488',
                'short' => 'Predicción por producto, categoría y sucursal a 7/15/30 días con estacionalidad e intervalos de confianza.',
                'dependencies' => ['analytics-360'],
            ],
            [
                'slug' => 'inventory-guardian',
                'name' => 'Guardián de Inventario',
                'category' => 'inventory',
                'icon' => '🛡️',
                'color' => '#059669',
                'is_implemented' => true,
                'short' => 'Semáforo de inventario: sobrestock, quiebre, stock muerto, baja rotación, cobertura, capital inmovilizado y alertas.',
                'dependencies' => [],
            ],
            [
                'slug' => 'expiry-guardian',
                'name' => 'Guardián de Vencimientos',
                'category' => 'inventory',
                'icon' => '⏳',
                'color' => '#dc2626',
                'is_implemented' => true,
                'short' => 'Control FEFO: lotes próximos a vencer, unidades en riesgo, pérdida estimada, promociones, traslados y devolución al proveedor.',
                'dependencies' => [],
            ],
            [
                'slug' => 'estado-resultados',
                'name' => 'Estado de Resultados',
                'category' => 'business_intelligence',
                'icon' => '📐',
                'color' => '#0f766e',
                'is_implemented' => true,
                'short' => 'Presupuesto contra real por linea y por mes, acumulado del anio, utilidad bruta y neta con su margen.',
                'dependencies' => [],
            ],
            [
                'slug' => 'profitability',
                'name' => 'Rentabilidad y Portafolio',
                'category' => 'business_intelligence',
                'icon' => '💹',
                'color' => '#2563eb',
                'is_implemented' => true,
                'short' => 'Rentabilidad por producto, categoría y proveedor, GMROI, estrella falsa, canibalización y recomendación de retiro.',
                'dependencies' => [],
            ],
            [
                'slug' => 'cross-sell',
                'is_implemented' => true,
                'name' => 'Venta Cruzada',
                'category' => 'sales',
                'icon' => '🧺',
                'color' => '#db2777',
                'short' => 'Reglas de asociación (productos comprados juntos), sugerencias en caja y WhatsApp, medición de aceptación y aumento de ticket.',
                'dependencies' => [],
            ],
            [
                'slug' => 'decision-memory',
                'name' => 'Memoria de buenas decisiones',
                'category' => 'business_intelligence',
                'icon' => '✨',
                'color' => '#0f766e',
                'is_implemented' => true,
                'short' => 'Explica las buenas decisiones del mes —precio, descuentos, fidelización o personal— y estima qué habría pasado sin ellas.',
                'description' => 'Reconstruye señales observables del negocio, compara el mes contra el anterior y convierte los cambios positivos en una historia accionable. Cada resultado muestra evidencia, impacto estimado y un escenario contrafactual claramente etiquetado.',
                'permissions' => ['decision_memory.view'],
                'manifest' => [
                    'slug' => 'decision-memory',
                    'version' => '1.0.0',
                    'category' => 'business_intelligence',
                    'subscribes' => ['sale.completed', 'sale.cancelled', 'worker.created', 'promotion.applied'],
                    'surfaces' => ['dashboard.admin', 'microhub.view'],
                    'healthcheck' => '/api/apphub/apps/decision-memory/monthly',
                ],
                'dependencies' => [],
            ],
            [
                'slug' => 'customers-repurchase',
                'is_implemented' => true,
                'name' => 'Clientes y Recompra',
                'category' => 'crm',
                'icon' => '🔁',
                'color' => '#9333ea',
                'short' => 'Segmentación RFM, huellas de compradores anónimos, clientes nuevos/recurrentes/inactivos, riesgo de abandono, recompra y recordatorios autorizados.',
                'dependencies' => [],
            ],
            [
                'slug' => 'pricing-lab',
                'is_implemented' => true,
                'name' => 'Laboratorio de Precios y Promociones',
                'category' => 'pricing',
                'icon' => '🧪',
                'color' => '#ea580c',
                'short' => 'Simulación de descuentos, punto de equilibrio, elasticidad, combos, segunda unidad y protección del margen.',
                'dependencies' => [],
            ],
            [
                'slug' => 'digital-prescription',
                'name' => 'Receta Digital y Cotizador',
                'category' => 'clinical',
                'icon' => '📋',
                'color' => '#0284c7',
                'short' => 'Carga de imagen, OCR, extracción de texto, búsqueda en catálogo y cotización con revisión humana. No diagnostica ni prescribe.',
                'dependencies' => [],
            ],
            [
                'slug' => 'pharma-search',
                'is_implemented' => true,
                'name' => 'Buscador Farmacéutico Interno',
                'category' => 'clinical',
                'icon' => '🔎',
                'color' => '#0369a1',
                'short' => 'Búsqueda por nombre comercial, principio activo, concentración, laboratorio o código de barras, con alternativas del catálogo.',
                'dependencies' => [],
            ],
            [
                'slug' => 'equivalencias',
                'is_implemented' => true,
                'name' => 'Equivalencias y Ahorro',
                'category' => 'sales',
                'icon' => '💊',
                'color' => '#0d9488',
                'short' => 'En caja, cuando un producto no tiene stock sugiere un equivalente disponible; cuando sí lo tiene, ofrece la alternativa equivalente más barata. Mismo principio activo, concentración y forma.',
                'description' => 'Resuelve equivalencias sobre TU inventario (no puedes vender lo que no tienes): determina el principio activo cruzando el código DIGEMID de cada producto con el catálogo del Observatorio, y cae a tu campo de principio activo cuando no hay código. Se integra al punto de venta y ofrece una vista de ahorro. No sugiere distinta concentración ni distinto principio: la decisión final es del químico farmacéutico.',
                'permissions' => ['equivalencias.view', 'equivalencias.suggest'],
                'manifest' => [
                    'slug' => 'equivalencias',
                    'version' => '1.0.0',
                    'category' => 'sales',
                    'reads' => ['products', 'digemid_productos', 'digemid_producto_principio_activo'],
                    'surfaces' => ['pos.add_to_cart', 'microhub.view'],
                    'healthcheck' => '/api/apphub/apps/equivalencias/health',
                ],
                'dependencies' => [],
            ],
            [
                'slug' => 'risk-audit',
                'name' => 'Riesgos y Auditoría',
                'category' => 'audit',
                'icon' => '🔒',
                'color' => '#b91c1c',
                'is_implemented' => true,
                'short' => 'Alerta descuentos anómalos, anulaciones repetidas, ventas bajo costo, movimientos fuera de horario y diferencias de caja.',
                'dependencies' => [],
            ],
            [
                'slug' => 'market-prices',
                'is_implemented' => true,
                'name' => 'Precios de Mercado',
                'category' => 'business_intelligence',
                'icon' => '🏷️',
                'color' => '#0891b2',
                'short' => 'Compara tu precio con el que reportan las boticas de tu distrito al Observatorio de DIGEMID: mínimo, mediana y máximo, con filtros y confianza del emparejamiento.',
                'dependencies' => [],
            ],
            [
                // Herramienta de administración: quién es quién, qué ve cada
                // rol y —lo que no se puede ver de otro modo— qué permite la
                // API a ese rol, que no siempre coincide con el menú.
                'slug' => 'role-simulator',
                'is_implemented' => true,
                'name' => 'Simulador de Roles',
                'category' => 'audit',
                'icon' => '🎭',
                'color' => '#4338ca',
                'short' => 'Lista los usuarios de la empresa y simula qué ve y qué puede hacer cada rol, contrastando el menú del navegador con lo que la API permite de verdad.',
                'dependencies' => [],
            ],
            [
                // Pago dividido en el POS: el cliente cubre una venta con más de
                // un medio (parte Yape, parte efectivo). Se publica como app
                // instalable para que cada empresa decida si su mostrador lo usa.
                'slug' => 'split-payment',
                'is_implemented' => true,
                'name' => 'Pago Dividido',
                'category' => 'sales',
                'icon' => '💳',
                'color' => '#067a6f',
                'short' => 'Permite cobrar una venta con varios medios de pago a la vez (efectivo + Yape + tarjeta), con control de vuelto y cuadre exacto contra el total.',
                'dependencies' => [],
            ],
            [
                'slug' => 'staff-planner',
                'is_implemented' => true,
                'name' => 'Planificador de Personal',
                'category' => 'operations',
                'icon' => '🗓️',
                'color' => '#4338ca',
                'short' => 'Horas pico, personal recomendado, cobertura por turno, horarios de inventario/recepción y comparación de productividad.',
                'dependencies' => [],
            ],
            [
                'slug' => 'store-optimization',
                'is_implemented' => true,
                'name' => 'Optimización del Local',
                'category' => 'operations',
                'icon' => '🏬',
                'color' => '#6d28d9',
                'short' => 'Recomienda distribución del local: productos cerca de caja, categorías de alta rotación, margen alto y productos relacionados.',
                'dependencies' => [],
            ],
            [
                'slug' => 'nl-analytics',
                'name' => 'Consulta Analítica en Lenguaje Natural',
                'category' => 'ai_assistant',
                'icon' => '💬',
                'color' => '#7c3aed',
                'is_implemented' => true,
                'short' => 'Pregunta en español ("¿cuánto vendí este mes?") y responde con cifras reales de tu botica: ventas, productos, clientes, stock y vencimientos.',
                'description' => 'La IA solo interpreta la pregunta y la asocia a una de ~14 consultas predefinidas; el cálculo lo hace el backend con SQL fijo y parametrizado, acotado a tu empresa. La IA nunca genera SQL ni inventa cifras. Sin IA disponible sigue funcionando clasificando por palabras clave.',
                'dependencies' => [],
            ],
            [
                'slug' => 'frigorifico-v2',
                'name' => 'Frigorífico v2',
                'category' => 'operations',
                'icon' => '🧊',
                'color' => '#075985',
                'is_implemented' => true,
                'short' => 'Actualización visual y de velocidad para el frigorífico: reportes con KPIs y consolidado fijo, POS con búsqueda protagonista y dividir pago con semáforo, y cobranzas con aviso de recordatorio.',
                'description' => 'Activa la interfaz v2 de las pantallas del pliego MIFRIGO (reportes de ventas y cobranza, gastos, caja) más POS y por cobrar. Pausar o desinstalar la app devuelve las pantallas actuales al instante, sin deploy: mismos endpoints y mismos números, cambia presentación y velocidad.',
                'permissions' => [],
                'manifest' => [
                    'slug' => 'frigorifico-v2',
                    'version' => '2.0.0',
                    'category' => 'operations',
                    'toggle' => 'ui-skin',
                ],
                'dependencies' => [],
            ],
            [
                'slug' => 'cotizaciones',
                'name' => 'Cotizador',
                'category' => 'sales',
                'icon' => '📋',
                'color' => '#0f6e56',
                'is_implemented' => true,
                'short' => 'Cotiza con correlativo COT- por empresa: ticket y A4 con logo, PDF descargable, WhatsApp con enlace público de pago (voucher Yape/Plin) y conversión a venta en el POS.',
                'description' => 'Crea cotizaciones con cliente registrado (búsqueda por DNI/RUC vía RENIEC/SUNAT) o libre, validez configurable y estados vigente/vencida/convertida/anulada. El cliente adjunta su voucher por un enlace público y la bandeja prioriza lo pagado para convertirlo en venta con stock y gates reales del POS. No mueve stock ni consume series hasta cobrarse.',
                'permissions' => ['quotes.view', 'quotes.create', 'quotes.convert', 'quotes.void'],
                'manifest' => [
                    'slug' => 'cotizaciones',
                    'version' => '1.0.0',
                    'category' => 'sales',
                    'publishes' => ['quote.created', 'quote.voucher.received', 'quote.converted'],
                ],
                'dependencies' => [],
            ],
            [
                'slug' => 'ventas-pendientes',
                'name' => 'Ventas pendientes',
                'category' => 'sales',
                'icon' => '⏳',
                'color' => '#b45309',
                'is_implemented' => true,
                'short' => 'Aparca el carrito del POS (o créalo desde cero) como venta pendiente con correlativo PEN-, y retómalo después para cobrarlo — sin tocar stock ni series hasta emitir.',
                'description' => 'Pedidos reservados: el cajero guarda el carrito con cliente y nota, el cliente puede adelantar su pago por el enlace público con voucher, y al retomar la venta pendiente el POS carga los productos reales del catálogo y marca el documento como convertido con su sale_id.',
                'permissions' => ['quotes.view', 'quotes.create', 'quotes.convert', 'quotes.void'],
                'manifest' => [
                    'slug' => 'ventas-pendientes',
                    'version' => '1.0.0',
                    'category' => 'sales',
                    'publishes' => ['quote.created', 'quote.voucher.received', 'quote.converted'],
                ],
                'dependencies' => [],
            ],
            [
                // POS Designer: el punto de venta a medida del negocio.
                //
                // Nace de un cliente que dijo que el POS se ve apachurrado. La
                // respuesta no es un rediseño fijo —lo que a uno le sobra a
                // otro le falta— sino dejarle elegir aire, anchura del panel de
                // cobro y qué bloques ver. Se aplica con clases y variables CSS
                // en la raíz del POS: pausar la app devuelve el de siempre.
                //
                // Los bloques que son el UNICO camino para algo (cobrar, el
                // carrito, la busqueda por donde escribe el lector de codigo de
                // barras, los medios de pago y el selector de caja) NO se
                // ofrecen: ocultarlos deja un POS que no vende.
                'slug' => 'pos-designer',
                'is_implemented' => true,
                'is_featured' => true,
                'name' => 'Diseño del POS',
                'category' => 'sales',
                'icon' => '🖌️',
                'color' => '#067a6f',
                'publisher' => 'PJG SYSTEM',
                'short' => 'Ajusta el punto de venta a tu mostrador: mas aire, panel de cobro mas ancho y sin los bloques que no usas.',
                'description' => 'Diseñador visual del punto de venta. Tres cosas: cuanto AIRE hay entre bloques (compacta, comoda o amplia), que ANCHURA tiene el panel de cobro, y QUE BLOQUES se muestran (tablero de mas vendidos, desglose de totales, descuentos, vuelto, cliente frecuente, atajos y selector de serie). La configuracion es por EMPRESA, no por usuario: el POS es una estacion compartida y la memoria muscular del cajero vale mas que la preferencia de quien inicio sesion. Los bloques imprescindibles para cobrar no se pueden ocultar.',
                'permissions' => [],
                'manifest' => [
                    'slug' => 'pos-designer',
                    'version' => '1.0.0',
                    'category' => 'sales',
                    'surfaces' => ['pos.layout'],
                    'healthcheck' => '/api/apphub/installed',
                    'tags' => ['punto de venta', 'apariencia', 'productividad'],
                ],
                'dependencies' => [],
            ],
            [
                // Temas: la apariencia del sistema como app instalable.
                //
                // Los ajustes (settings) de ESTA instalación guardan el tema de
                // la EMPRESA: familia + variante + tokens. Van ahí y no en
                // app_state porque app_state es por USUARIO, y un tema que el
                // dueño pone para su negocio y que sus cajeros no ven no es el
                // tema de la empresa, es una preferencia suya.
                'slug' => 'temas',
                'is_implemented' => true,
                'is_featured' => true,
                'name' => 'Temas',
                'category' => 'general',
                'icon' => '🎨',
                'color' => '#6c2fa0',
                'publisher' => 'PJG SYSTEM',
                'short' => 'Elige la paleta del sistema y ajustala: color principal, fondo y redondeo. Se ve al instante en toda la pantalla.',
                'description' => 'Temas del sistema en dos capas. La FAMILIA es la paleta completa (Clinical Bento, Glass Calm, Elegant Dark, Requiem, Pharma Violet). La VARIANTE son unos pocos tokens encima: color principal, fondo, tarjetas y redondeo. Como la variante es dato y no hoja de estilos, una combinacion nueva no exige desplegar nada. Cada usuario elige el suyo; el administrador puede fijar el de toda la empresa y, si quiere, hacerlo obligatorio.',
                'permissions' => [],
                'manifest' => [
                    'slug' => 'temas',
                    'version' => '1.0.0',
                    'category' => 'general',
                    'surfaces' => ['settings.appearance'],
                    'healthcheck' => '/api/apphub/installed',
                    'tags' => ['apariencia', 'personalizacion', 'marca'],
                ],
                'dependencies' => [],
            ],
            [
                'slug' => 'sucursales',
                'name' => 'Sucursales',
                'category' => 'operations',
                'icon' => '🏬',
                'color' => '#6c2fa0',
                'is_implemented' => true,
                'short' => 'Gestiona multiples sucursales: crea, edita y administra locales. Traspasa stock entre ellos y genera Guias de Remision (GRE) para SUNAT.',
                'description' => 'Multi-sucursal: aislamiento de ventas, caja e inventario por local. Traspasos de stock con integracion de GRE (guia de remision electronica, tipo 09) para traslados entre establecimientos de la misma empresa.',
                'permissions' => ['branches.view', 'branches.manage', 'branches.transfer', 'branches.gre'],
                'manifest' => [
                    'slug' => 'sucursales',
                    'version' => '1.0.0',
                    'category' => 'operations',
                    'healthcheck' => '/api/branches',
                ],
                'dependencies' => [],
            ],
            [
                // Antes solo la usaba el rubro tienda/frigorífico, colgada del
                // menú «Cuentas por pagar» (misma pantalla, MarketPurchasesView)
                // y sin ninguna comprobación de instalación: cualquier admin la
                // alcanzaba sin que apareciera en la tienda de Aplicaciones.
                // Ahora es una microapp de verdad — instalable, con su gate — y
                // vertical 'global' por defecto: la ve cualquier giro (farmacia,
                // frigorífico, tienda), no solo el que la tenía por accidente.
                'slug' => 'compras-ia',
                'is_implemented' => true,
                'is_featured' => true,
                'name' => 'Compras con Foto o PDF (IA)',
                'category' => 'operations',
                'icon' => '📸',
                'color' => '#b3122e',
                'publisher' => 'PJG SYSTEM',
                'short' => 'Toma una foto o sube el PDF de la factura del proveedor: la IA lee proveedor, RUC, ítems, costos, lote y vencimiento, y precarga la compra para que solo la revises y guardes.',
                'description' => 'Lee facturas, boletas y órdenes de compra de proveedor (foto o PDF) con Gemini Visión. Cruza cada producto leído contra tu catálogo por nombre; lo que no encuentra lo deja marcado para crear. Detecta la condición de pago y su vencimiento, y si el RUC del emisor coincide con un proveedor tuyo lo selecciona solo. Nada se guarda hasta que confirmas: la lectura solo precarga el formulario de compra que ya usas.',
                'permissions' => ['purchases.write'],
                'manifest' => [
                    'slug' => 'compras-ia',
                    'version' => '1.0.0',
                    'category' => 'operations',
                    'reads' => ['products', 'providers'],
                    'surfaces' => ['purchases.new', 'market_purchases.new'],
                    'healthcheck' => '/api/vision/invoice',
                ],
                'dependencies' => [],
            ],
        ];
    }
}
