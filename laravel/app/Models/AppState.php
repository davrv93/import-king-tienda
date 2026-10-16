<?php
namespace App\Models;
class AppState extends BaseModel {
    protected $table = 'app_state';
    protected $fillable = ['company_id','user_id','state_key','state_value'];
    protected $casts = ['state_value'=>'array'];
    public function user() { return $this->belongsTo(User::class); }
}
