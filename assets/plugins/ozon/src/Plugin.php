<?php

namespace Pathologic\Ozon;

use DLTemplate;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Route;
use Pathologic\Ozon\Api;

class Plugin
{
    public function OnLoadSettings($params)
    {
        $params['config']['ozon::client_id'] = $params['client_id'];
        $params['config']['ozon::api_key'] = $params['api_key'];
        Route::prefix('commerce/delivery/ozon')->group(function () use ($params) {
            Route::post('select', function (Request $request) use ($params) {
                evo()->invokeEvent('OnWebPageInit');
                $api = new Api($params['client_id'], $params['api_key']);
                $id = (int) request('id') ?? 0;
                $phone = request('phone') ?? '';
                $shipment_method_id = (int)$params['shipment_method_id'];
                if ($id && is_scalar($phone)) {
                    $phone = '+' . preg_replace('/[^\d]/', '', $phone);
                    try {
                        $result = $api->getDelivery($id, $phone, $params['cart'], $shipment_method_id);

                        return ['status' => true, 'data' => $result];
                    } catch(\Exception $e) {
                        return ['status' => false, 'message' => $e->getMessage()];
                    }
                }

                return ['status' => false];
            });
            Route::post('map', function (Request $request) use ($params) {
                evo()->invokeEvent('OnWebPageInit');
                $api = new Api($params['client_id'], $params['api_key']);
                $viewport = request('viewport') ?? [];
                if ($viewport) {
                    $result = $api->getPoints($viewport);
                    if ($result) {
                        return ['status' => true, 'data' => $result];
                    }
                }

                return ['status' => false];
            });
        });
    }

    public function OnRegisterDelivery($params)
    {
        $address = $_SESSION['ozon_delivery']['address'] ?? '';
        $index = $_SESSION['ozon_delivery']['index'] ?? '';
        $price = $_SESSION['ozon_delivery']['price'] ?? 0;
        $data = DLTemplate::getInstance(evo())->parseChunk($params['data_markup'],
            ['index' => $index, 'address' => $address, 'price' => $price, 'class' => empty($address) ? 'hide' : '']);
        $processor = ci()->commerce->loadProcessor();
        $current = $processor->getCurrentDelivery() == 'ozon_delivery';
        $params['rows']['ozon_delivery'] = [
            'title'  => $params['title'],
            'price'  => $price,
            'markup' => DLTemplate::getInstance(evo())->parseChunk($params['markup'],
                ['data' => $data, 'class' => $current ? '' : 'hide'])
        ];
    }

    public function OnCollectSubtotals($params)
    {
        $processor = ci()->commerce->loadProcessor();
        if ($processor->isOrderStarted() && $processor->getCurrentDelivery() == 'ozon_delivery' && isset($_SESSION['ozon_delivery'])) {
            $price = (float) $_SESSION['ozon_delivery']['price'];
            $params['rows']['ozon_delivery'] = [
                'title' => $params['title'] . ' (' . $_SESSION['ozon_delivery']['address'] . ')',
                'price' => $price
            ];
            $params['total'] += $price;
        }
    }

    public function OnInitializeOrderForm($params)
    {
        $params['config']['rules']['delivery_method']['ozon_delivery'] = [
            'function' => function ($FormLister, $value) {
                return $value !== 'ozon_delivery' || isset($_SESSION['ozon_delivery']);
            },
            'message'  => 'Выберите ПВЗ'
        ];
    }

    public function OnBeforeOrderProcessing($params)
    {
        if ($params['FL']->getField('delivery_method') == 'ozon_delivery') {
            $params['FL']->setField('ozon_delivery', $_SESSION['ozon_delivery']);
        }
    }

    public function OnCartChanged($params)
    {
        unset($_SESSION['ozon_delivery']);
    }

    public function OnManagerBeforeOrderRender($params)
    {
        if (isset($params['order']['fields']['delivery_method']) && $params['order']['fields']['delivery_method'] == 'ozon_delivery') {
            $params['groups']['pochtaru_delivery'] = [
                'title'  => 'Oзон',
                'width'  => '50%',
                'fields' => [
                    'id'      => [
                        'title'   => 'ID ПВЗ',
                        'content' => function ($data) {
                            return $data['fields']['ozon_delivery']['index'];
                        }
                    ],
                    'address' => [
                        'title'   => 'Адрес',
                        'content' => function ($data) {
                            return $data['fields']['ozon_delivery']['address'];
                        }
                    ],
                ]
            ];
        }
    }

    public function OnLoadWebDocument($params)
    {
        if (ci()->commerce->getSetting('order_page_id') == evo()->documentIdentifier) {
            evo()->regClientScript('assets/plugins/ozon/js/ozon.js',
                [
                    'name'    => 'pathologic/ozon',
                    'version' => '1.0.0'
                ]);
        }
    }
}
