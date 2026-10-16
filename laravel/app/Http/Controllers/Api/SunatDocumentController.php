<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\SunatGreenletService;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

class SunatDocumentController extends Controller
{
    private SunatGreenletService $sunat;

    public function __construct(SunatGreenletService $sunat)
    {
        $this->sunat = $sunat;
    }

    public function index(Request $request): JsonResponse
    {
        return response()->json($this->sunat->listDocuments($request->only(['status', 'source', 'document_type', 'date_from', 'date_to', 'limit', 'mode', 'company_ruc', 'current_company'])));
    }

    public function config(Request $request): JsonResponse
    {
        return response()->json(['ok' => true, 'config' => $this->sunat->config($request->input('company', [])), 'cron' => $this->sunat->cronConfig()]);
    }

    public function saveConfig(Request $request): JsonResponse
    {
        return response()->json($this->sunat->saveConfig($request->all()));
    }

    public function preview(Request $request): JsonResponse
    {
        $docs = $this->documentsFromRequest($request);
        return response()->json($this->sunat->preview($docs, $request->input('company', [])));
    }

    public function send(Request $request): JsonResponse
    {
        $source = (string)$request->input('source');
        $id = $request->input('id');
        return response()->json($this->sunat->sendOne($source, $id, $request->input('company', []), ['mode' => $request->input('mode')]));
    }

    public function sendBulk(Request $request): JsonResponse
    {
        $docs = $this->documentsFromRequest($request);
        return response()->json($this->sunat->sendBulk($docs, $request->input('company', []), ['mode' => $request->input('mode')]));
    }

    public function status(Request $request): JsonResponse
    {
        $source = (string)$request->input('source');
        $id = $request->input('id');
        return response()->json($this->sunat->queryStatus($source, $id, $request->input('company', [])));
    }

    public function exists(Request $request): JsonResponse
    {
        $source = (string)$request->input('source');
        $id = $request->input('id');
        return response()->json($this->sunat->verifyExistsInSunat($source, $id, $request->input('company', [])));
    }


    public function deadlines(Request $request): JsonResponse
    {
        return response()->json(['ok' => true, 'deadlines' => $this->sunat->deadlineCatalog()]);
    }

    public function cancel(Request $request): JsonResponse
    {
        return response()->json($this->sunat->cancelDocument($request->all()));
    }

    public function logs(Request $request): JsonResponse
    {
        $source = (string) $request->query('source', $request->input('source'));
        $id = $request->query('id', $request->input('id'));
        return response()->json($this->sunat->documentLogs($source, $id));
    }

    public function files(Request $request): JsonResponse
    {
        $source = (string)$request->query('source', $request->input('source'));
        $id = $request->query('id', $request->input('id'));
        return response()->json($this->sunat->documentFiles($source, $id));
    }

    public function download(Request $request)
    {
        $source = (string)$request->query('source', $request->input('source'));
        $id = $request->query('id', $request->input('id'));
        $type = (string)$request->query('type', $request->input('type', 'zip'));
        $file = $this->sunat->downloadDocumentFile($source, $id, $type);
        if (empty($file['ok'])) {
            return response()->json(['ok' => false, 'message' => $file['message'] ?? 'No se pudo descargar el archivo.'], $file['status'] ?? 400);
        }
        $filename = preg_replace('/[^A-Za-z0-9_\.\-]/', '_', (string)$file['filename']);
        return response($file['content'], 200, [
            'Content-Type' => $file['mime'] ?? 'application/octet-stream',
            'Content-Disposition' => 'attachment; filename="'.$filename.'"',
            'Cache-Control' => 'no-store, no-cache, must-revalidate, max-age=0',
        ]);
    }

    public function cron(Request $request): JsonResponse
    {
        if ($request->isMethod('post') || $request->isMethod('put')) {
            return response()->json(['ok' => true, 'cron' => $this->sunat->cronConfig($request->all())]);
        }
        return response()->json(['ok' => true, 'cron' => $this->sunat->cronConfig()]);
    }

    public function runCron(Request $request): JsonResponse
    {
        return response()->json($this->sunat->runCronNow($request->all()));
    }

    private function documentsFromRequest(Request $request): array
    {
        $docs = $request->input('documents', []);
        if (!$docs && $request->filled('source') && $request->filled('id')) {
            $docs = [['source' => $request->input('source'), 'id' => $request->input('id')]];
        }
        return is_array($docs) ? array_values($docs) : [];
    }
}
