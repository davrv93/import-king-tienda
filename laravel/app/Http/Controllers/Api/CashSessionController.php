<?php
namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Support\BelongsToBranch;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;

/**
 * CashSessionController — PJG Farma v89
 * ─────────────────────────────────────────────────────────────────────────────
 * MULTI-CAJA: permite aperturar más de una caja simultáneamente.
 * Cada caja se identifica por terminal_code único. El POS puede operar
 * con la caja del terminal activo o con cualquiera abierta (selector).
 *
 * Cambios respecto a v88:
 *   - open()    → ya no bloquea si hay otra caja abierta. Sí bloquea si el
 *                 mismo terminal_code ya tiene una caja abierta.
 *   - current() → acepta ?terminal=BOTICA-02 para filtrar por terminal.
 *                 Sin parámetro devuelve la última caja abierta (compat. v88).
 *   - monitor() → KPIs consolidados + listado de todas las cajas abiertas.
 *   - open_sessions endpoint nuevo: lista todas las cajas actualmente abiertas.
 *
 * Todo lo demás (movements, close, approve, report, ticket, attachments)
 * permanece intacto y sigue operando sobre el id de caja específico.
 */
class CashSessionController extends Controller
{
    /* ─── Scope por SUCURSAL (FASE 2 multi-sucursal) ────────────────────────
       Dos verbos distintos, y conviene no confundirlos:

        · LEER  (current, open_sessions, sessions, monitor) → se acota a la
          sucursal activa. Un cajero del local B no tiene por qué ver, ni
          contar en sus KPIs, la caja del local A.
        · ESCRIBIR sobre una caja concreta (close, movement, handover,
          approve) → NO se acota. Operan sobre un id ya cargado, y el cierre
          tiene que poder hacerse desde la vista consolidada o desde otro
          local cuando el cajero se fue sin cerrar. El scope de EMPRESA
          (scopeTenant) sigue siendo la frontera dura en todos los casos.

       Sin sucursal activa (empresa sin branches, o consolidada pedida a
       propósito con «X-Branch-Id: all») el helper no filtra nada y este
       controlador se comporta exactamente como antes de la FASE 2. */
    use BelongsToBranch;

    /** cash_sessions acotada por empresa Y por sucursal activa. */
    private function scopeCaja()
    {
        return $this->queryForBranch($this->scopeTenant(DB::table('cash_sessions')), 'cash_sessions');
    }

    /* ─── Ventas que NO cuentan en el arqueo ────────────────────────────────
       Una sola lista, usada en los TRES sitios que suman la caja (el cierre,
       el recierre y expectedByMethod). Antes estaba escrita a mano en cada uno
       y les faltaba `nota_credito_total`.

       Por qué importa: una boleta que SUNAT ya aceptó NO se puede anular sin
       más — se anula emitiendo una nota de crédito, y entonces la venta queda
       en `nota_credito_total`, no en `anulado`. Con el filtro viejo esa venta
       seguía contando como dinero cobrado.

       Encontrado el 12-09-2026 en Botica Lima: la caja
       CAJA-BOTICA012-20260911-221450 declaraba S/ 3,80 de una boleta anulada
       por la nota de crédito BC01-141255, que SUNAT también aceptó. */
    private const ESTADOS_FUERA_DEL_ARQUEO = ['anulado', 'devuelto', 'nota_credito_total'];

    /* ─── Scope multi-tenant ────────────────────────────────────────────────
       cash_sessions tiene company_id pero este controlador nunca filtraba:
       cajas, KPIs y cierres se mezclaban entre companies. Todas las queries
       pasan ahora por scopeTenant(); sin tenant resuelto no se devuelve nada
       (patrón whereRaw('1=0'), como ProductController). */
    private function tenantId()
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        return $t->id ?? null;
    }

    private function scopeTenant($q, $table = 'cash_sessions')
    {
        if (! Schema::hasColumn($table, 'company_id')) return $q;
        $tid = $this->tenantId();
        if ($tid === null) return $q->whereRaw('1 = 0');
        return $q->where("$table.company_id", $tid);
    }

    private $methods = ['efectivo','yape','plin','tarjeta','transferencia'];

    /* ─── Avisos por WhatsApp ───────────────────────────────────────────────
       Los avisos de caja son de frecuencia 'evento': el comando programado los
       salta a propósito porque no puede adivinar cuándo se abre o se cierra un
       turno. Si no se encolan desde acá, el dueño ve el interruptor encendido y
       no le llega nada nunca.

       Tres reglas, y ninguna es opcional:
        · ENCOLAR, jamás enviar: el cajero está esperando su ticket de cierre y
          no puede quedarse mirando la pantalla mientras el sistema conversa con
          WhatsApp.
        · FUERA de la transacción: en Postgres un INSERT que falla aborta la
          transacción entera. Encolar dentro del DB::transaction del cierre
          convertiría un aviso repetido en un cierre de caja perdido.
        · TODO envuelto: la caja es lo único con consecuencia real; un aviso
          roto no puede tumbarla.

       Qué mensajes salen y cuándo lo decide cada clase de aviso (ventana de
       24 h + huella por sesión): acá no se duplica ese criterio, solo se
       dispara la evaluación. Por eso llamarlo de más no manda nada de más. */
    private function encolarAvisos(array $claves): void
    {
        try {
            $companyId = (int) $this->tenantId();
            if ($companyId <= 0) return;
            if (! class_exists(\App\Support\Avisos\Catalogo::class)) return;

            $cfg = \App\Support\WhatsApp::config($companyId);
            if (! $cfg['configurado'] || ! $cfg['enabled']) return;

            foreach ($claves as $clave) {
                // porClave() respeta el catálogo de ESTE entorno (hay avisos
                // que solo existen en el pod micro); si no aplica, devuelve
                // null y no hay nada que evaluar.
                $clase = \App\Support\Avisos\Catalogo::porClave($clave);
                if (! $clase) continue;
                if (! \App\Support\Avisos\Catalogo::activo($companyId, $clave)) continue;

                foreach ($clase::mensajes($companyId, false) as $m) {
                    if (empty($m['numero']) || empty($m['texto'])) continue;
                    \App\Support\Avisos\Cola::encolar(
                        $companyId,
                        $clave,
                        $m['numero'],
                        $m['texto'],
                        $m['dedupe'] ?? null,
                        (int) ($m['dedupe_horas'] ?? 24)
                    );
                }
            }

            // El descuadre no puede esperar a la siguiente pasada del comando:
            // diez minutos después el cajero ya se fue. Se despacha SOLO ese
            // en cuanto la respuesta ya salió hacia el navegador; el aviso de
            // apertura y cierre normal puede irse con la cola, que sale con su
            // pausa entre mensajes. Si el envío falla, la fila sigue encolada
            // y el comando la reintenta.
            if (in_array('descuadre_caja', $claves, true)) {
                app()->terminating(function () use ($companyId) {
                    try {
                        \App\Support\Avisos\Cola::drenar(5, 0, 0, $companyId, 'descuadre_caja');
                    } catch (\Throwable $e) {
                        \Illuminate\Support\Facades\Log::warning('Descuadre: despacho inmediato falló: ' . $e->getMessage());
                    }
                });
            }
        } catch (\Throwable $e) {
            \Illuminate\Support\Facades\Log::warning('Caja: no se pudo encolar el aviso de WhatsApp: ' . $e->getMessage());
        }
    }

    /* ─── GET /cash/current?terminal=BOTICA-01 ─────────────────────────── */
    public function current(Request $request)
    {
        $q = $this->scopeCaja()->where('status', 'open')->orderByDesc('id');
        if ($request->filled('terminal')) {
            $q->where('terminal_code', $request->query('terminal'));
        }
        // Una caja pertenece al usuario que la abrió: cada usuario ve como
        // "su caja actual" únicamente la que él mismo abrió, nunca la de otro.
        $uid = $this->userId($request);
        if ($uid) {
            $q->where('user_id', $uid);
        }
        $row = $q->first();
        if (!$row) return response()->json(['status' => 'closed']);
        return response()->json($this->sessionPayload($row->id));
    }

    /* ─── GET /cash/open-sessions ───────────────────────────────────────── */
    /** Lista todas las cajas abiertas en este momento (multi-caja). */
    public function openSessions()
    {
        $rows = $this->scopeCaja()
            ->where('status', 'open')
            ->orderBy('opened_at')
            ->get();
        return response()->json($rows);
    }

    /* ─── GET /cash/sessions ────────────────────────────────────────────── */
    /**
     * Alcance de lectura de Caja. Sin la acción cash:view_any el usuario solo
     * ve SUS sesiones (las que abrió); con ella ve todas y puede pedir solo
     * las suyas con own=1. Devuelve el user_id a filtrar o null (= todas).
     */
    private function ownScopeUid(Request $request): ?int
    {
        $user = $request->user();
        $verTodas = $user && \App\Support\Permisos\Permisos::puede($user, 'cash:view_any');
        if ($verTodas && ! $request->boolean('own')) return null;
        $uid = $this->userId($request);
        return $uid ? (int) $uid : null;
    }

    public function sessions(Request $request)
    {
        $q = $this->scopeCaja()->orderByDesc('id');
        $ownUid = $this->ownScopeUid($request);
        if ($ownUid) $q->where('user_id', $ownUid);
        // Filtro por cajero (user_id): solo cuenta para quien puede ver todas;
        // el que está acotado a las propias no puede «mirar» a otro.
        elseif ($request->filled('user_id')) $q->where('user_id', (int) $request->query('user_id'));
        if ($request->filled('status'))    $q->where('status', $request->query('status'));
        if ($request->filled('shift'))     $q->where('shift', $request->query('shift'));
        if ($request->filled('terminal'))  $q->where('terminal_code', $request->query('terminal'));
        if ($request->filled('date_from')) $q->whereDate('opened_at', '>=', $request->query('date_from'));
        if ($request->filled('date_to'))   $q->whereDate('opened_at', '<=', $request->query('date_to'));
        if ($request->filled('search')) {
            $s = '%' . strtolower($request->query('search')) . '%';
            $q->where(function ($qq) use ($s) {
                $qq->whereRaw("lower(code) like ?", [$s])
                   ->orWhereRaw("lower(coalesce(opened_by_name,'')) like ?", [$s])
                   ->orWhereRaw("lower(coalesce(terminal_code,'')) like ?", [$s]);
            });
        }
        $limit = min(100, max(1, (int) $request->query('limit', 30)));
        return response()->json($q->limit($limit)->get());
    }

    /* ─── GET /cash/monitor ─────────────────────────────────────────────── */
    public function monitor(Request $request)
    {
        $dateFrom = $request->query('date_from', date('Y-m-d'));
        $dateTo   = $request->query('date_to', date('Y-m-d'));

        // own=1: el POS pide solo las cajas del propio usuario (una caja no
        // puede ser operada por otro). El monitor las ve todas solo si el rol
        // tiene cash:view_any; si no, queda acotado a las propias.
        $ownUid = $this->ownScopeUid($request);
        // Filtro por cajero elegido en pantalla (solo para quien ve todas).
        $cashierUid = (! $ownUid && $request->filled('user_id')) ? (int) $request->query('user_id') : null;
        $filterUid = $ownUid ?: $cashierUid;

        $openSessions = $this->scopeCaja()
            ->where('status', 'open')
            ->when($filterUid, fn ($q) => $q->where('user_id', $filterUid))
            ->orderBy('opened_at')->get();
        $recent       = $this->scopeCaja()
            ->whereDate('opened_at', '>=', $dateFrom)
            ->whereDate('opened_at', '<=', $dateTo)
            ->when($filterUid, fn ($q) => $q->where('user_id', $filterUid))
            ->orderByDesc('id')->limit(20)->get();

        // Las ventas del monitor también se acotan: si las cajas son del local
        // y el total vendido es de la empresa entera, el arqueo no cuadra
        // nunca y el cajero pasa la tarde buscando una diferencia que no es
        // suya.
        $ventasDelAmbito = fn () => $this->queryForBranch($this->scopeTenant(DB::table('sales'), 'sales'), 'sales');

        $kpis = [
            'open_sessions'  => $openSessions->count(),
            'closed_today'   => $this->scopeCaja()->where('status','closed')->whereDate('closed_at', date('Y-m-d'))->count(),
            'sales_today'    => (float) $ventasDelAmbito()->whereDate('created_at', date('Y-m-d'))->sum('total'),
            'sunat_pending'  => Schema::hasColumn('sales','sunat_status')
                ? $ventasDelAmbito()->where('sunat_status','pendiente_envio')->count() : 0,
            'diff_today'     => (float) $this->scopeCaja()->whereDate('closed_at', date('Y-m-d'))->sum('difference'),
        ];

        $alerts = [];
        if ($kpis['open_sessions'] === 0) {
            $alerts[] = ['type'=>'danger','message'=>'No hay caja abierta. El POS debe bloquear ventas.'];
        }
        // Multi-caja: múltiples cajas abiertas es VÁLIDO — solo advertimos si hay dos con el mismo terminal
        $terminalGroups = $openSessions->groupBy('terminal_code');
        foreach ($terminalGroups as $terminal => $group) {
            if ($group->count() > 1) {
                $alerts[] = ['type'=>'danger','message'=>"Terminal '$terminal' tiene {$group->count()} cajas abiertas simultáneas. Cierra el duplicado."];
            }
        }
        foreach ($openSessions as $open) {
            $conciliation = $this->expectedByMethod($open->id, true);
            if (($conciliation['efectivo']['expected'] ?? 0) >= 1500) {
                $alerts[] = ['type'=>'warning','message'=>"Caja {$open->code} ({$open->terminal_code}): efectivo alto (S/ ".number_format($conciliation['efectivo']['expected'],2)."). Considerar retiro parcial."];
            }
        }
        if ($kpis['sunat_pending'] > 0) {
            $alerts[] = ['type'=>'warning','message'=>'Hay comprobantes pendientes de envío SUNAT/dry-run.'];
        }

        // Payload de la caja más reciente para compatibilidad con v88
        $latestOpen = $openSessions->last();
        return response()->json([
            'current'          => $latestOpen ? $this->sessionPayload($latestOpen->id) : ['status'=>'closed'],
            'open_sessions'    => $openSessions,   // ← NUEVO: todas las cajas abiertas
            'kpis'             => $kpis,
            'alerts'           => $alerts,
            'recent_sessions'  => $recent,
        ]);
    }

    /* ─── POST /cash/open ───────────────────────────────────────────────── */
    /**
     * Multi-caja: un mismo terminal NO puede tener dos cajas abiertas.
     * Terminales distintos SÍ pueden tener cajas simultáneas.
     */
    public function open(Request $request)
    {
        $terminalCode = $request->input('terminal_code', \App\Domain\BusinessProfiles\BusinessProfile::forTenant()->defaultTerminal());
        $storeCode    = $request->input('store_code', 'MATRIZ');

        $opening = (float) $request->input('opening_amount', 0);
        if ($opening < 0) {
            return response()->json(['message' => 'El monto inicial no puede ser negativo.'], 422);
        }

        // Chequeo + creación en una sola transacción. lockForUpdate() por sí
        // solo NO basta: SELECT ... FOR UPDATE solo bloquea filas YA
        // EXISTENTES, así que si dos requests concurrentes llegan cuando
        // todavía no hay ninguna caja 'open' para el terminal, ambos SELECT
        // devuelven 0 filas (nada que bloquear) y ambos proceden a
        // insertGetId -> dos cajas abiertas para el mismo terminal. Por eso
        // se toma primero un advisory lock de Postgres a nivel de aplicación
        // (pg_advisory_xact_lock), que sí serializa aunque no haya fila: la
        // segunda transacción concurrente espera a que la primera haga
        // commit/rollback, y al reanudar ve la sesión ya creada por la
        // primera y falla limpiamente con 409/422. Además hay un índice
        // único parcial en BD (cash_sessions_open_terminal_unique) como
        // tercera defensa.
        $existing = null;
        try {
            $id = DB::transaction(function () use ($request, $terminalCode, $storeCode, $opening, &$existing) {
                // El cerrojo incluye la sucursal: «CAJA-01» de Miraflores y
                // «CAJA-01» de Surco son terminales DISTINTOS y no tienen por
                // qué esperarse entre sí. Sin esto, dos locales que usan la
                // misma convención de nombres se serializan sin motivo.
                DB::statement('SELECT pg_advisory_xact_lock(hashtext(?))', [
                    $terminalCode . '#' . (string) ($this->branchIdForInsert() ?? 0),
                ]);

                $found = $this->scopeCaja()
                    ->where('status', 'open')
                    ->where('terminal_code', $terminalCode)
                    ->lockForUpdate()
                    ->first();
                if ($found) {
                    $existing = $found;
                    return null;
                }

                // Código único: incluye terminal para distinguir cajas simultáneas
                $termSlug = strtoupper(preg_replace('/[^A-Z0-9]/i', '', $terminalCode));
                $code = 'CAJA-' . $termSlug . '-' . date('Ymd-His');

                $insert = [
                    'code'             => $code,
                    'terminal_code'    => $terminalCode,
                    'store_code'       => $storeCode,
                    'user_id'          => $this->userId($request),
                    'opened_by_name'   => $this->userName($request),
                    'shift'            => $request->input('shift', 'Mañana'),
                    'currency'         => 'PEN',
                    'opening_amount'   => $opening,
                    'expected_cash'    => $opening,
                    'expected_yape'    => 0,
                    'expected_plin'    => 0,
                    'expected_card'    => 0,
                    'expected_transfer'=> 0,
                    'status'           => 'open',
                    'approval_status'  => 'none',
                    'opened_at'        => now(),
                    'ip_address'       => $request->ip(),
                    'user_agent'       => substr((string) $request->userAgent(), 0, 500),
                    'created_at'       => now(),
                    'updated_at'       => now(),
                ];
                if (Schema::hasColumn('cash_sessions', 'company_id')) $insert['company_id'] = $this->tenantId();
                // Sucursal donde se abre la caja. null en empresa sin branches
                // (el flujo de siempre) y también si el dueño pidió la vista
                // consolidada: una caja se abre EN un local, no en la suma de
                // todos, así que en ese caso no se inventa ninguna.
                if (Schema::hasColumn('cash_sessions', 'branch_id')) $insert['branch_id'] = $this->branchIdForInsert();
                return DB::table('cash_sessions')->insertGetId($insert);
            });
        } catch (\Illuminate\Database\QueryException $e) {
            if ($this->isUniqueTerminalViolation($e)) {
                return response()->json(['message' => "El terminal '$terminalCode' ya tiene una caja abierta. Dos personas no pueden operar la misma caja: usa otro terminal o pídele que la cierre."], 409);
            }
            throw $e;
        }

        if ($existing) {
            $quien = $existing->opened_by_name ? " por {$existing->opened_by_name}" : '';
            return response()->json([
                'message' => "El terminal '$terminalCode' ya tiene una caja abierta{$quien} (#{$existing->code}). Dos personas no pueden operar la misma caja: usa otro terminal o pídele que la cierre.",
                'session' => $existing,
            ], 422);
        }

        $this->audit($request, 'cash_session', $id, 'opened', [
            'opening_amount' => $opening,
            'terminal_code'  => $terminalCode,
        ]);

        // La caja quedó abierta y auditada: recién ahí se avisa. Antes de este
        // punto todavía podía salir por el 409/422 del terminal ocupado, y
        // habría avisado de una apertura que no ocurrió.
        $this->encolarAvisos(['caja']);

        return response()->json($this->sessionPayload($id), 201);
    }

    /* ─── POST /cash/{id}/movements ─────────────────────────────────────── */
    public function movement(Request $request, $id)
    {
        $session = $this->scopeTenant(DB::table('cash_sessions'))->where('id', $id)->where('status', 'open')->first();
        if (!$session) return response()->json(['message' => 'Caja no encontrada o cerrada.'], 404);
        $type   = $request->input('type', 'retiro');
        $method = $request->input('method', 'efectivo');
        $amount = (float) $request->input('amount', 0);
        if ($amount <= 0) return response()->json(['message' => 'El monto debe ser mayor a cero.'], 422);
        if (!in_array($method, $this->methods)) return response()->json(['message' => 'Método no permitido.'], 422);
        $signed = in_array($type, ['retiro','gasto','deposito_banco']) ? -1 * $amount : $amount;
        $code   = 'MOV-' . date('Ymd-His') . '-' . rand(100, 999);
        $movId  = DB::table('cash_movements')->insertGetId([
            'cash_session_id'  => $id,
            'code'             => $code,
            'type'             => $type,
            'method'           => $method,
            'amount'           => $signed,
            'reason'           => $request->input('reason'),
            'reference'        => $request->input('reference'),
            'user_id'          => $this->userId($request),
            'user_name'        => $this->userName($request),
            'approval_status'  => abs($signed) >= 500 ? 'pending' : 'none',
            'payload_json'     => json_encode($request->input('payload', [])),
            'created_at'       => now(),
            'updated_at'       => now(),
        ]);
        $this->incrementExpected($id, $method, $signed);
        $this->audit($request, 'cash_movement', $movId, 'created', ['type'=>$type,'method'=>$method,'amount'=>$signed]);
        return response()->json($this->sessionPayload($id), 201);
    }

    /* ─── POST /cash/{id}/close ─────────────────────────────────────────── */
    public function close(Request $request, $id)
    {
        $session = $this->scopeTenant(DB::table('cash_sessions'))->where('id', $id)->where('status', 'open')->first();
        if (!$session) return response()->json(['message' => 'Caja no encontrada o ya cerrada.'], 404);
        // Cerrar la caja de OTRO requiere la acción cash:close_any (admin y
        // supervisor por defecto; configurable con Personalizar Roles). Antes
        // cualquier usuario podía cerrar cualquier sesión por id — así se
        // cerró por error una caja ajena el 02/09.
        $user = $request->user();
        if ($user && (int) $session->user_id !== (int) $user->id
            && ! \App\Support\Permisos\Permisos::puede($user, 'cash:close_any')) {
            \App\Support\Permisos\Permisos::registrar($user, 'cash:close_any', 'rechazada',
                ($session->code ?? ('caja #' . $id)) . ' · de ' . ($session->opened_by_name ?? '?'));
            return response()->json(['message' => 'Esta caja la abrió ' . ($session->opened_by_name ?? 'otro usuario') . ': solo su dueño (o un supervisor) puede cerrarla.'], 403);
        }
        $expected = $this->expectedByMethod($id, true);
        $counted  = [
            'efectivo'      => (float) $request->input('counted_cash',     $request->input('counted.efectivo',     0)),
            'yape'          => (float) $request->input('counted_yape',     $request->input('counted.yape',         0)),
            'plin'          => (float) $request->input('counted_plin',     $request->input('counted.plin',         0)),
            'tarjeta'       => (float) $request->input('counted_card',     $request->input('counted.tarjeta',      0)),
            'transferencia' => (float) $request->input('counted_transfer', $request->input('counted.transferencia',0)),
        ];
        $totalExpected = 0; $totalCounted = 0; $rows = [];
        foreach ($this->methods as $m) {
            $exp = (float) ($expected[$m]['expected'] ?? 0);
            $cnt = (float) ($counted[$m] ?? 0);
            $totalExpected += $exp; $totalCounted += $cnt;
            $rows[] = ['method'=>$m,'expected_amount'=>$exp,'counted_amount'=>$cnt,'difference'=>$cnt-$exp,'transaction_count'=>(int)($expected[$m]['transactions']??0),'references'=>$expected[$m]['references']??[]];
        }
        $respuesta = DB::transaction(function () use ($request,$id,$counted,$rows,$totalCounted,$totalExpected) {
            DB::table('cash_reconciliations')->where('cash_session_id', $id)->delete();
            foreach ($rows as $r) {
                DB::table('cash_reconciliations')->insert(['cash_session_id'=>$id,'method'=>$r['method'],'expected_amount'=>$r['expected_amount'],'counted_amount'=>$r['counted_amount'],'difference'=>$r['difference'],'transaction_count'=>$r['transaction_count'],'references_json'=>json_encode($r['references']),'created_at'=>now(),'updated_at'=>now()]);
            }
            DB::table('cash_sessions')->where('id', $id)->update([
                'counted_cash'      => $counted['efectivo'],
                'counted_yape'      => $counted['yape'],
                'counted_plin'      => $counted['plin'],
                'counted_card'      => $counted['tarjeta'],
                'counted_transfer'  => $counted['transferencia'],
                'total_sales'       => (float) DB::table('sales')->where('cash_session_id',$id)->whereNotIn('status', self::ESTADOS_FUERA_DEL_ARQUEO)->sum('total'),
                'difference'        => $totalCounted - $totalExpected,
                'denominations_json'=> json_encode($request->input('denominations', [])),
                'closure_json'      => json_encode(['expected'=>$totalExpected,'counted'=>$totalCounted,'rows'=>$rows]),
                'notes'             => $request->input('notes'),
                'status'            => 'closed',
                'closed_at'         => now(),
                'closed_by'         => $this->userId($request),
                'closed_by_name'    => $this->userName($request),
                'approval_status'   => abs($totalCounted - $totalExpected) > 5 ? 'pending' : 'none',
                'updated_at'        => now(),
            ]);
            $this->audit($request,'cash_session',$id,'closed',['difference'=>$totalCounted-$totalExpected,'rows'=>$rows]);
            $payload = $this->sessionPayload($id);
            $payload->closure_ticket = $this->storeClosureTicket($request, $id, $rows, $totalExpected, $totalCounted);
            return response()->json($payload);
        });

        // Con la transacción YA confirmada: el cierre es lo que tiene
        // consecuencia y no puede depender de la cola de WhatsApp. Si el
        // conteo cuadró, DescuadreCajaAviso no devuelve nada — esa decisión es
        // suya, no del controlador.
        $this->encolarAvisos(['caja', 'descuadre_caja']);

        return $respuesta;
    }

    /* ─── POST /cash/{id}/handover ──────────────────────────────────────── */
    /**
     * Cambio de turno EXPRESS (Caja micro): en una sola transacción cierra la
     * caja del cajero saliente con arqueo parcial CIEGO y abre la del cajero
     * entrante en el MISMO terminal. El «día global» NO se cierra: solo
     * termina la sesión del cajero.
     *
     *   - Ciego: el saliente declara únicamente el efectivo del cajón
     *     (declared_cash); el esperado lo calcula SOLO el servidor y recién
     *     se revela en el ticket/diferencia. Yape/Plin/tarjeta/transferencia
     *     no viven en el cajón: se concilian automáticamente contra el
     *     esperado del sistema (queda explícito en la observación).
     *   - Diferencia de efectivo con la misma regla que close(): |dif| > 5
     *     deja el cierre en approval_status='pending' (flujo de aprobación
     *     existente). Ticket de cierre parcial vía storeClosureTicket().
     *   - La caja nueva hereda terminal/sede, fondo = efectivo declarado y
     *     opened_by_name = cajero entrante. user_id se mantiene el del
     *     solicitante: en micro el login es compartido y current()/monitor
     *     filtran por user_id — cambiarlo dejaría al POS sin "su" caja.
     *     next_user_id (opcional) solo se registra en la auditoría.
     */
    public function handover(Request $request, $id)
    {
        $session = $this->scopeTenant(DB::table('cash_sessions'))->where('id', $id)->where('status', 'open')->first();
        if (!$session) return response()->json(['message' => 'Caja no encontrada o ya cerrada.'], 404);

        if (!is_numeric($request->input('declared_cash'))) {
            return response()->json(['message' => 'Declara el efectivo contado en el cajón.'], 422);
        }
        $declared = round((float) $request->input('declared_cash'), 2);
        if ($declared < 0) return response()->json(['message' => 'El efectivo declarado no puede ser negativo.'], 422);

        $nextName = trim((string) $request->input('next_cashier_name', ''));
        if ($nextName === '') return response()->json(['message' => 'Indica quién recibe la caja (cajero entrante).'], 422);
        $nextName = mb_substr($nextName, 0, 120);

        // next_user_id: solo trazabilidad (auditoría); nunca cambia el dueño
        // de la sesión (ver nota de user_id arriba). Se valida contra el tenant.
        $nextUserId = (int) $request->input('next_user_id', 0) ?: null;
        if ($nextUserId && Schema::hasTable('users') && Schema::hasColumn('users', 'company_id')) {
            $belongs = DB::table('users')->where('id', $nextUserId)->where('company_id', $this->tenantId())->exists();
            if (!$belongs) $nextUserId = null;
        }

        $terminalCode = $session->terminal_code ?: \App\Domain\BusinessProfiles\BusinessProfile::forTenant()->defaultTerminal();
        $shift        = trim((string) $request->input('shift', '')) !== '' ? $request->input('shift') : ($session->shift ?: 'Mañana');

        $notes = 'Cambio de turno express → ' . $nextName . '. Arqueo ciego: solo se contó el efectivo del cajón; '
               . 'Yape/Plin/tarjeta/transferencia conciliados automáticamente contra el sistema (sin conteo físico).';
        $extra = trim((string) $request->input('notes', ''));
        if ($extra !== '') $notes .= "\n" . $extra;

        $respuesta = DB::transaction(function () use ($request, $id, $declared, $nextName, $nextUserId, $terminalCode, $shift, $notes, $session) {
            // Mismo advisory lock que open(): serializa contra aperturas
            // concurrentes en el terminal aunque todavía no exista fila open.
            DB::statement('SELECT pg_advisory_xact_lock(hashtext(?))', [$terminalCode]);

            $fresh = DB::table('cash_sessions')->where('id', $id)->lockForUpdate()->first();
            if (!$fresh || $fresh->status !== 'open') {
                return response()->json(['message' => 'La caja ya fue cerrada por otra persona. Actualiza la vista.'], 409);
            }

            // Esperado recién DENTRO del lock: ninguna venta puede colarse
            // entre el cálculo y el cierre.
            $expected = $this->expectedByMethod($id, true);
            $counted  = ['efectivo' => $declared];
            foreach (['yape', 'plin', 'tarjeta', 'transferencia'] as $m) {
                $counted[$m] = round((float) ($expected[$m]['expected'] ?? 0), 2);
            }
            $totalExpected = 0; $totalCounted = 0; $rows = [];
            foreach ($this->methods as $m) {
                $exp = (float) ($expected[$m]['expected'] ?? 0);
                $cnt = (float) ($counted[$m] ?? 0);
                $totalExpected += $exp; $totalCounted += $cnt;
                $rows[] = ['method'=>$m,'expected_amount'=>$exp,'counted_amount'=>$cnt,'difference'=>$cnt-$exp,'transaction_count'=>(int)($expected[$m]['transactions']??0),'references'=>$expected[$m]['references']??[]];
            }

            // 1) Cierre parcial de la sesión saliente (mismos campos que close()).
            DB::table('cash_reconciliations')->where('cash_session_id', $id)->delete();
            foreach ($rows as $r) {
                DB::table('cash_reconciliations')->insert(['cash_session_id'=>$id,'method'=>$r['method'],'expected_amount'=>$r['expected_amount'],'counted_amount'=>$r['counted_amount'],'difference'=>$r['difference'],'transaction_count'=>$r['transaction_count'],'references_json'=>json_encode($r['references']),'created_at'=>now(),'updated_at'=>now()]);
            }
            DB::table('cash_sessions')->where('id', $id)->update([
                'counted_cash'      => $counted['efectivo'],
                'counted_yape'      => $counted['yape'],
                'counted_plin'      => $counted['plin'],
                'counted_card'      => $counted['tarjeta'],
                'counted_transfer'  => $counted['transferencia'],
                'total_sales'       => (float) DB::table('sales')->where('cash_session_id',$id)->whereNotIn('status', self::ESTADOS_FUERA_DEL_ARQUEO)->sum('total'),
                'difference'        => $totalCounted - $totalExpected,
                'denominations_json'=> json_encode([]),
                'closure_json'      => json_encode(['expected'=>$totalExpected,'counted'=>$totalCounted,'rows'=>$rows,'handover'=>['next_cashier_name'=>$nextName,'next_user_id'=>$nextUserId,'blind'=>true]]),
                'notes'             => $notes,
                'status'            => 'closed',
                'closed_at'         => now(),
                'closed_by'         => $this->userId($request),
                'closed_by_name'    => $this->userName($request),
                'approval_status'   => abs($totalCounted - $totalExpected) > 5 ? 'pending' : 'none',
                'updated_at'        => now(),
            ]);

            // 2) Apertura del turno entrante en el mismo terminal, fondo = declarado.
            $termSlug = strtoupper(preg_replace('/[^A-Z0-9]/i', '', $terminalCode));
            // EL CÓDIGO DEL ENTRANTE LLEVA SUFIJO «-R» (relevo). Sin él era
            // 'CAJA-<terminal>-<Ymd-His>', el MISMO patrón que la apertura: si el
            // relevo cae en el mismo segundo que la apertura de la saliente, el
            // código coincide y el insert revienta con
            //     SQLSTATE[23505]: ... "cash_sessions_code_unique"
            // En una botica real es raro; en una prueba automática, que abre y
            // releva seguidos, pasó a la primera. El sufijo lo hace distinto por
            // construcción, sin depender del reloj.
            $insert = [
                'code'             => 'CAJA-' . $termSlug . '-' . date('Ymd-His') . '-R',
                'terminal_code'    => $terminalCode,
                'store_code'       => $session->store_code ?: 'MATRIZ',
                'user_id'          => $this->userId($request),
                'opened_by_name'   => $nextName,
                'shift'            => $shift,
                'currency'         => 'PEN',
                'opening_amount'   => $declared,
                'expected_cash'    => $declared,
                'expected_yape'    => 0,
                'expected_plin'    => 0,
                'expected_card'    => 0,
                'expected_transfer'=> 0,
                'status'           => 'open',
                'approval_status'  => 'none',
                'opened_at'        => now(),
                'ip_address'       => $request->ip(),
                'user_agent'       => substr((string) $request->userAgent(), 0, 500),
                'created_at'       => now(),
                'updated_at'       => now(),
            ];
            if (Schema::hasColumn('cash_sessions', 'company_id')) $insert['company_id'] = $this->tenantId();

            // LA CAJA DEL ENTRANTE SE QUEDA EN LA MISMA SUCURSAL QUE LA SALIENTE.
            //
            // Un relevo de turno ocurre en una sede concreta: es la misma caja
            // física y el mismo cajón. Aquí no se copiaba `branch_id`, así que
            // la sesión entrante nacía sin sucursal y el turno se "mudaba" a
            // ninguna parte. En los informes por sede, la mitad del día
            // desaparecía de su sucursal a partir del primer cambio de turno.
            //
            // Además reventaba el propio cambio. El índice
            // `cash_sessions_open_terminal_branch_unique` es
            // (company_id, COALESCE(branch_id,0), terminal_code) WHERE status='open':
            // la caja saliente contaba como (empresa, 1, TERM) y la nueva como
            // (empresa, 0, TERM), así que cerrarla no liberaba el hueco de la
            // que se iba a crear, y cualquier caja vieja sin sucursal en ese
            // terminal producía
            //     SQLSTATE[23505]: duplicate key ... (3, 0, QA-E2E-01)
            // Un 500 en mitad de un cambio de turno, con la caja saliente ya
            // cerrada si la transacción no lo hubiera deshecho.
            if (Schema::hasColumn('cash_sessions', 'branch_id')) {
                $insert['branch_id'] = $session->branch_id ?? $this->branchIdForInsert();
            }

            $newId = DB::table('cash_sessions')->insertGetId($insert);

            $this->audit($request, 'cash_session', $id, 'handover_closed', [
                'declared_cash'     => $declared,
                'difference'        => $totalCounted - $totalExpected,
                'next_cashier_name' => $nextName,
                'next_user_id'      => $nextUserId,
                'new_session_id'    => $newId,
                'blind'             => true,
            ]);
            $this->audit($request, 'cash_session', $newId, 'opened', [
                'opening_amount'   => $declared,
                'terminal_code'    => $terminalCode,
                'handover_from'    => (int) $id,
                'opened_for'       => $nextName,
            ]);

            $closedPayload = $this->sessionPayload($id);
            $closedPayload->closure_ticket = $this->storeClosureTicket($request, $id, $rows, $totalExpected, $totalCounted);
            return response()->json([
                'closed_session' => $closedPayload,
                'new_session'    => $this->sessionPayload($newId),
            ]);
        });

        // El cambio de turno es un cierre Y una apertura, así que avisa por los
        // dos: el dueño necesita saber que el turno de fulano terminó con tanto
        // y que el de mengano arrancó con el fondo que recibió. Si la caja ya
        // había sido cerrada por otro (409), no se cerró nada nuevo y las
        // clases —que miran el estado real de la sesión— no devuelven mensaje.
        $this->encolarAvisos(['caja', 'descuadre_caja']);

        return $respuesta;
    }

    /* ─── POST /cash/{id}/approve ───────────────────────────────────────── */
    public function approve(Request $request, $id)
    {
        $session = $this->scopeTenant(DB::table('cash_sessions'))->where('id', $id)->first();
        if (!$session) return response()->json(['message' => 'Caja no encontrada.'], 404);
        DB::table('cash_sessions')->where('id', $id)->update(['approval_status'=>'approved','approved_by'=>$this->userId($request),'approved_at'=>now(),'updated_at'=>now()]);
        $this->audit($request, 'cash_session', $id, 'approved', ['reason' => $request->input('reason')]);
        return response()->json($this->sessionPayload($id));
    }

    /* ─── POST /cash/movements/{id}/approve ─────────────────────────────── */
    public function approveMovement(Request $request, $id)
    {
        if (($request->user()->role ?? '') !== 'admin') {
            return response()->json(['message' => 'No autorizado.'], 403);
        }
        $movement = DB::table('cash_movements')->where('id', $id)->first();
        if (!$movement) return response()->json(['message' => 'Movimiento no encontrado.'], 404);
        $session = $this->scopeTenant(DB::table('cash_sessions'))->where('id', $movement->cash_session_id)->first();
        if (!$session) return response()->json(['message' => 'Movimiento no encontrado.'], 404);
        DB::table('cash_movements')->where('id', $id)->update(['approval_status'=>'approved','approved_by'=>$this->userId($request),'approved_at'=>now(),'updated_at'=>now()]);
        $this->audit($request, 'cash_movement', $id, 'approved', ['reason' => $request->input('reason')]);
        return response()->json($this->sessionPayload($movement->cash_session_id));
    }

    /* ─── POST /cash/movements/{id}/reject ──────────────────────────────── */
    public function rejectMovement(Request $request, $id)
    {
        if (($request->user()->role ?? '') !== 'admin') {
            return response()->json(['message' => 'No autorizado.'], 403);
        }
        $movement = DB::table('cash_movements')->where('id', $id)->first();
        if (!$movement) return response()->json(['message' => 'Movimiento no encontrado.'], 404);
        $session = $this->scopeTenant(DB::table('cash_sessions'))->where('id', $movement->cash_session_id)->first();
        if (!$session) return response()->json(['message' => 'Movimiento no encontrado.'], 404);
        DB::table('cash_movements')->where('id', $id)->update(['approval_status'=>'rejected','approved_by'=>$this->userId($request),'approved_at'=>now(),'updated_at'=>now()]);
        $this->audit($request, 'cash_movement', $id, 'rejected', ['reason' => $request->input('reason')]);
        return response()->json($this->sessionPayload($movement->cash_session_id));
    }

    /* ─── GET /cash/{id}/report ─────────────────────────────────────────── */
    public function report($id)
    {
        return response()->json($this->sessionPayload($id));
    }

    /* ─── GET /cash/{id}/ticket ─────────────────────────────────────────── */
    public function ticket(Request $request, $id)
    {
        $session = $this->scopeTenant(DB::table('cash_sessions'))->where('id', $id)->first();
        if (!$session) return response()->json(['message' => 'Caja no encontrada.'], 404);
        if ($session->status !== 'closed') return response()->json(['message' => 'La caja todavía está abierta. Cierra el turno para generar ticket.'], 422);
        $ticket = Schema::hasTable('cash_closure_tickets') ? DB::table('cash_closure_tickets')->where('cash_session_id', $id)->first() : null;
        if (!$ticket) {
            $rows = Schema::hasTable('cash_reconciliations') ? DB::table('cash_reconciliations')->where('cash_session_id', $id)->get()->map(function ($r) {
                return ['method'=>$r->method,'expected_amount'=>(float)$r->expected_amount,'counted_amount'=>(float)$r->counted_amount,'difference'=>(float)$r->difference,'transaction_count'=>(int)$r->transaction_count,'references'=>json_decode($r->references_json ?: '[]', true) ?: []];
            })->toArray() : [];
            $totalExpected = 0; $totalCounted = 0;
            foreach ($rows as $r) { $totalExpected += (float) $r['expected_amount']; $totalCounted += (float) $r['counted_amount']; }
            $ticket = $this->storeClosureTicket($request, $id, $rows, $totalExpected, $totalCounted);
        }
        return response()->json($ticket);
    }

    /* ─── POST /cash/attachments ────────────────────────────────────────── */
    public function uploadAttachment(Request $request)
    {
        // Tipo validado y visibilidad PRIVADA (auditoría 13-09-2026 · M-05):
        // antes entraba cualquier extensión y se subía como público, así que un
        // HTML o un SVG quedaba servible como página desde el almacén.
        $request->validate(['cash_session_id' => 'required|integer', 'file' => 'required|file|max:20480|mimes:pdf,jpg,jpeg,png,webp,heic']);
        $file = $request->file('file');
        $sid  = (int) $request->input('cash_session_id');
        $path = 'cash/'.$sid.'/'.date('YmdHis').'-'.preg_replace('/[^A-Za-z0-9._-]/', '_', $file->getClientOriginalName());
        $disk = 's3';
        try { Storage::disk('s3')->put($path, file_get_contents($file->getRealPath()), 'private'); }
        catch (\Throwable $e) { $disk = 'local'; Storage::disk('local')->put($path, file_get_contents($file->getRealPath())); }
        $id = DB::table('cash_attachments')->insertGetId(['cash_session_id'=>$sid,'disk'=>$disk,'bucket'=>config('filesystems.disks.s3.bucket'),'path'=>$path,'original_name'=>$file->getClientOriginalName(),'mime_type'=>$file->getMimeType(),'size_bytes'=>$file->getSize(),'uploaded_by'=>$this->userId($request),'notes'=>$request->input('notes'),'created_at'=>now(),'updated_at'=>now()]);
        $this->audit($request, 'cash_session', $sid, 'attachment_uploaded', ['attachment_id' => $id]);
        return response()->json(DB::table('cash_attachments')->where('id', $id)->first(), 201);
    }

    /* ─── Privados ──────────────────────────────────────────────────────── */

    private function sessionPayload($id)
    {
        $session = $this->scopeTenant(DB::table('cash_sessions'))->where('id', $id)->first();
        if (!$session) return null;
        $summary = $this->cashSummary($id);
        $session->conciliation    = array_values($this->expectedByMethod($id, true));
        $session->movements       = Schema::hasTable('cash_movements') ? DB::table('cash_movements')->where('cash_session_id',$id)->orderByDesc('id')->limit(50)->get() : [];
        $session->reconciliations = Schema::hasTable('cash_reconciliations') ? DB::table('cash_reconciliations')->where('cash_session_id',$id)->get() : [];
        $session->attachments     = Schema::hasTable('cash_attachments') ? DB::table('cash_attachments')->where('cash_session_id',$id)->orderByDesc('id')->get() : [];
        $session->sales           = DB::table('sales')->where('cash_session_id',$id)->orderByDesc('id')->limit(100)->get();
        $session->credit_note_summary = $summary;
        $session->credit_notes    = $this->cashCreditNotes($id);
        $session->closure_ticket  = Schema::hasTable('cash_closure_tickets') ? DB::table('cash_closure_tickets')->where('cash_session_id',$id)->first() : null;
        return $session;
    }

    private function storeClosureTicket(Request $request, $id, array $rows, $totalExpected, $totalCounted)
    {
        if (!Schema::hasTable('cash_closure_tickets')) return null;
        $session = $this->scopeTenant(DB::table('cash_sessions'))->where('id', $id)->first();
        if (!$session) return null;
        $summary     = $this->cashSummary($id);
        $salesTotal  = (float) $summary['sales_total'];
        $ticketNumber = 'CIE-' . str_pad((string) $id, 8, '0', STR_PAD_LEFT);
        $methods = [];
        foreach ($rows as $r) {
            $methods[] = ['method'=>$r['method'],'expected'=>round((float)$r['expected_amount'],2),'counted'=>round((float)$r['counted_amount'],2),'difference'=>round((float)$r['difference'],2),'transactions'=>(int)$r['transaction_count']];
        }
        $payload = ['ticket_number'=>$ticketNumber,'cash_session_id'=>(int)$id,'code'=>$session->code,'store_code'=>$session->store_code,'terminal_code'=>$session->terminal_code,'shift'=>$session->shift,'opened_at'=>$session->opened_at,'closed_at'=>$session->closed_at,'opened_by_name'=>$session->opened_by_name,'closed_by_name'=>$session->closed_by_name,'opening_amount'=>round((float)$session->opening_amount,2),'sales_count'=>(int)$summary['sales_count'],'sales_total'=>round($salesTotal,2),'credit_note_count'=>(int)$summary['credit_note_count'],'credit_note_total'=>round((float)$summary['credit_note_total'],2),'credit_note_refund_total'=>round((float)$summary['credit_note_refund_total'],2),'net_sales_total'=>round((float)$summary['net_sales_total'],2),'total_expected'=>round((float)$totalExpected,2),'total_counted'=>round((float)$totalCounted,2),'difference'=>round((float)$totalCounted-(float)$totalExpected,2),'approval_status'=>$session->approval_status,'notes'=>$session->notes,'methods'=>$methods,'generated_at'=>now()->toDateTimeString()];
        $json    = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        $hash    = hash('sha256', $json);
        $html    = $this->renderClosureTicketHtml($payload, $hash);
        $existing = DB::table('cash_closure_tickets')->where('cash_session_id', $id)->first();
        $data = ['ticket_number'=>$ticketNumber,'payload_hash'=>$hash,'status'=>'generated','payload_json'=>$json,'ticket_html'=>$html,'generated_by'=>$this->userId($request),'generated_by_name'=>$this->userName($request),'generated_at'=>now(),'updated_at'=>now()];
        if ($existing) { DB::table('cash_closure_tickets')->where('id',$existing->id)->update($data); $ticketId = $existing->id; }
        else { $data['cash_session_id']=$id; $data['created_at']=now(); $ticketId=DB::table('cash_closure_tickets')->insertGetId($data); }
        $this->audit($request,'cash_closure_ticket',$ticketId,'generated',['cash_session_id'=>$id,'payload_hash'=>$hash]);
        return DB::table('cash_closure_tickets')->where('id',$ticketId)->first();
    }

    private function renderClosureTicketHtml(array $p, $hash)
    {
        $rows = '';
        foreach ($p['methods'] as $r) {
            $rows .= '<tr><td>'.$this->h($this->methodLabel($r['method'])).'</td><td class="right">'.$this->sol($r['expected']).'</td><td class="right">'.$this->sol($r['counted']).'</td><td class="right bold">'.($r['difference'] >= 0 ? '+' : '').$this->sol($r['difference']).'</td></tr>';
        }
        $diffClass = abs((float) $p['difference']) <= 0.05 ? 'ok' : 'bad';
        return '<main class="ticket cash-close-ticket">'
            .'<div class="center"><div class="big">'.$this->h($this->nombreNegocio()).'</div><div class="medium">CIERRE DE CAJA</div><div class="small">'.$this->h($p['ticket_number']).'</div></div>'
            .'<hr class="line"><table>'
            .'<tr><td>Caja</td><td class="right bold">'.$this->h($p['code']).'</td></tr>'
            .'<tr><td>Terminal</td><td class="right">'.$this->h($p['terminal_code'] ?: 'CAJA-01').'</td></tr>'
            .'<tr><td>Turno</td><td class="right">'.$this->h($p['shift'] ?: '-').'</td></tr>'
            .'<tr><td>Apertura</td><td class="right">'.$this->h($p['opened_at'] ?: '-').'</td></tr>'
            .'<tr><td>Cierre</td><td class="right">'.$this->h($p['closed_at'] ?: '-').'</td></tr>'
            .'<tr><td>Cajero</td><td class="right">'.$this->h($p['opened_by_name'] ?: $p['closed_by_name'] ?: 'Usuario').'</td></tr>'
            .'</table><hr class="line"><table><thead><tr><th>Metodo</th><th class="right">Sistema</th><th class="right">Contado</th><th class="right">Dif.</th></tr></thead><tbody>'.$rows.'</tbody></table>'
            .'<hr class="line double"><table>'
            .'<tr><td>Fondo inicial</td><td class="right">'.$this->sol($p['opening_amount']).'</td></tr>'
            .'<tr><td>Ventas</td><td class="right">'.$p['sales_count'].' ops · '.$this->sol($p['sales_total']).'</td></tr>'
            .'<tr><td>Notas de crédito</td><td class="right">'.$p['credit_note_count'].' docs · '.$this->sol($p['credit_note_total']).'</td></tr>'
            .'<tr><td>Devolución en caja</td><td class="right">'.$this->sol($p['credit_note_refund_total']).'</td></tr>'
            .'<tr><td>Ventas netas</td><td class="right">'.$this->sol($p['net_sales_total']).'</td></tr>'
            .'<tr><td class="bold">Total esperado</td><td class="right bold">'.$this->sol($p['total_expected']).'</td></tr>'
            .'<tr><td class="bold">Total contado</td><td class="right bold">'.$this->sol($p['total_counted']).'</td></tr>'
            .'<tr><td class="big">DIFERENCIA</td><td class="right big '.$diffClass.'">'.($p['difference'] >= 0 ? '+' : '').$this->sol($p['difference']).'</td></tr>'
            .'</table><hr class="line"><div class="small">Obs: '.$this->h($p['notes'] ?: 'Sin observaciones').'</div>'
            .'<div class="small">Hash: '.substr($hash, 0, 16).'</div>'
            .'<br><div class="small">Firma cajero: __________________</div><br><div class="small">Firma supervisor: ______________</div>'
            .'<div class="no-print" style="margin:10px 0;text-align:center"><button onclick="window.print()" style="padding:7px 18px;font-size:12px;font-weight:700;border:2px solid #111;border-radius:6px;cursor:pointer;background:#111;color:#fff">Imprimir cierre</button></div>'
            .'</main>';
    }

    private function h($v) { return htmlspecialchars((string) $v, ENT_QUOTES, 'UTF-8'); }

    /** Nombre del negocio para la cabecera del ticket de cierre (antes decía «BOTICA MATRIZ» fijo). */
    private function nombreNegocio(): string
    {
        $t = app()->bound('tenant') ? app('tenant') : null;
        $n = trim((string) ($t->nombre_comercial ?? '')) ?: trim((string) ($t->razon_social ?? ''));
        return $n !== '' ? mb_strtoupper($n) : 'MI NEGOCIO';
    }
    private function sol($n) { return 'S/ ' . number_format((float) $n, 2); }
    private function methodLabel($m)
    {
        return ['efectivo'=>'Efectivo','yape'=>'Yape','plin'=>'Plin','tarjeta'=>'Tarjeta','transferencia'=>'Transferencia'][$m] ?? ucfirst((string) $m);
    }

    private function expectedByMethod($cashId, $includeMovements = true)
    {
        $session = DB::table('cash_sessions')->where('id', $cashId)->first();
        $out = [];
        foreach ($this->methods as $m) $out[$m] = ['method'=>$m,'expected'=>0.0,'transactions'=>0,'references'=>[]];
        if ($session) $out['efectivo']['expected'] += (float) $session->opening_amount;
        $sales = DB::table('sales')->where('cash_session_id', $cashId)->whereNotIn('status', self::ESTADOS_FUERA_DEL_ARQUEO)->get();
        foreach ($sales as $s) {
            $payments = $this->decodePayments($s);
            foreach ($payments as $p) {
                $m = $this->normalizeMethod($p['method'] ?? 'efectivo');
                if (!isset($out[$m])) $out[$m] = ['method'=>$m,'expected'=>0.0,'transactions'=>0,'references'=>[]];
                $out[$m]['expected'] += (float) ($p['amount'] ?? 0);
                $out[$m]['transactions'] += 1;
                if (!empty($p['reference'])) $out[$m]['references'][] = $p['reference'];
            }
        }
        if ($includeMovements && Schema::hasTable('cash_movements')) {
            // Movimientos con approval_status='pending' (>= S/500) no cuentan
            // en el esperado hasta que un admin los apruebe vía /approve; los
            // 'rejected' nunca cuentan.
            $movs = DB::table('cash_movements')->where('cash_session_id', $cashId)->whereNotIn('approval_status', ['pending', 'rejected'])->get();
            foreach ($movs as $mv) {
                $m = $this->normalizeMethod($mv->method);
                if (!isset($out[$m])) continue;
                $out[$m]['expected'] += (float) $mv->amount;
                $out[$m]['transactions'] += 1;
                if ($mv->reference) $out[$m]['references'][] = $mv->reference;
            }
        }
        return $out;
    }

    private function cashSummary($cashId)
    {
        $salesQuery = DB::table('sales')->where('cash_session_id', $cashId);
        if (Schema::hasColumn('sales', 'status')) {
            $salesQuery->whereNotIn('status', ['anulado', 'devuelto']);
        }
        $salesTotal = (float) $salesQuery->sum('total');
        $salesCount = (int) $salesQuery->count();

        $creditTotal = 0.0;
        $creditCount = 0;
        $refundTotal = 0.0;
        $refundCount = 0;
        if (Schema::hasTable('sale_credit_notes')) {
            $creditQuery = $this->cashCreditNotesQuery($cashId);
            $creditTotal = (float) (clone $creditQuery)->sum('cn.total');
            $creditCount = (int) (clone $creditQuery)->count();

            $refundQuery = $this->cashCreditNotesQuery($cashId);
            if (Schema::hasColumn('sale_credit_notes', 'refund_status')) {
                $refundQuery->where('cn.refund_status', 'devuelto');
            }
            $refundTotal = (float) $refundQuery->sum('cn.refund_amount');
            $refundCount = (int) $refundQuery->count();
        }

        return [
            'sales_total' => round($salesTotal, 2),
            'sales_count' => $salesCount,
            'credit_note_total' => round($creditTotal, 2),
            'credit_note_count' => $creditCount,
            'credit_note_refund_total' => round($refundTotal, 2),
            'credit_note_refund_count' => $refundCount,
            'net_sales_total' => round(max(0, $salesTotal - $creditTotal), 2),
        ];
    }

    private function cashCreditNotes($cashId)
    {
        if (!Schema::hasTable('sale_credit_notes')) return [];
        return $this->cashCreditNotesQuery($cashId)
            ->select('cn.id','cn.sale_id','cn.created_at','cn.code','cn.reference_document_number','cn.reference_document_type','cn.customer_name','cn.reason_code','cn.reason','cn.operation_type','cn.status','cn.sunat_status','cn.refund_status','cn.refund_method','cn.refund_amount','cn.total')
            ->orderByDesc('cn.created_at')
            ->limit(50)
            ->get();
    }

    private function cashCreditNotesQuery($cashId)
    {
        $q = DB::table('sale_credit_notes as cn');
        if (Schema::hasColumn('sale_credit_notes', 'cash_session_id')) {
            $q->where('cn.cash_session_id', $cashId);
        } elseif (Schema::hasColumn('sale_credit_notes', 'sale_id') && Schema::hasTable('sales') && Schema::hasColumn('sales', 'cash_session_id')) {
            $q->join('sales as s', 's.id', '=', 'cn.sale_id')->where('s.cash_session_id', $cashId);
        } else {
            $q->whereRaw('1 = 0');
        }
        if (Schema::hasColumn('sale_credit_notes', 'status')) {
            $q->where('cn.status', '<>', 'anulada');
        }
        return $q;
    }

    private function decodePayments($sale)
    {
        if (!empty($sale->mixed_payments_json)) {
            $arr = json_decode($sale->mixed_payments_json, true);
            if (is_array($arr) && count($arr)) return $arr;
        }
        return [['method' => $sale->payment_method ?: 'efectivo','amount' => (float) $sale->total,'reference' => null]];
    }

    private function incrementExpected($id, $method, $amount)
    {
        $column = ['efectivo'=>'expected_cash','yape'=>'expected_yape','plin'=>'expected_plin','tarjeta'=>'expected_card','transferencia'=>'expected_transfer'][$this->normalizeMethod($method)] ?? 'expected_cash';
        $session = $this->scopeTenant(DB::table('cash_sessions'))->where('id', $id)->first();
        if ($session && Schema::hasColumn('cash_sessions', $column)) {
            DB::table('cash_sessions')->where('id', $id)->update([$column => ((float) $session->{$column}) + $amount, 'updated_at' => now()]);
        }
    }

    private function normalizeMethod($method)
    {
        $m = strtolower((string) $method);
        if (in_array($m, ['card','tarjeta','visa','mastercard','niubiz','izipay'])) return 'tarjeta';
        if (in_array($m, ['transfer','transferencia','deposito'])) return 'transferencia';
        // Fiado: bucket propio — es crédito, no dinero en caja; el arqueo
        // (counted por método) solo itera los 5 métodos reales.
        if (in_array($m, ['fiado','credito','credit'])) return 'fiado';
        if (in_array($m, $this->methods)) return $m;
        return 'efectivo';
    }

    private function audit(Request $r, $entity, $id, $event, $payload = [])
    {
        if (!Schema::hasTable('cash_audit_events')) return;
        DB::table('cash_audit_events')->insert(['entity_type'=>$entity,'entity_id'=>$id,'event'=>$event,'user_id'=>$this->userId($r),'user_name'=>$this->userName($r),'ip_address'=>$r->ip(),'user_agent'=>substr((string)$r->userAgent(),0,500),'payload_json'=>json_encode($payload),'created_at'=>now(),'updated_at'=>now()]);
    }
    private function userId(Request $r)   { return $r->user() ? ($r->user()->id ?? null) : null; }
    private function userName(Request $r) { return $r->user() ? ($r->user()->name ?? 'Usuario') : 'Usuario'; }

    private function isUniqueTerminalViolation(\Illuminate\Database\QueryException $e): bool
    {
        $sqlState = (string) ($e->errorInfo[0] ?? $e->getCode() ?? '');
        if ($sqlState !== '23505') return false;
        // Dos nombres porque conviven dos índices: el viejo por empresa y el
        // nuevo que además cuenta la sucursal (migración 2026_09_14_130000).
        // Una instancia sin migrar sigue lanzando el primero, y este método es
        // lo único que separa «terminal ocupado» (409 con explicación) de un
        // 500 genérico. Buscar solo el nombre nuevo habría convertido el aviso
        // en un error del servidor en todas las instancias sin migrar.
        $msg = strtolower($e->getMessage());

        return str_contains($msg, 'cash_sessions_open_terminal_unique')
            || str_contains($msg, 'cash_sessions_open_terminal_branch_unique');
    }
}
