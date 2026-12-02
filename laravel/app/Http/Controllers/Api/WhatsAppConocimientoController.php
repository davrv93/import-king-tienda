<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\Botica\Bot\{Config, Conocimiento, ConocimientoGemini, Documentos, Flujos, Preguntas, MenuLibre, Aprendizaje};
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;

/** Gestión autenticada por empresa. Las pruebas nunca envían mensajes. */
class WhatsAppConocimientoController extends Controller
{
    private function ejecutar(callable $f)
    {
        $tenant = app()->bound('tenant') ? app('tenant') : null;
        if (! isset($tenant->id)) return response()->json(['message' => 'Empresa no resuelta.'], 400);
        if (! Conocimiento::disponible()) return response()->json(['message' => 'Falta instalar la migración de conocimiento.'], 503);
        try { return response()->json($f((int) $tenant->id)); }
        catch (\InvalidArgumentException $e) { return response()->json(['message' => $e->getMessage()], 422); }
        catch (\RuntimeException $e) { return response()->json(['message' => $e->getMessage()], 503); }
    }

    public function lista(Request $r)
    {
        return $this->ejecutar(fn ($cid) => ['documentos' => Documentos::lista($cid), 'preguntas' => Preguntas::lista($cid, ['por_pagina' => Preguntas::MAX_POR_EMPRESA])['items'], 'huecos' => Aprendizaje::disponible() ? Aprendizaje::lista($cid, ['tipo' => 'sin_conocimiento', 'estado' => 'pendiente', 'por_pagina' => 50])['items'] : [],
            'flujos' => Flujos::lista($cid), 'menu' => MenuLibre::de($cid), 'ajustes' => Conocimiento::ajustes(Config::de($cid)),
            'gemini' => ConocimientoGemini::disponible(), 'uso' => Conocimiento::uso($cid)]);
    }

    public function pregunta(Request $r, $id = null)
    {
        return $this->ejecutar(fn ($cid) => ['pregunta' => Preguntas::guardar($cid, $id ? (int) $id : null,
            $r->only(['pregunta', 'variantes', 'respuesta', 'adjunto', 'categoria', 'prioridad', 'estado']), optional($r->user())->name)]);
    }

    public function responderHueco(Request $r, $id)
    {
        return $this->ejecutar(function ($cid) use ($r, $id) {
            $p = Preguntas::desdeAprendizaje($cid, (int) $id, $r->only(['pregunta', 'respuesta', 'variantes']), optional($r->user())->name);
            Aprendizaje::actualizar($cid, (int) $id, ['estado' => 'descartado'], optional($r->user())->name);
            return ['pregunta' => $p];
        });
    }

    public function borrarPregunta(Request $r, $id)
    {
        return $this->ejecutar(fn ($cid) => ['borrado' => Preguntas::borrar($cid, (int) $id)]);
    }

    public function importar(Request $r)
    {
        $r->validate(['archivo' => 'nullable|file|max:2048', 'contenido' => 'nullable|string|max:2000000']);
        return $this->ejecutar(function ($cid) use ($r) {
            $csv = $r->file('archivo') ? file_get_contents($r->file('archivo')->getRealPath()) : (string) $r->input('contenido');
            return Preguntas::importar($cid, $csv, 'borrador', optional($r->user())->name);
        });
    }

    public function aprobar(Request $r)
    {
        return $this->ejecutar(fn ($cid) => Preguntas::aprobarBorradores($cid, $r->input('origen')));
    }

    public function adjunto(Request $r)
    {
        $r->validate(['archivo' => 'required|file|max:16384']);
        return $this->ejecutar(function ($cid) use ($r) {
            $f = $r->file('archivo');
            $x = Preguntas::subirAdjunto($cid, file_get_contents($f->getRealPath()), $f->getMimeType(), $f->getClientOriginalName());
            if ($x['error']) throw new \InvalidArgumentException($x['error']);
            return $x;
        });
    }

    public function subir(Request $r)
    {
        $r->validate(['archivo' => 'required|file|max:10240', 'titulo' => 'nullable|string|max:160']);
        return $this->ejecutar(function ($cid) use ($r) {
            $f = $r->file('archivo');
            $d = Documentos::subir($cid, file_get_contents($f->getRealPath()), $f->getClientOriginalName(), $r->input('titulo'), optional($r->user())->name);
            Documentos::procesar($d['id']);
            return ['documento' => Documentos::ver($cid, $d['id'])];
        });
    }

    public function documento(Request $r, $id)
    {
        return $this->ejecutar(fn ($cid) => ['documento' => Documentos::ver($cid, (int) $id), 'fragmentos' => Documentos::fragmentos($cid, (int) $id)]);
    }

    public function editarDocumento(Request $r, $id)
    {
        return $this->ejecutar(fn ($cid) => ['documento' => Documentos::renombrar($cid, (int) $id, $r->only(['titulo', 'activo']))]);
    }

    public function borrarDocumento(Request $r, $id)
    {
        return $this->ejecutar(fn ($cid) => ['borrado' => Documentos::borrar($cid, (int) $id)]);
    }

    public function reprocesar(Request $r, $id)
    {
        return $this->ejecutar(fn ($cid) => ['documento' => Documentos::reprocesar($cid, (int) $id)]);
    }

    public function sugerir(Request $r, $id)
    {
        return $this->ejecutar(function ($cid) use ($r, $id) {
            $lock = Cache::lock("bot:conocimiento:sugerir:{$cid}", 120);
            if (! $lock->get()) throw new \InvalidArgumentException('Ya se están sugiriendo preguntas. Espera un momento.');
            try { return Documentos::sugerirPreguntas($cid, (int) $id, optional($r->user())->name); }
            finally { $lock->release(); }
        });
    }

    public function flujo(Request $r, $clave = null)
    {
        return $this->ejecutar(function ($cid) use ($r, $clave) {
            if (! $clave) return ['flujo' => Flujos::crear($cid, $r->all())];
            return ['flujo' => Flujos::guardarBorrador($cid, $clave, $r->all())];
        });
    }

    public function verFlujo(Request $r, $clave)
    {
        return $this->ejecutar(fn ($cid) => ['flujo' => Flujos::de($cid, $clave)]);
    }

    public function publicar(Request $r, $clave)
    {
        return $this->ejecutar(fn ($cid) => ['flujo' => Flujos::publicar($cid, $clave)]);
    }

    public function activarFlujo(Request $r, $clave)
    {
        return $this->ejecutar(fn ($cid) => ['flujo' => Flujos::activar($cid, $clave, $r->boolean('activo'))]);
    }

    public function borrarFlujo(Request $r, $clave)
    {
        return $this->ejecutar(fn ($cid) => ['borrado' => Flujos::borrar($cid, $clave)]);
    }

    public function probarFlujo(Request $r, $clave)
    {
        $r->validate(['texto' => 'nullable|string|max:1000', 'estado' => 'nullable|array', 'definicion' => 'nullable|array']);
        return $this->ejecutar(function ($cid) use ($r, $clave) {
            $g = Flujos::de($cid, $clave);
            if (! $g) throw new \InvalidArgumentException('No existe el flujo.');
            $d = Flujos::sanear($cid, $r->input('definicion', $g['editable']));
            $v = Flujos::validar($cid, $d);
            if ($v['errores']) throw new \InvalidArgumentException(implode('; ', array_column($v['errores'], 'texto')));
            $d['nodos'] = array_column($d['nodos'], null, 'id');
            $d['clave'] = $clave;
            $S = ['cid' => $cid, 'cfg' => Config::de($cid), 'sim' => true, 'ctx' => [], 'ses' => [], 'extra' => [], 'pasos' => []];
            return Flujos::avanzar($d, $r->input('estado'), $r->input('texto'), $S);
        });
    }

    public function menu(Request $r)
    {
        $r->validate(['items' => 'required|array|max:4']);
        return $this->ejecutar(fn ($cid) => ['menu' => MenuLibre::guardar($cid, $r->input('items'))]);
    }
}
