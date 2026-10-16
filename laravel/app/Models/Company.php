<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class Company extends Model {
    protected $table = 'companies';
    protected $fillable = [
        'slug','nombre_comercial','razon_social','ruc','domain_alias',
        'telefono','email','web','direccion','ubigeo','distrito','provincia','departamento',
        'qf_responsable','cmp_qf','nro_autorizacion',
        'sunat_mode','sunat_sol_user','sunat_sol_password_enc','sunat_cert_path','sunat_cert_password_enc',
        'serie_boleta','serie_factura','serie_nota_venta','serie_nc','serie_nd',
        'serie_guia_remision',
        'logo_data','accent_color','mascot','business_type','config_json','is_active',
        'plan_id','plan_starts_at','plan_expires_at',
    ];
    protected $hidden = ['sunat_sol_password_enc','sunat_cert_password_enc'];
    protected $casts = ['is_active'=>'boolean','config_json'=>'array','plan_starts_at'=>'date','plan_expires_at'=>'date'];
    public function plan() { return $this->belongsTo(Plan::class,'plan_id','id'); }
    public function users() { return $this->hasMany(User::class); }
}
