<?php
namespace App\Models;
class CustomerLoyaltyAccount extends BaseModel {
    protected $table = 'customer_loyalty_accounts';
    protected $fillable = ['company_id','customer_document','customer_name','level','points_balance','points_lifetime','status'];
    protected $casts = ['points_balance'=>'integer','points_lifetime'=>'integer'];
}
