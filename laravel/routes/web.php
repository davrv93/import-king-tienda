<?php

Route::get('/', function () { return response()->json(['app' => 'Botica Matriz API', 'status' => 'ok']); });

// URL publica de validacion CPE: cliente/contabilidad puede ver estado y descargar PDF/XML/CDR.
// Buscador publico CPE por serie-correlativo.
Route::get('/cpe/consultar', 'SunatPublicDocumentController@consultar');
Route::get('/cpe/search.json', 'SunatPublicDocumentController@search');

Route::get('/cpe/{source}/{id}/{token}', 'SunatPublicDocumentController@show');
Route::get('/cpe/{source}/{id}/{token}/status.json', 'SunatPublicDocumentController@status');
Route::get('/cpe/{source}/{id}/{token}/download', 'SunatPublicDocumentController@download');
