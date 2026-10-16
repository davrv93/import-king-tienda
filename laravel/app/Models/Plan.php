<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class Plan extends Model {
    protected $table = 'plans';
    protected $primaryKey = 'id';
    public $incrementing = false;
    protected $keyType = 'string';
    protected $fillable = ['id','name','price','max_users','max_invoices_month','features','color','badge','is_active','sort_order'];
    protected $casts = ['price'=>'decimal:2','max_users'=>'integer','max_invoices_month'=>'integer','features'=>'array','is_active'=>'boolean','sort_order'=>'integer'];
    public function companies() { return $this->hasMany(Company::class,'plan_id'); }
}
