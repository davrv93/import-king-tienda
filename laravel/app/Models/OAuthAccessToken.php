<?php
namespace App\Models;
use Illuminate\Database\Eloquent\Model;
class OAuthAccessToken extends Model {
    protected $table = 'oauth_access_tokens';
    public $incrementing = false;
    protected $keyType = 'string';
    protected $fillable = ['id','company_id','user_id','client_id','name','scopes','revoked','last_used_at','expires_at'];
    protected $casts = ['revoked'=>'boolean','expires_at'=>'datetime','last_used_at'=>'datetime','scopes'=>'array'];
    public function user() { return $this->belongsTo(User::class); }
    public function company() { return $this->belongsTo(Company::class); }
}
