<?php

namespace App\Support;

use Illuminate\Http\Request;

/** Contrato compartido entre el editor del Sistema y la tienda pública. */
final class TiendaDiseno
{
    public static function normalizar(array $datos = []): array
    {
        $opcion = static fn ($clave, $opciones, $defecto) => in_array($datos[$clave] ?? null, $opciones, true) ? $datos[$clave] : $defecto;
        $texto = static fn ($clave, $defecto, $max) => mb_substr(trim(is_string($datos[$clave] ?? null) ? $datos[$clave] : $defecto), 0, $max);
        $booleano = static fn ($clave, $defecto) => filter_var($datos[$clave] ?? $defecto, FILTER_VALIDATE_BOOLEAN, FILTER_NULL_ON_FAILURE) ?? $defecto;

        return [
            'inicio_estilo' => $opcion('inicio_estilo', ['editorial', 'esencial'], 'editorial'),
            'carrusel_limite' => $opcion('carrusel_limite', [3, 6, 9], 6),
            'ciudad_activa' => $booleano('ciudad_activa', true),
            // La ciudad puede quedarse quieta (sin recorrido al bajar) y quitarse de la ficha del perfume.
            'ciudad_animada' => $booleano('ciudad_animada', true),
            'ciudad_ficha' => $booleano('ciudad_ficha', true),
            'ciudad_titulo' => $texto('ciudad_titulo', 'Una esencia, otra historia', 100),
            'ciudad_resena' => $texto('ciudad_resena', 'Un recorrido por nuestra colección de perfumería árabe. Encuentra tu próxima fragancia y conoce sus detalles antes de elegir.', 600),
            'catalogo_densidad' => $opcion('catalogo_densidad', ['compacta', 'amplia'], 'compacta'),
            'catalogo_columnas' => $opcion('catalogo_columnas', [3, 4], 4),
            'catalogo_por_pagina' => $opcion('catalogo_por_pagina', [8, 12, 24], 12),
            'catalogo_detalles' => $booleano('catalogo_detalles', true),
            'animaciones' => $booleano('animaciones', true),
        ];
    }

    public static function guardar(Request $request, array $actual): array
    {
        $validado = $request->validate([
            'diseno' => ['array'],
            'diseno.inicio_estilo' => ['sometimes', 'in:editorial,esencial'],
            'diseno.carrusel_limite' => ['sometimes', 'integer', 'in:3,6,9'],
            'diseno.ciudad_activa' => ['sometimes', 'boolean'],
            'diseno.ciudad_animada' => ['sometimes', 'boolean'],
            'diseno.ciudad_ficha' => ['sometimes', 'boolean'],
            'diseno.ciudad_titulo' => ['sometimes', 'nullable', 'string', 'max:100'],
            'diseno.ciudad_resena' => ['sometimes', 'nullable', 'string', 'max:600'],
            'diseno.catalogo_densidad' => ['sometimes', 'in:compacta,amplia'],
            'diseno.catalogo_columnas' => ['sometimes', 'integer', 'in:3,4'],
            'diseno.catalogo_por_pagina' => ['sometimes', 'integer', 'in:8,12,24'],
            'diseno.catalogo_detalles' => ['sometimes', 'boolean'],
            'diseno.animaciones' => ['sometimes', 'boolean'],
        ])['diseno'];
        foreach (['carrusel_limite', 'catalogo_columnas', 'catalogo_por_pagina'] as $clave) {
            if (isset($validado[$clave])) $validado[$clave] = (int) $validado[$clave];
        }
        foreach (['ciudad_titulo', 'ciudad_resena'] as $clave) {
            if (array_key_exists($clave, $validado)) $validado[$clave] = $validado[$clave] ?? '';
        }

        return self::normalizar(array_replace($actual, $validado));
    }
}
