<?php
namespace App\Models;
class SunatSetting extends BaseModel {
    protected $table = 'sunat_settings';
    // FIX 2026-06-30: ya no es una tabla de una sola fila fija (id=1).
    // Ahora hay una fila por compañía (company_id), con id autoincremental.
    protected $fillable = ['company_id','mode','ruc','razon_social','nombre_comercial','ubigeo','direccion','departamento','provincia','distrito','sol_user','sol_password','secondary_user','secondary_password','certificate_password','certificate_path'];
    protected $hidden = ['sol_password','secondary_password','certificate_password'];
}
