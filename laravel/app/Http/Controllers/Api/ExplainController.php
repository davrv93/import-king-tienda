<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Http\Controllers\Api\Concerns\GeminiNarrator;
use Illuminate\Http\Request;

/**
 * ExplainController — trazabilidad de indicadores para el usuario final.
 *
 * La "lupa" 🔍 de los reportes envía aquí el nombre del indicador, su fórmula
 * (fundamento determinístico que YA viene calculado en el frontend/backend) y
 * los datos base. Gemini solo REDACTA una explicación amigable sobre ese
 * contexto controlado — no consulta la BD, no recibe datos personales y no
 * puede inventar cifras. Con fallback: sin API key devuelve la fórmula.
 */
class ExplainController extends Controller
{
    use GeminiNarrator;

    public function explain(Request $request)
    {
        if (! app()->bound('tenant') || ! app('tenant')) {
            return response()->json(['message' => 'Empresa no resuelta.'], 400);
        }

        $topic = mb_substr(trim((string) $request->input('topic', 'Indicador')), 0, 120);
        $formula = mb_substr(trim((string) $request->input('formula', '')), 0, 2000);
        if ($formula === '') {
            return response()->json(['message' => 'Falta el fundamento del indicador.'], 422);
        }
        $data = $request->input('data', []);
        if (! is_array($data)) $data = [];
        // Contexto acotado: recortar a 40 claves y valores planos.
        $data = array_slice($data, 0, 40, true);

        $text = $this->narrate(
            'un analista de datos que le explica indicadores al dueño de una botica peruana, en simple y generando confianza',
            ['indicador' => $topic, 'como_se_calcula' => $formula, 'datos_base' => $data],
            'explica en 3 o 4 oraciones sencillas qué significa este indicador, cómo se obtuvo a partir de los datos base y por qué puede confiar en él. Si algún dato base sugiere revisar algo (p. ej. un costo raro), dilo.',
            400
        );

        if ($text) {
            return response()->json(['text' => $text, 'ai' => true]);
        }

        // Fallback determinístico: la fórmula misma es la explicación.
        return response()->json([
            'text' => $formula . ' Este cálculo usa únicamente tus datos reales registrados en el sistema.',
            'ai' => false,
        ]);
    }
}
