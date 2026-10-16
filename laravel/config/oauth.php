<?php
return [
    'client_id'       => env('OAUTH_CLIENT_ID', 'pjg-local-client'),
    // El «secreto» del cliente OAuth es público por diseño en una aplicación
    // de navegador (viaja en el bundle): no protege nada y no se pretende que
    // lo haga. Pero el valor por defecto SÍ importaba: sin la variable, todas
    // las instancias compartían el mismo par y el del repositorio servía en
    // cualquiera. Ahora vacío (auditoría 13-09-2026 · A-06).
    'client_secret'   => env('OAUTH_CLIENT_SECRET', ''),
    // Se escribe aquí y NO con env(): el docker-compose inyecta
    // OAUTH_TOKEN_TTL_HOURS=8 como variable real y Laravel no la sobreescribe
    // con el .env, así que env() devolvería 8. Para hacerlo configurable habría
    // que cambiar el compose (${OAUTH_TOKEN_TTL_HOURS:-12}) y recrear.
    //
    // 12 horas, no 80 (auditoría 13-09-2026 · M-08). Ochenta horas son más de
    // tres días: un token olvidado en el navegador de la botica seguía
    // sirviendo el lunes. Doce cubren el turno más largo con holgura y el
    // front renueva sesión al entrar.
    'token_ttl_hours' => 12,
];
