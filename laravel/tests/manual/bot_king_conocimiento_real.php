<?php
use App\Support\Botica\Bot\{Config, Conocimiento, Documentos, Preguntas, Motor};
use Illuminate\Support\Facades\DB;
require __DIR__.'/../../vendor/autoload.php';
$app=require __DIR__.'/../../bootstrap/app.php';$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
if (! app()->environment('local')) { fwrite(STDERR, "Este ensayo solo se ejecuta en local.\n"); exit(1); }
$cid=(int)DB::table('companies')->where('slug','import-king')->value('id');
DB::beginTransaction(); $id=null;
try {
 $d=Documentos::subir($cid,file_get_contents(__DIR__.'/envoltura-zafiro-prueba.pdf'),'envoltura-zafiro-prueba.pdf','Documento QA Zafiro');$id=$d['id'];
 Documentos::procesar($id);$doc=Documentos::ver($cid,$id);
 echo json_encode(['paso'=>'PDF real con Gemini','documento'=>$doc],JSON_UNESCAPED_UNICODE),"\n";
 if($doc['estado']!=='listo') throw new RuntimeException($doc['error']);
 $s=Documentos::sugerirPreguntas($cid,$id,'QA local');
 echo json_encode(['paso'=>'Sugerir preguntas','resultado'=>$s],JSON_UNESCAPED_UNICODE),"\n";
 if(!$s['creadas']) throw new RuntimeException($s['error']??'No se crearon preguntas');
 $p=Preguntas::ver($cid,$s['ids'][0]);
 echo json_encode(['paso'=>'Ejemplo de borrador','pregunta'=>$p],JSON_UNESCAPED_UNICODE),"\n";
 Preguntas::estado($cid,$p['id'],'activa','QA local');
 Config::guardar($cid,['ia'=>['conocimiento'=>true,'conocimiento_modo'=>'redactado'],'pausa'=>['activa'=>false]]);
 $r=Motor::responder($cid,'51900000000',$p['pregunta'],['simular'=>true,'ia'=>false]);
 echo json_encode(['paso'=>'Borrador aprobado responde','regla'=>$r['regla'],'respuestas'=>$r['respuestas']],JSON_UNESCAPED_UNICODE),"\n";
 Preguntas::estado($cid,$p['id'],'inactiva','QA local');
 $r=Conocimiento::responder($cid,'¿En cuántas horas se prepara la envoltura Zafiro QA?', ['simular'=>true,'nombre'=>'Cliente QA', 'numero'=>'51900000000', 'doc_foco'=>$id]);
 echo json_encode(['paso'=>'Respuesta redactada real','resultado'=>$r],JSON_UNESCAPED_UNICODE),"\n";
 if(($r['tipo']??'')!=='documento'||($r['modo']??'')!=='redactado') throw new RuntimeException('No hubo respuesta redactada desde el documento');
 echo json_encode(["paso"=>"fin","ok"=>true]),"\n";
}finally{if($id)Documentos::borrar($cid,$id);DB::rollBack();}
