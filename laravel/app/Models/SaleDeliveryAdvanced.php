<?php
namespace App\Models;
class SaleDeliveryAdvanced extends BaseModel {
    protected $table = 'sale_deliveries_advanced';
    protected $fillable = ['company_id','sale_order_id','code','carrier','address','tracking','label_status','status','dispatch_status','current_step','document_type','document_series_id','series','correlative','company_ruc','terminal_code','sunat_status','cdr','greenter_mode','receiver_name','receiver_document','evidence_path','prepared_at','dispatched_at','delivered_at','last_tracking_event_at','motivo_traslado','descripcion_motivo','modalidad_traslado','fecha_traslado','peso_total','unidad_peso','num_bultos','partida_ubigeo','partida_direccion','llegada_ubigeo','llegada_direccion','transportista_tipo_doc','transportista_num_doc','transportista_razon_social','transportista_mtc','conductor_tipo_doc','conductor_num_doc','conductor_nombres','conductor_apellidos','conductor_licencia','vehiculo_placa','orden_pedido','doc_relacionado_tipo','doc_relacionado_num','gre_ticket','xml_path','cdr_zip_path','observaciones'];
    protected $casts = ['correlative'=>'integer','fecha_traslado'=>'date','peso_total'=>'decimal:3','num_bultos'=>'integer','prepared_at'=>'datetime','dispatched_at'=>'datetime','delivered_at'=>'datetime','last_tracking_event_at'=>'datetime'];
    public function saleOrder() { return $this->belongsTo(SaleOrderAdvanced::class,'sale_order_id'); }
}
