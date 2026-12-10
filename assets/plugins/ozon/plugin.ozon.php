<?php

include_once(MODX_BASE_PATH . 'assets/plugins/ozon/src/Plugin.php');
include_once(MODX_BASE_PATH . 'assets/plugins/ozon/src/Api.php');
$plugin = new \Pathologic\Ozon\Plugin();
$event = evo()->event->name;
if(method_exists($plugin, $event)) {
    $plugin->$event(evo()->event->params);
}
