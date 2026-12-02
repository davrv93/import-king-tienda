<?php
use App\Support\Botica\Bot\{Config, Conocimiento, ConocimientoGemini, Documentos, Flujos, Preguntas, Motor, MenuLibre, Variantes, Catalogo};
use Illuminate\Support\Facades\{DB, Http, Cache};
require __DIR__ . '/../../vendor/autoload.php';
$app = require __DIR__ . '/../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
if (! app()->environment('local')) { fwrite(STDERR, "Este ensayo solo se ejecuta en local.\n"); exit(1); }
Variantes::fijar(0);
$cid = (int) DB::table('companies')->where('slug', 'import-king')->value('id');
if (! $cid || ! Conocimiento::disponible()) { echo "FAIL empresa o migración ausente\n"; exit(1); }
$ok=0; $mal=0;
$chk=function($s,$v)use(&$ok,&$mal){$v?$ok++:$mal++;echo ($v?'ok ':'FAIL ').$s."\n";};
$texto=fn($r)=>implode("\n",array_map(fn($m)=>is_array($m)?$m['texto']:$m,$r['respuestas']));
$run=fn($t,$ses=[])=>Motor::responder($cid,'51900000000',$t,['simular'=>true,'ia'=>false,'sesion'=>$ses,'ahora'=>new \Carbon\Carbon('2026-10-21 11:00:00','America/Lima')]);
DB::beginTransaction(); $docs=[];
try {
 Config::guardar($cid,['ia'=>['conocimiento'=>true,'conocimiento_modo'=>'literal'],'pausa'=>['activa'=>false]]);
 $p=Preguntas::guardar($cid,null,['pregunta'=>'¿Cómo cuidar el frasco de prueba zafiro?', 'variantes'=>['cuidado del frasco zafiro'], 'respuesta'=>'Guárdalo sin sol directo. El servicio cuesta S/ 37.', 'estado'=>'activa']);
 $r=$run('cuidado del frasco zafiro');
 
 $chk('FAQ por variante e identificación de origen', $r['regla']==='pregunta:'.$p['id']);
 $chk('cifra del dueño admitida y vocativo',str_contains($texto($r),'S/ 37')&&str_contains(strtolower($texto($r)),'mi king'));
 $chk('aislamiento entre empresas',Preguntas::activa($cid+99999,$p['id'])===null);
 Config::guardar($cid,['ia'=>['conocimiento'=>false]]);
 $chk('interruptor apagado no usa FAQ',$run('cuidado del frasco zafiro')['regla']!=='pregunta:'.$p['id']);
 Config::guardar($cid,['ia'=>['conocimiento'=>true]]);
 $d=Documentos::subir($cid,'El embalaje zafiroprotector usa una caja acolchada. El embalaje zafiroprotector cuesta S/ 37 y se conserva lejos del sol.','prueba-zafiro.txt');$docs[]=$d['id'];Documentos::procesar($d['id']);
 $chk('texto cargado, extraído y troceado',Documentos::ver($cid,$d['id'])['estado']==='listo'&&count(Documentos::fragmentos($cid,$d['id']))>0);
 $r=$run('embalaje zafiroprotector');$chk('documento literal con origen',$r['regla']==='documento:'.$d['id']);
 $g=Flujos::crear($cid,['titulo'=>'Prueba recorrido zafiro']);$k=$g['clave'];
 $def=['titulo'=>'Prueba recorrido zafiro','disparadores'=>['recomienda zafiroprueba'],'inicio'=>'nombre','nodos'=>[
 ['id'=>'nombre','tipo'=>'captura','texto'=>'¿Cómo te llamas?','variable'=>'nombre','siguiente'=>'gusto'],
 ['id'=>'gusto','tipo'=>'pregunta','texto'=>'¿Qué prefieres, {nombre}?','guardar'=>'gusto','opciones'=>[['etiqueta'=>'Fresco','siguiente'=>'cierre'],['etiqueta'=>'Dulce','siguiente'=>'cierre']]],
 ['id'=>'cierre','tipo'=>'fin','texto'=>'Gracias {nombre}, elegiste {gusto}.']]];
 Flujos::guardarBorrador($cid,$k,$def);Flujos::publicar($cid,$k);Flujos::activar($cid,$k,true);
 $r=$run('recomienda zafiroprueba');$chk('frase inicia flujo',$r['intencion']==='flujo'&&str_contains($texto($r),'llamas'));
 $r=$run('Ana',$r['sesion']);$chk('captura y opciones',str_contains($texto($r),'Ana')&&str_contains($texto($r),'Fresco'));
 $r=$run('2',$r['sesion']);$chk('elección numérica y cierre',str_contains($texto($r),'Dulce')&&empty($r['sesion']['flujo']));
 Flujos::guardarBorrador($cid,$k,['titulo'=>'Borrador sin publicar']);$chk('borrador no cambia publicado',Flujos::activo($cid,$k)['titulo']==='Prueba recorrido zafiro');
 MenuLibre::guardar($cid,[['etiqueta'=>'Cuidados','tipo'=>'pregunta','destino'=>$p['id']],['etiqueta'=>'Recorrido','tipo'=>'flujo','destino'=>$k]]);
 $r=$run('menu');$txt=$texto($r);$chk('menú conserva 1–5 y agrega 6–7',str_contains($txt,'*6.* Cuidados')&&str_contains($txt,'*7.* Recorrido'));
 $r=$run('6',$r['sesion']);$chk('opción 6 usa la FAQ',$r['regla']==='pregunta:'.$p['id']);
 $r=$run('ik:libre7');$chk('id interactivo inicia flujo',$r['intencion']==='flujo');
 $r=$run('asesor',$r['sesion']);$chk('asesor interrumpe flujo',$r['derivar']&&empty($r['sesion']['flujo']));
 // Publicar una edición no altera un recorrido que ya empezó.
 $r=$run('recomienda zafiroprueba');$sesVieja=$r['sesion'];
 Flujos::guardarBorrador($cid,$k,['titulo'=>'Recorrido actualizado','nodos'=>[['id'=>'nuevo','tipo'=>'fin','texto'=>'Recorrido nuevo.']],'inicio'=>'nuevo']);Flujos::publicar($cid,$k);
 $r=$run('Ana',$sesVieja);$chk('sesión conserva versión anterior al publicar',str_contains($texto($r),'Fresco'));
 $chk('conversación nueva usa versión recién publicada',str_contains($texto($run('recomienda zafiroprueba')),'Recorrido nuevo'));
 $bad=false;try{Preguntas::guardar($cid,null,['pregunta'=>'prueba pago zafiro','respuesta'=>'Pago confirmado']);}catch(\InvalidArgumentException $e){$bad=true;}$chk('prohíbe pago confirmado',$bad);
 $chk('archivo extranjero inaccesible',Documentos::ver($cid+99999,$d['id'])===null);
 // Dos preguntas cercanas requieren una aclaración, nunca una elección arbitraria.
 $a=Preguntas::guardar($cid,null,['pregunta'=>'cuidado envoltura zafiro roja','respuesta'=>'Caja roja.','estado'=>'activa']);
 $b=Preguntas::guardar($cid,null,['pregunta'=>'cuidado envoltura zafiro rosa','respuesta'=>'Caja rosa.','estado'=>'activa']);
 $r=$run('cuidado envoltura zafiro roxa');
 $chk('similitud ambigua pide aclaración', $r['regla']==='faq_ambigua');
 $r=$run('2',$r['sesion']);$chk('aclaración numérica resuelve FAQ',in_array($r['regla'],['pregunta:'.$a['id'],'pregunta:'.$b['id']],true));
 $imp=Preguntas::importar($cid,"pregunta,respuesta,variantes\n\"Cómo guardar zafiro CSV\",\"Sin sol directo\",\"guardar zafiro csv||cuidar zafiro csv\"");
 $chk('importación CSV en borrador',$imp['creadas']===1 && DB::table('bot_preguntas')->where('company_id',$cid)->where('origen','csv')->where('estado','borrador')->exists());
 $zipPath=tempnam(sys_get_temp_dir(),'docx');$z=new \ZipArchive();$z->open($zipPath,\ZipArchive::OVERWRITE);
 $z->addFromString('[Content_Types].xml','<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
 $z->addFromString('word/document.xml','<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>El servicio zafiro Word conserva su caja protegida del sol.</w:t></w:r></w:p></w:body></w:document>');$z->close();
 $chk('Word extraído directamente',str_contains(Documentos::extraerDocx(file_get_contents($zipPath))??'','zafiro Word'));unlink($zipPath);
 Config::guardar($cid,['ia'=>['conocimiento_modo'=>'redactado']]);
 $peticiones=[];
 Http::fake(function($req)use(&$peticiones){$peticiones[]=$req->data();return Http::response(['candidates'=>[['content'=>['parts'=>[['text'=>'Se prepara en 987 horas.']]],'finishReason'=>'STOP']]],200);});
 $rag=Conocimiento::responder($cid,'embalaje zafiroprotector teléfono 999888777',['simular'=>true,'numero'=>'51999888777']);
 $chk('redacción con cifra inventada se rechaza',($rag['tipo']??'')==='sin_conocimiento'&&($rag['motivo']??'')==='verificador');
 $chk('pregunta enviada a Gemini sin teléfono',!str_contains(json_encode($peticiones),'999888777'));
 $cuotaKey='bot_ik:conoc:min:'.$cid.':'.intdiv(time(),60);$prev=Cache::get($cuotaKey,0);
 Cache::put($cuotaKey,Conocimiento::TOPE_MINUTO,90);
 $g=ConocimientoGemini::generar([['text'=>'prueba cuota']],['cid'=>$cid]);
 $chk('simulaciones y reintentos respetan cuota', $g['llamadas']===0 && $g['texto']===null);
 Cache::put($cuotaKey,$prev,90);
 Config::guardar($cid,['ia'=>['conocimiento_modo'=>'literal']]);
 $productos=Catalogo::productos($cid);$producto=$productos[0]??null;
 if ($producto) {
   $consulta='precio de '.$producto->name;
   Preguntas::guardar($cid,null,['pregunta'=>$consulta,'respuesta'=>'NOUSARESTAFAQ para un perfume.','estado'=>'activa']);
   $r=$run($consulta);
   $chk('perfume nombrado mantiene prioridad de catálogo',$r['intencion']!=='conocimiento'&&!str_contains($texto($r),'NOUSARESTAFAQ'));
 }
 Config::encender($cid,false);
 $r=Motor::responder($cid,'51900000000','cuidado del frasco zafiro',['simular'=>true,'ia'=>false,'filtros'=>true]);
 $chk('silencio por bot apagado no consulta conocimiento',$r['intencion']==='silencio'&&!$r['respuestas']);
 Config::guardar($cid,['pausa'=>['activa'=>true,'desde_dia'=>3,'desde_hora'=>'00:00','hasta_dia'=>4,'hasta_hora'=>'00:00']]);
 $chk('pausa tiene prioridad sobre conocimiento',$run('cuidado del frasco zafiro')['intencion']==='pausa');
 $chk('simular no cuenta uso de preguntas',(int) DB::table('bot_preguntas')->where('id',$p['id'])->value('veces_usada')===0);
} catch(\Throwable $e){$mal++;echo 'FAIL excepción '.$e->getMessage().' @'.$e->getFile().':'.$e->getLine()."\n";}
finally { foreach($docs as $id) Documentos::borrar($cid,$id); DB::rollBack(); Preguntas::olvidar(); }
echo "$ok correctas, $mal fallidas\n";exit($mal?1:0);
