<?php

use Illuminate\Support\Facades\Http;
use Pathologic\Ozon\Api;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

define('MODX_API_MODE', true);
define('MODX_BASE_PATH', dirname(__DIR__) . '/');
define('MODX_BASE_URL', '/');
define('MODX_SITE_URL', 'https://sitename.ru/');

include_once(__DIR__ . '\..\..\..\index.php');
if (!MODX_CLI) {
    die('Run this script with console');
}
$modx->db->connect();
$modx->getSettings();

if (!Schema::hasTable('ozon_points')) {
    Schema::create('ozon_points', function (Blueprint $table) {
        $table->id();
        $table->unsignedBigInteger('map_point_id')->unique();
        $table->decimal('lat', 10, 7);
        $table->decimal('long', 10, 7);
        $table->text('data');
        $table->boolean('deleted')->default(false);
    });
}

$clientId = evo()->getConfig('ozon::client_id');
$apiKey = evo()->getConfig('ozon::api_key');
$api = new Api($clientId, $apiKey);
$cursor = null;
\DB::table('ozon_points')->update(['deleted' => 1]);
do {
    $response = $api->getPointsList($cursor);
    if(!$response) {
        return;
    }
    $cursor = $response['cursor'];
    foreach ($response['points'] as $point) {
        \DB::table('ozon_points')->upsert([
            'map_point_id' => $point['delivery_point_id'],
            'lat'          => $point['coordinates']['latitude'],
            'long'         => $point['coordinates']['longitude'],
            'data'         => json_encode($point),
            'deleted'      => 0
        ], ['map_point_id'], ['lat', 'long', 'data', 'deleted']);
    }
} while ($cursor !== null);
\DB::table('ozon_points')->where('deleted', 1)->delete();
exit;
