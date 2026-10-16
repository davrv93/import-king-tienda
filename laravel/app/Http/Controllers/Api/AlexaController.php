<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\OAuthAccessToken;
use App\Services\SemanticDispatcher;
use App\User;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Str;

/**
 * Puente Alexa → asistente Gemini (Eule). El skill de Alexa captura la frase
 * completa del usuario (slot AMAZON.SearchQuery) y la POSTea aquí; este endpoint
 * resuelve la empresa desde el token de vinculación de cuenta, se la pasa al MISMO
 * asistente Gemini del sistema (EuleController@ask) y devuelve la respuesta hablada.
 * Así una sola arquitectura cubre reporte del día, consultas del dueño y búsqueda
 * de productos, sin programar decenas de intents.
 */
class AlexaController extends Controller
{
    // POST /alexa/webhook  (público; la seguridad la da el token de la cuenta vinculada)
    public function webhook(Request $request)
    {
        $body = $request->all();
        $type = (string) data_get($body, 'request.type', '');

        // Token de la cuenta vinculada (Alexa lo manda en el cuerpo). Fallback de
        // prueba por header para poder validar el puente con curl/simulador.
        $accessToken = data_get($body, 'session.user.accessToken')
            ?? data_get($body, 'context.System.user.accessToken')
            ?? $request->header('X-Alexa-Test-Token');

        $tenant = $this->resolveTenantFromToken($accessToken);

        if ($type === 'SessionEndedRequest') {
            return response()->json(['version' => '1.0']);
        }

        if (! $tenant) {
            return $this->speak('Para ayudarte necesito que vincules tu cuenta de PjgFactSalud en la aplicación de Alexa. Ve a Skills, busca este skill y toca Vincular cuenta.', true);
        }

        // Contexto multi-tenant para que el asistente use los datos de ESTA botica.
        app()->instance('tenant', $tenant->company);
        Auth::setUser($tenant->user);
        $marca = $tenant->company->nombre_comercial ?? $tenant->company->razon_social ?? 'tu botica';

        if ($type === 'LaunchRequest') {
            return $this->speak("Hola, soy tu asistente de {$marca}. Dime, por ejemplo: pregunta cuánto vendí ayer, o pregunta qué está por agotarse. ¿Qué quieres saber?", false);
        }

        if ($type === 'IntentRequest') {
            $intent = (string) data_get($body, 'request.intent.name', '');

            if (in_array($intent, ['AMAZON.StopIntent', 'AMAZON.CancelIntent', 'AMAZON.NoIntent'], true)) {
                return $this->speak('¡Hasta luego!', true);
            }
            if ($intent === 'AMAZON.HelpIntent') {
                return $this->speak('Pregúntame lo que quieras de tu negocio. Por ejemplo: dame el reporte de hoy, cuánto vendí ayer, qué productos están por agotarse, o tienes paracetamol.', false);
            }

            $query = $this->extractQuery($body);
            if ($query === '') {
                return $this->speak('No te entendí bien. Intenta empezando con la palabra pregunta. Por ejemplo: pregunta cuánto vendí hoy.', false);
            }

            $answer = $this->askAssistant($query);
            return $this->speak($answer, false);
        }

        return $this->speak('No entendí eso. ¿Puedes repetirlo?', false);
    }

    /** Extrae la frase del usuario del slot de consulta libre (o del primer slot con valor). */
    private function extractQuery(array $body): string
    {
        $slots = (array) data_get($body, 'request.intent.slots', []);
        $q = data_get($slots, 'query.value') ?? data_get($slots, 'consulta.value');
        if (! $q) {
            foreach ($slots as $slot) {
                if (is_array($slot) && ! empty($slot['value'])) { $q = $slot['value']; break; }
            }
        }
        return is_string($q) ? trim($q) : '';
    }

    /** Resuelve empresa + usuario desde un token OAuth (misma lógica que OAuthTokenMiddleware). */
    private function resolveTenantFromToken(?string $plain): ?object
    {
        $plain = trim((string) $plain);
        if ($plain === '') return null;
        $hash = hash('sha256', $plain);
        $token = OAuthAccessToken::where('id', $hash)->where('revoked', false)->first();
        if (! $token || ($token->expires_at && $token->expires_at->isPast())) return null;
        $user = \App\User::where('id', $token->user_id)->where('is_active', true)->first();
        if (! $user) return null;
        $companyId = $token->company_id ?: $user->company_id;
        $company = DB::table('companies')->where('id', $companyId)->first();
        if (! $company) return null;
        return (object) ['user' => $user, 'company' => $company];
    }

    /** Puente al asistente Gemini del sistema (Eule). Devuelve texto plano para hablar. */
    private function askAssistant(string $query): string
    {
        try {
            $req = Request::create('/eule/ask', 'POST', ['query' => $query, 'mode' => 'voice']);
            $resp = app(EuleController::class)->ask($req, app(SemanticDispatcher::class));
            $json = json_decode($resp->getContent(), true);
            $text = trim((string) ($json['text'] ?? ''));
            return $text !== '' ? $text : 'No encontré una respuesta para eso. ¿Puedes preguntarlo de otra forma?';
        } catch (\Throwable $e) {
            return 'Tuve un problema al consultar tus datos. Intenta de nuevo en un momento.';
        }
    }

    /** Respuesta con formato Alexa Skills Kit (voz plana, sin markdown, dentro del límite). */
    private function speak(string $text, bool $end)
    {
        $clean = trim(preg_replace('/[*_#`>\[\]]+/', '', (string) $text));
        $clean = preg_replace('/\s{2,}/', ' ', $clean);
        if (mb_strlen($clean) > 6500) $clean = mb_substr($clean, 0, 6500) . '…';
        $response = [
            'outputSpeech' => ['type' => 'PlainText', 'text' => $clean !== '' ? $clean : 'Listo.'],
            'shouldEndSession' => $end,
        ];
        // Reprompt: si la sesión sigue abierta, Alexa vuelve a escuchar en vez de
        // cerrar con un sonido cuando el usuario tarda o no matchea a la primera.
        if (! $end) {
            $response['reprompt'] = ['outputSpeech' => ['type' => 'PlainText', 'text' => '¿Qué más quieres saber? Puedes decir, por ejemplo: pregunta qué está por vencer.']];
        }
        return response()->json(['version' => '1.0', 'response' => $response]);
    }

    // ── Vinculación de cuenta de Alexa (OAuth implicit grant) ───────────────────
    // Alexa abre GET /oauth/authorize?response_type=token&client_id=...&redirect_uri=...&state=...
    // El dueño ingresa su correo/clave; emitimos un token de larga duración y
    // redirigimos a Alexa con el token en el fragmento (#access_token=...).

    /** GET /oauth/authorize — muestra el formulario de login para vincular. */
    public function authorizeForm(Request $request)
    {
        $redirectUri = (string) $request->query('redirect_uri', '');
        $state = (string) $request->query('state', '');
        $clientId = (string) $request->query('client_id', '');
        if (! $this->isAmazonRedirect($redirectUri)) {
            return response('URL de redirección no permitida.', 400);
        }
        $err = $request->query('error') ? '<div class="err">Correo o contraseña incorrectos. Intenta de nuevo.</div>' : '';
        $h = fn ($s) => htmlspecialchars((string) $s, ENT_QUOTES);
        $html = '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Vincular con Alexa · PjgFactSalud</title>'
            . '<style>*{box-sizing:border-box}body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#0b1220;color:#0f172a;display:grid;place-items:center;min-height:100vh}'
            . '.card{background:#fff;width:360px;max-width:92vw;border-radius:16px;box-shadow:0 20px 60px rgba(0,0,0,.4);padding:26px 24px}'
            . 'h1{font-size:18px;margin:0 0 4px}.sub{color:#64748b;font-size:13px;margin:0 0 18px}label{display:block;font-size:12px;font-weight:700;color:#475569;margin:12px 0 5px}'
            . 'input{width:100%;padding:11px 12px;border:1.5px solid #dde4ec;border-radius:10px;font-size:14px}button{width:100%;margin-top:18px;padding:12px;border:0;border-radius:10px;background:#067a6f;color:#fff;font-size:15px;font-weight:700;cursor:pointer}'
            . '.err{background:#fde8e8;color:#b3122e;border-radius:9px;padding:9px 11px;font-size:13px;margin-bottom:12px}.lg{display:flex;align-items:center;gap:9px;margin-bottom:14px}.lg b{font-size:15px}.mk{width:34px;height:34px;border-radius:9px;background:#067a6f;color:#fff;display:grid;place-items:center;font-weight:800}</style></head>'
            . '<body><form class="card" method="POST" action="/api/oauth/authorize">'
            . '<div class="lg"><span class="mk">◗</span><b>PjgFactSalud</b></div>'
            . '<h1>Vincular con Alexa</h1><p class="sub">Ingresa tu cuenta para que Alexa consulte tu botica.</p>'
            . $err
            . '<input type="hidden" name="redirect_uri" value="' . $h($redirectUri) . '">'
            . '<input type="hidden" name="state" value="' . $h($state) . '">'
            . '<input type="hidden" name="client_id" value="' . $h($clientId) . '">'
            . '<label>Correo</label><input type="email" name="email" required autocomplete="username">'
            . '<label>Contraseña</label><input type="password" name="password" required autocomplete="current-password">'
            . '<button type="submit">Vincular cuenta</button></form></body></html>';
        return response($html, 200)->header('Content-Type', 'text/html; charset=utf-8');
    }

    /** POST /oauth/authorize — valida credenciales, emite token y redirige a Alexa. */
    public function authorizeSubmit(Request $request)
    {
        $redirectUri = (string) $request->input('redirect_uri', '');
        $state = (string) $request->input('state', '');
        if (! $this->isAmazonRedirect($redirectUri)) {
            return response('URL de redirección no permitida.', 400);
        }
        $email = strtolower(trim((string) $request->input('email', '')));
        $password = (string) $request->input('password', '');
        $user = User::where('email', $email)->where('is_active', true)->first();

        $back = '/api/oauth/authorize?response_type=token&error=1'
            . '&redirect_uri=' . urlencode($redirectUri)
            . '&state=' . urlencode($state)
            . '&client_id=' . urlencode((string) $request->input('client_id', ''));
        if (! $user || ! Hash::check($password, $user->password)) {
            return redirect($back);
        }

        // Token de larga duración para la cuenta vinculada (Alexa no refresca en implicit).
        $plain = Str::random(80);
        // 30 días, no 365 (auditoría 13-09-2026 · A-02). Un token de un año que
        // no aparece como sesión normal es una llave olvidada: si se filtra, no
        // hay nada que lo caduque antes de que alguien se dé cuenta.
        $ttlSeconds = 30 * 24 * 3600;
        $data = [
            'id' => hash('sha256', $plain),
            'user_id' => $user->id,
            'client_id' => (string) $request->input('client_id', config('oauth.client_id')),
            'name' => 'Alexa Account Link',
            'revoked' => false,
            'expires_at' => now()->addSeconds($ttlSeconds),
            'created_at' => now(),
            'updated_at' => now(),
        ];
        if (\Illuminate\Support\Facades\Schema::hasColumn('oauth_access_tokens', 'company_id')) $data['company_id'] = $user->company_id;
        if (\Illuminate\Support\Facades\Schema::hasColumn('oauth_access_tokens', 'scopes')) $data['scopes'] = json_encode(['*']);
        DB::table('oauth_access_tokens')->insert($data);

        $sep = str_contains($redirectUri, '#') ? '&' : '#';
        $target = $redirectUri . $sep . 'access_token=' . urlencode($plain)
            . '&token_type=Bearer&expires_in=' . $ttlSeconds
            . '&state=' . urlencode($state);
        return redirect()->away($target);
    }

    /** GET /alexa/privacidad — Política de privacidad (requerida por Amazon para account linking). */
    public function privacy()
    {
        $html = '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Política de Privacidad · Asistente de voz PjgFactSalud</title>'
            . '<style>*{box-sizing:border-box}body{margin:0;background:#eef2f6;color:#0f172a;font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;line-height:1.65}'
            . '.wrap{max-width:760px;margin:0 auto;padding:26px 20px 60px}.card{background:#fff;border:1px solid #e4e9f0;border-radius:16px;padding:28px 30px;box-shadow:0 10px 34px rgba(15,23,42,.08)}'
            . 'h1{font-size:24px;margin:0 0 4px}.sub{color:#64748b;font-size:13px;margin:0 0 18px}h2{font-size:15px;color:#067a6f;margin:22px 0 6px}p,li{font-size:14.5px;color:#334155}a{color:#067a6f}.foot{color:#94a3b8;font-size:12px;text-align:center;margin-top:22px}'
            . '@media(prefers-color-scheme:dark){body{background:#0b1220;color:#eef2f8}.card{background:#121a2b;border-color:#22304a;box-shadow:none}.sub,p,li{color:#c6d0de}h2{color:#3fd0be}a{color:#3fd0be}}</style></head><body><div class="wrap"><div class="card">'
            . '<h1>Política de Privacidad</h1><p class="sub">Asistente de voz (Alexa) de PjgFactSalud · PJG System S.A.C. · Vigente desde el 10 de agosto de 2026</p>'
            . '<p>Este documento explica qué información maneja el asistente de voz de PjgFactSalud (el “Skill”) cuando lo usas a través de Alexa, y cómo la protegemos.</p>'
            . '<h2>1. Qué información usamos</h2><p>El Skill está pensado para el <b>personal autorizado de una botica o farmacia</b>. Para funcionar necesita:</p><ul>'
            . '<li><b>Vinculación de cuenta:</b> al vincular, ingresas el correo y contraseña de tu cuenta de PjgFactSalud. Usamos esas credenciales <b>únicamente</b> para verificar tu identidad y saber a qué empresa (botica) perteneces. La contraseña <b>no se almacena</b> por el Skill; se genera un token de acceso para mantener la sesión.</li>'
            . '<li><b>Consultas por voz:</b> el texto de lo que preguntas se procesa para entender tu consulta y responderla con datos de tu propio negocio (ventas, stock, vencimientos, productos, etc.).</li></ul>'
            . '<h2>2. Para qué la usamos</h2><p>Exclusivamente para responder tus consultas operativas del negocio. <b>No</b> vendemos, alquilamos ni compartimos tu información con terceros con fines publicitarios ni de marketing.</p>'
            . '<h2>3. Con quién se procesa</h2><ul><li><b>Amazon Alexa</b> transmite tu voz y la solicitud a nuestro servidor.</li><li><b>Google (Gemini)</b> se usa para interpretar tu pregunta y redactar la respuesta en lenguaje natural. Solo se envía el texto de la consulta y los datos necesarios para responderla.</li><li>Los datos de tu negocio residen en la infraestructura de PjgFactSalud, aislados por empresa (multi-tenant).</li></ul>'
            . '<h2>4. Conservación y control</h2><p>El token de vinculación se conserva mientras la cuenta esté vinculada. Puedes <b>desvincular</b> el Skill en cualquier momento desde la app de Alexa (Skills → este Skill → Desvincular cuenta), lo que revoca el acceso.</p>'
            . '<h2>5. Menores de edad</h2><p>El Skill está dirigido a personal de negocios y <b>no</b> está destinado a menores de 13 años.</p>'
            . '<h2>6. Compras y publicidad</h2><p>El Skill <b>no</b> realiza compras ni cobra dinero, y <b>no</b> contiene publicidad.</p>'
            . '<h2>7. Seguridad</h2><p>El acceso a los datos requiere una cuenta válida y vinculada; las comunicaciones usan HTTPS. Cada empresa solo accede a su propia información.</p>'
            . '<h2>8. Contacto</h2><p>Ante cualquier consulta sobre privacidad, escríbenos a <a href="mailto:ventastecnologicas@pjgsystem.com">ventastecnologicas@pjgsystem.com</a>.</p>'
            . '<div class="foot">© 2026 PJG SYSTEM S.A.C. · PjgFactSalud</div></div></div></body></html>';
        return response($html, 200)->header('Content-Type', 'text/html; charset=utf-8');
    }

    /** GET /alexa/terminos — Términos de uso del Skill. */
    public function terms()
    {
        $html = '<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Términos de Uso · Asistente de voz PjgFactSalud</title>'
            . '<style>*{box-sizing:border-box}body{margin:0;background:#eef2f6;color:#0f172a;font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;line-height:1.65}'
            . '.wrap{max-width:760px;margin:0 auto;padding:26px 20px 60px}.card{background:#fff;border:1px solid #e4e9f0;border-radius:16px;padding:28px 30px;box-shadow:0 10px 34px rgba(15,23,42,.08)}'
            . 'h1{font-size:24px;margin:0 0 4px}.sub{color:#64748b;font-size:13px;margin:0 0 18px}h2{font-size:15px;color:#067a6f;margin:22px 0 6px}p,li{font-size:14.5px;color:#334155}a{color:#067a6f}.foot{color:#94a3b8;font-size:12px;text-align:center;margin-top:22px}'
            . '@media(prefers-color-scheme:dark){body{background:#0b1220;color:#eef2f8}.card{background:#121a2b;border-color:#22304a;box-shadow:none}.sub,p,li{color:#c6d0de}h2{color:#3fd0be}a{color:#3fd0be}}</style></head><body><div class="wrap"><div class="card">'
            . '<h1>Términos de Uso</h1><p class="sub">Asistente de voz (Alexa) de PjgFactSalud · PJG System S.A.C. · Vigente desde el 10 de agosto de 2026</p>'
            . '<p>Al usar el asistente de voz de PjgFactSalud (el “Skill”) a través de Alexa, aceptas estos Términos de Uso.</p>'
            . '<h2>1. Descripción del servicio</h2><p>El Skill permite al personal autorizado de una botica o farmacia consultar por voz información de su propio negocio (ventas, stock, vencimientos, productos, entre otros) registrada en la plataforma PjgFactSalud.</p>'
            . '<h2>2. Cuenta y acceso</h2><p>Para usar el Skill debes vincular una cuenta válida y activa de PjgFactSalud. Eres responsable de mantener la confidencialidad de tus credenciales y del uso que se haga con tu cuenta. Cada empresa accede únicamente a su propia información.</p>'
            . '<h2>3. Uso aceptable</h2><p>Te comprometes a usar el Skill de forma lícita y solo para fines relacionados con la gestión de tu negocio. No debes intentar acceder a datos de terceros ni interferir con el servicio.</p>'
            . '<h2>4. Disponibilidad</h2><p>El Skill se ofrece “tal cual” y “según disponibilidad”. Podría presentar interrupciones por mantenimiento o causas ajenas. Las respuestas son referenciales y no reemplazan la revisión directa en el sistema para decisiones críticas.</p>'
            . '<h2>5. Limitación de responsabilidad</h2><p>En la medida permitida por la ley, PJG System S.A.C. no será responsable por daños indirectos o pérdidas derivadas del uso o la imposibilidad de uso del Skill.</p>'
            . '<h2>6. Cambios</h2><p>Podemos actualizar estos Términos y las funciones del Skill. El uso continuado implica la aceptación de los cambios.</p>'
            . '<h2>7. Privacidad</h2><p>El tratamiento de datos se rige por nuestra <a href="/api/alexa/privacidad">Política de Privacidad</a>.</p>'
            . '<h2>8. Contacto y ley aplicable</h2><p>Consultas: <a href="mailto:ventastecnologicas@pjgsystem.com">ventastecnologicas@pjgsystem.com</a>. Estos Términos se rigen por las leyes de la República del Perú.</p>'
            . '<div class="foot">© 2026 PJG SYSTEM S.A.C. · PjgFactSalud</div></div></div></body></html>';
        return response($html, 200)->header('Content-Type', 'text/html; charset=utf-8');
    }

    /** Solo permite redirigir a dominios de Amazon (Alexa account linking). */
    private function isAmazonRedirect(string $uri): bool
    {
        if ($uri === '') return false;
        $host = strtolower((string) parse_url($uri, PHP_URL_HOST));
        if ($host === '') return false;
        return (bool) preg_match('/(^|\.)amazon\.(com|co\.uk|co\.jp|de|es|fr|it|in|com\.br|com\.mx)$/', $host)
            || $host === 'pitangui.amazon.com' || $host === 'layla.amazon.com' || $host === 'alexa.amazon.co.jp';
    }
}
