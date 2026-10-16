<?php
namespace App\Models;
class Category extends BaseModel {
    protected $table = 'categories';
    protected $fillable = ['company_id','name','description','atc_code'];
    public function products() { return $this->hasMany(Product::class); }
}
