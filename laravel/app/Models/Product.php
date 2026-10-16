<?php
namespace App\Models;
use App\Models\Scopes\TenantScope;
class Product extends BaseModel {
    protected $table = 'products';
    protected $fillable = [
        'company_id','name','generic_name','chemical_compound','concentration','pharmaceutical_form',
        'presentation','presentation_modes','barcode','lot','rs','sanitary_registry','registry_status',
        'expiry','stock','min_stock','price','cost','status','sale','condition_sale',
        'location','fefo','provider_id','category_id','principio_activo_id','patologia_id','atc_code','digemid_code',
        'sanitary_group','therapeutic_group','manufacturer','registry_holder',
        'country_origin','batch_code','manufacturing_date','storage_condition',
        'temperature_min','temperature_max','controlled','cold_chain','light_sensitive','prescription_required',
        'digemid_alert','alert_code','health_notes','igv_condition',
        // Función 117: clave del objeto de la foto en MinIO (disco s3) con
        // respaldo local. Nunca una URL — la URL se firma al vuelo.
        'image_path',
        // Atributos del rubro (perfumería). JSON con lista blanca en
        // ProductController::sanearAtributos.
        'atributos',
    ];
    protected $casts = [
        'expiry'=>'date','manufacturing_date'=>'date',
        'stock'=>'integer','min_stock'=>'integer',
        'price'=>'decimal:2','cost'=>'decimal:2',
        'temperature_min'=>'decimal:2','temperature_max'=>'decimal:2',
        'fefo'=>'boolean','controlled'=>'boolean','cold_chain'=>'boolean','light_sensitive'=>'boolean',
        'prescription_required'=>'boolean','digemid_alert'=>'boolean',
        'presentation_modes'=>'array',
    ];
    public function category() { return $this->belongsTo(Category::class); }
    public function principioActivo() { return $this->belongsTo(PrincipioActivo::class, 'principio_activo_id'); }
    public function patologia() { return $this->belongsTo(Patologia::class, 'patologia_id'); }
    public function provider() { return $this->belongsTo(Provider::class); }
    public function lots() { return $this->hasMany(ProductLot::class)->orderBy('expiry'); }
    public function company() { return $this->belongsTo(Company::class); }
}
