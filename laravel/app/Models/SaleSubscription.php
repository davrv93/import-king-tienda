<?php
namespace App\Models;
class SaleSubscription extends BaseModel {
    protected $table = 'sale_subscriptions';
    protected $fillable = ['company_id','code','customer_name','plan','frequency','next_invoice','amount','status','paused_at','cancelled_at','last_generated_order_id'];
    protected $casts = ['amount'=>'decimal:2','next_invoice'=>'date','paused_at'=>'datetime','cancelled_at'=>'datetime'];
}
