<?php
namespace App\Models;
class PrinterConfig extends BaseModel {
    protected $table = 'printer_configs';
    protected $fillable = ['company_id','user_id','company_ruc','terminal_code','printer_method','baud_rate','server_url','ancho_mm','fuente_ticket','copias','auto_print','pie_linea1','pie_linea2','pie_linea3','activo'];
    protected $casts = ['baud_rate'=>'integer','ancho_mm'=>'integer','copias'=>'integer','auto_print'=>'boolean','activo'=>'boolean'];
    public function user() { return $this->belongsTo(User::class); }
}
