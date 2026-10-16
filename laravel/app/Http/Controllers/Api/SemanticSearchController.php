<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Services\SemanticDispatcher;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;

final class SemanticSearchController extends Controller
{
    public function __invoke(Request $request, SemanticDispatcher $dispatcher): JsonResponse
    {
        $query = (string) ($request->input('q') ?? $request->query('q') ?? '');
        $context = (string) ($request->input('context') ?? $request->query('context') ?? 'all');
        $limit = (int) ($request->input('limit') ?? $request->query('limit') ?? config('semantic_dispatcher.default_limit', 10));
        $limit = max(1, min((int) config('semantic_dispatcher.max_limit', 25), $limit));

        return response()->json($dispatcher->dispatch($query, $context, $limit));
    }
}
