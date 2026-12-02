<?php
require __DIR__.'/../../vendor/autoload.php';
$app=require __DIR__.'/../../bootstrap/app.php';$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
if (! app()->environment('local')) { fwrite(STDERR, "Este ensayo solo se ejecuta en local.\n"); exit(1); }
use Illuminate\Support\Facades\DB;
$path=storage_path('app/qa-conocimiento-auth.json');
if (($argv[1]??'')==='limpiar') { if(is_file($path)){ $a=json_decode(file_get_contents($path),true); DB::table('oauth_access_tokens')->where('id',hash('sha256',$a['access_token']))->delete(); unlink($path); } exit; }
$c=DB::table('companies')->where('slug','import-king')->first();
$u=App\User::where('company_id',$c->id)->where('role','admin')->where('is_active',true)->firstOrFail();
$plain=Illuminate\Support\Str::random(80);
App\Models\OAuthAccessToken::create(['id'=>hash('sha256',$plain),'user_id'=>$u->id,'client_id'=>config('oauth.client_id'),'company_id'=>$c->id,'name'=>'QA conocimiento temporal','scopes'=>'["*"]','revoked'=>false,'expires_at'=>now()->addMinutes(20)]);
app()->instance('tenant',$c);$r=Illuminate\Http\Request::create('/api/auth/me');$r->setUserResolver(fn()=>$u);
$m=(new App\Http\Controllers\Api\AuthController)->me($r)->getData(true);
$auth=['access_token'=>$plain,'expiresAt'=>now()->addMinutes(20)->valueOf(),'user'=>array_intersect_key($m,array_flip(['id','name','email','role','branch_ids'])),'company'=>$m['company'],'branches'=>$m['branches']];
file_put_contents($path,json_encode($auth));chmod($path,0600);echo "Sesión QA temporal preparada\n";
