<?php

namespace Pathologic\Ozon;

use Illuminate\Support\Facades\Http;

class Api
{
    protected string $apiKey;
    protected string $clientId;
    protected $token;

    public function __construct($clientId, $apiKey)
    {
        $this->clientId = $clientId;
        $this->apiKey = $apiKey;
        $this->token = $this->getToken();
    }

    public function getPointsList($cursor = null) {
        $points = [];
        $response = $this->request('delivery-point/list', [
            'pagination' => [
                'cursor' => $cursor,
                'limit'  => 100
            ]
        ]);
        if($response && isset($response['delivery_points'])) {
            $cursor = $response['next_cursor'];
            $ids = [];
            foreach ($response['delivery_points'] as $point) {
                $ids[] = $point['delivery_point_id'];
            }
            $response = $this->request('delivery-point/info', ['delivery_point_ids' => $ids]);
            if ($response && isset($response['delivery_points'])) {
                $points = array_merge($points, $response['delivery_points']);

                return ['points' => $points, 'cursor' => $cursor];
            }
        }

        return false;
    }

    public function getDelivery($id, $phone, $cart, $shipment_method_id)
    {
        $point = $this->getPvz($id);
        if ($point) {
            $response = $this->request('order/checkout', [
                'recipient' => [
                    'phone_number' => $phone
                ],
                'postings'  => [$this->getPostings($cart, $shipment_method_id)],
                'delivery'  => [
                    'delivery_point' => [
                        'delivery_point_id' => $id
                    ]
                ]
            ]);
            if (isset($response['results'])) {
                $result = $response['results'][0];
                $price = $result['posting']['estimated_delivery_cost']['amount'];
                if(isset($result['posting']['estimated_insurance_cost']['amount'])) {
                    $price += $result['posting']['estimated_insurance_cost']['amount'];
                }
                $_SESSION['ozon_delivery'] = [
                    'index'   => $id,
                    'address' => e($point['full_address']),
                    'price'   => $price,
                ];

                return $_SESSION['ozon_delivery'];
            }
        }

        return false;
    }

    protected function getPostings($cart, $shipment_method_id)
    {
        $cart = ci()->carts->getCart($cart);
        $totalWeight = 0;
        $totalVolume = 0;
        $totalPrice = 0;
        $maxLength = 0;
        $maxWidth = 0;
        $maxHeight = 0;

        foreach ($cart->getItems() as $item) {
            // Предполагаем, что размеры в meta указаны в сантиметрах, поэтому умножаем на 10 для перевода в мм
            $length = $item['meta']['length'] * 10;
            $width = $item['meta']['width'] * 10;
            $height = $item['meta']['height'] * 10;
            $weight = $item['meta']['weight']; // вес одной единицы товара
            $count = $item['count'];
            $price = $item['price'];          // цена за единицу товара

            // Суммируем стоимость
            $totalPrice += $price * $count;

            // Объём одного товара и всех его экземпляров
            $itemVolume = ($length * $width * $height) * $count;
            $totalVolume += $itemVolume;
            $totalWeight += $weight * $count;

            // Запоминаем максимальные габариты
            $maxLength = max($maxLength, $length);
            $maxWidth = max($maxWidth, $width);
            $maxHeight = max($maxHeight, $height);
        }

        // Коэффициент заполнения коробки (обычно 0.7–0.85)
        $fillRatio = 0.75;
        $requiredVolume = $totalVolume / $fillRatio;

        // Начальные размеры коробки как куб с объёмом requiredVolume
        $boxSide = ceil(pow($requiredVolume, 1 / 3));
        $boxLength = $boxSide;
        $boxWidth = $boxSide;
        $boxHeight = $boxSide;

        // Коробка не может быть меньше максимального габарита товара
        $boxLength = max($boxLength, $maxLength);
        $boxWidth = max($boxWidth, $maxWidth);
        $boxHeight = max($boxHeight, $maxHeight);

        // Увеличиваем высоту (или любую сторону), пока объём не станет достаточным
        while ($boxLength * $boxWidth * $boxHeight < $totalVolume) {
            $boxHeight++;
        }

        // Формируем массив с данными упаковки
        $postings = [
            'request_id'         => time(),
            'shipment_method_id' => $shipment_method_id,
            'dimensions'         => [
                'weight_g'  => (int)$totalWeight,          // г
                'length_mm' => (int)$boxLength,            // мм
                'width_mm'  => (int)$boxWidth,             // мм
                'height_mm' => (int)$boxHeight,            // мм
            ],
            'declared_value'     => [
                'amount'        => (string)$totalPrice,
                'currency_code' => 'RUB'
            ]
        ];

        return $postings;
    }

    public function getPoints($viewport)
    {
        $isValid = isset($viewport['left_bottom']['lat'], $viewport['left_bottom']['lon'], $viewport['right_top']['lat'], $viewport['right_top']['lon'])
            && is_numeric($viewport['left_bottom']['lat']) && is_numeric($viewport['left_bottom']['lon'])
            && is_numeric($viewport['right_top']['lat']) && is_numeric($viewport['right_top']['lon'])
            && $viewport['left_bottom']['lat'] >= -90 && $viewport['left_bottom']['lat'] <= 90
            && $viewport['left_bottom']['lon'] >= -180 && $viewport['left_bottom']['lon'] <= 180
            && $viewport['right_top']['lat'] >= -90 && $viewport['right_top']['lat'] <= 90
            && $viewport['right_top']['lon'] >= -180 && $viewport['right_top']['lon'] <= 180;
        if ($isValid) {
            $latMin = min($viewport['left_bottom']['lat'], $viewport['right_top']['lat']);
            $latMax = max($viewport['left_bottom']['lat'], $viewport['right_top']['lat']);
            $leftLon = $viewport['left_bottom']['lon'];
            $rightLon = $viewport['right_top']['lon'];

            $query = \DB::table('ozon_points')
                ->whereBetween('lat', [$latMin, $latMax]);

            if ($leftLon > $rightLon) {
                $query->where(function ($q) use ($leftLon, $rightLon) {
                    $q->where('long', '>=', $leftLon)
                        ->orWhere('long', '<=', $rightLon);
                });
            } else {
                $query->whereBetween('long', [$leftLon, $rightLon]);
            }

            $points = $query->get();

            return $points->toArray();
        } else {
            return false;
        }
    }

    public function getPvz($id)
    {
        $data = \DB::table('ozon_points')->where('map_point_id', $id)->value('data');
        $data = json_decode($data, true) ?? [];

        if($data) return $data;

        return false;
    }

    protected function getPackages($cart = 'products')
    {
        $packages = [];
        $cart = ci()->carts->getCart($cart);
        foreach ($cart->getItems() as $item) {
            {
                $packages[] = [
                    'quantity' => $item['count'],
                    'length'   => $item['meta']['length'],
                    'width'    => $item['meta']['width'],
                    'height'   => $item['meta']['height']
                ];
            }
        }

        return $packages;
    }

    protected function getCartWeight($instance = 'products')
    {
        $cart = ci()->carts->getCart($instance);
        $weight = 0;
        foreach ($cart->getItems() as $item) {
            $weight += $item['count'] * $item['meta']['weight'];
        }

        return $weight;
    }

    protected function getCartAmount($instance = 'products')
    {
        $cart = ci()->carts->getCart($instance);
        $amount = 0;
        foreach ($cart->getItems() as $item) {
            $amount += $item['count'] * $item['price'];
        }

        return $amount;
    }

    protected function request($endpoint, $data)
    {
        $url = 'https://api-delivery.ozon.ru/v1/' . $endpoint;
        $response = Http::withToken($this->token)->withHeaders([
            'Content-Type' => 'application/json',
            'Accept'       => 'application/json'
        ])->post($url, $data);
        if ($response->successful()) {
            return $response->json();
        } else {
            $response = $response->json();
            if(isset($response['error']['message']) && strpos($response['error']['message'], 'Не найдены пункты выдачи') === 0) {
                $message = str_replace('Не найдены пункты выдачи: ', '', $response['error']['message']);
                $ids = explode(',', $message);
                $data['delivery_point_ids'] = array_diff($data['delivery_point_ids'], $ids);
                if(!empty($data['delivery_point_ids'])) {
                    return $this->request('delivery-point/info', $data);
                } else {
                    return ['delivery_points' => []];
                }
            }
        }

        return false;
    }

    protected function getToken()
    {
        $response = Http::post('https://xapi.ozon.ru/oauth/token', [
            'client_id'     => $this->clientId,
            'client_secret' => $this->apiKey,
            'grant_type'    => 'client_credentials',
            'scope'         => [
                'delivery-api.delivery',
                'delivery-api.delivery-point',
                'delivery-api.order'
            ]
        ]);
        if($response->successful()) {
            $response = $response->json();
            if (isset($response['access_token'])) {
                return $response['access_token'];
            }
        }
        evo()->logEvent(1, 3, print_r($response->json(), true), 'Ozon Token Error');
    }
}
