<?php

namespace App\Domain\BusinessProfiles;

/**
 * Rubro servicios técnicos — empresas que facturan trabajo de campo y
 * repuestos (mantenimiento de CCTV, detección contra incendios, control de
 * acceso, redes, UPS), no mercadería de mostrador.
 *
 * Existe porque hasta ahora TODO lo que no era market ni frigorífico caía en
 * FarmaciaProfile por el `?? FarmaciaProfile::class` de la fábrica, y una
 * empresa de servicios heredaba así la capa sanitaria-farmacéutica entera:
 * bloqueo por alerta DIGEMID en el POS, receta médica y registro sanitario
 * obligatorios en el catálogo. Nada de eso existe en su realidad y solo le
 * ponía trabas para vender una hora de técnico.
 *
 * Del núcleo comercial se conserva todo (POS, SUNAT, clientes, caja, compras,
 * reportes): una orden de servicio se cobra y se factura igual que una venta.
 */
class ServicioProfile extends BusinessProfile
{
    public function type(): string
    {
        return 'servicio';
    }

    /**
     * DIGEMID observa y retira MEDICAMENTOS. Aquí lo que se vende son horas de
     * técnico y repuestos electrónicos: aplicar el bloqueo sería arrastrar un
     * veto de un regulador que no tiene jurisdicción sobre este catálogo.
     */
    public function blocksDigemidSales(): bool
    {
        return false;
    }

    /**
     * No hay productos bajo receta: ningún ítem de este catálogo requiere la
     * autorización de un tercero para poder despacharse.
     */
    public function supportsPrescriptions(): bool
    {
        return false;
    }

    /**
     * Registro sanitario y principio activo son campos de medicamento. Un
     * repuesto de CCTV no los tiene, y exigirlos dejaría el catálogo entero
     * sin poder guardarse.
     */
    public function requiresSanitaryFields(): bool
    {
        return false;
    }

    /**
     * El punto de cobro de una empresa de servicios no es una caja de tienda:
     * se emite el comprobante en oficina al cerrar la orden de servicio.
     */
    public function defaultTerminal(): string
    {
        return 'OFICINA-01';
    }

    public function assistantPersona(): array
    {
        return [
            'name'       => 'Vigía',
            'app'        => 'PjgFactServicios',
            'business'   => 'empresa de servicios técnicos',
            'data_label' => 'SERVICIOS',
            'focus'      => 'órdenes de servicio, contratos de mantenimiento preventivo, atención de averías y facturación por horas de técnico y repuestos',
        ];
    }

    /**
     * El "catálogo" de este rubro son las líneas de servicio que se facturan y
     * los repuestos que se instalan, no familias de mercadería. Se siembran
     * las especialidades del rubro de seguridad electrónica y se separa
     * preventivo de correctivo porque se contratan y se cobran distinto.
     */
    public function defaultCategories(): array
    {
        return [
            'Mantenimiento preventivo', 'Mantenimiento correctivo',
            'CCTV y videovigilancia', 'Detección y alarma contra incendios',
            'Control de acceso', 'Redes y cableado estructurado',
            'UPS y respaldo de energía', 'Instalación y puesta en marcha',
            'Repuestos y componentes',
        ];
    }
}
