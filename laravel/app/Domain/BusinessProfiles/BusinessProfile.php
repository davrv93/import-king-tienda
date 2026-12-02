<?php

namespace App\Domain\BusinessProfiles;

/**
 * Perfil de negocio (rubro) del tenant — jerarquía de clases que encapsula
 * las reglas que cambian entre una farmacia/botica y un minimarket, para que
 * los controladores no rieguen condicionales `if ($isMarket)` por el código:
 * le preguntan al perfil de la empresa activa.
 *
 * Los DATOS siguen viviendo en las tablas compartidas multi-tenant
 * (products, sales, product_lots, ... con company_id): no hay tablas
 * heredadas porque eso exigiría migrar la data de producción y rompería
 * todo lo que consulta las tablas directamente (reportes, Greenter, DuckDB).
 * Lo que se hereda es el COMPORTAMIENTO.
 *
 * Uso típico:
 *   $profile = BusinessProfile::forTenant();          // tenant activo
 *   $profile = BusinessProfile::for($company);         // company explícita
 *   if ($profile->blocksDigemidSales()) { ... }
 */
abstract class BusinessProfile
{
    /** Identificador del rubro ('farmacia', 'market'). */
    abstract public function type(): string;

    /** ¿Las alertas DIGEMID bloquean productos/lotes en el POS? */
    abstract public function blocksDigemidSales(): bool;

    /** ¿Existe el concepto de receta médica / productos controlados? */
    abstract public function supportsPrescriptions(): bool;

    /** ¿El catálogo exige registro sanitario y principio activo? */
    abstract public function requiresSanitaryFields(): bool;

    /** Categorías sugeridas para sembrar en un tenant nuevo de este rubro. */
    abstract public function defaultCategories(): array;

    /** Nombre por defecto del terminal de caja del rubro. */
    abstract public function defaultTerminal(): string;

    /**
     * Persona del asistente IA del rubro (nombre, negocio y enfoque) usada
     * para armar los prompts de Gemini en EuleController.
     */
    abstract public function assistantPersona(): array;

    /**
     * Estados de lote vetados al asignar stock FEFO. La infraestructura de
     * lotes/vencimiento se conserva en ambos rubros (perecibles), pero solo
     * la farmacia veta lotes observados por DIGEMID.
     */
    public function blockedLotStatuses(): array
    {
        return $this->blocksDigemidSales()
            ? ['digemid', 'bloqueado', 'rechazado', 'agotado']
            : ['bloqueado', 'rechazado', 'agotado'];
    }

    /**
     * Orden en que una venta consume los lotes: 'fefo' (primero el que vence
     * antes) o 'peps' (primero el que entró antes). Ver MotorPeps.
     */
    public function ordenSalidaLotes(): string
    {
        return 'fefo';
    }

    // ── Fábricas ────────────────────────────────────────────────────────────

    private const MAP = [
        'farmacia'    => FarmaciaProfile::class,
        'market'      => MarketProfile::class,
        'frigorifico' => FrigorificoProfile::class,
        'servicio'    => ServicioProfile::class,
        'perfumeria'  => PerfumeriaProfile::class,
    ];

    /** Perfil a partir de un string de rubro (columna companies.business_type). */
    public static function make(?string $type): self
    {
        $class = self::MAP[strtolower(trim((string) $type))] ?? FarmaciaProfile::class;
        return new $class();
    }

    /** Perfil de una company (objeto Eloquent o stdClass de Query Builder). */
    public static function for($company): self
    {
        return self::make($company->business_type ?? null);
    }

    /** Perfil del tenant activo resuelto por TenantMiddleware. */
    public static function forTenant(): self
    {
        $tenant = app()->bound('tenant') ? app('tenant') : null;
        return $tenant ? self::for($tenant) : new FarmaciaProfile();
    }
}
