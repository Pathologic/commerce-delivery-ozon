/**
 * OzonDelivery
 * 
 * Ozon Delivery plugin for Commerce 
 *
 * @category 	plugin
 * @version 	1.0.0
 * @license 	http://www.gnu.org/copyleft/gpl.html GNU Public License (GPL)
 * @author      Pathologic (m@xim.name)
 * @internal	@properties &client_id=Client ID;text; &api_key=API Key;text; &shipment_method_id=Shipment Method ID;text; &title=Title;text;Озон Доставка &markup=Delivery Row Markup;text; &data_markup=Delivery Data Markup;text; &cart=Cart Instance;text;products
 * @internal	@events OnCartChanged,OnBeforeOrderProcessing,OnCollectSubtotals,OnInitializeOrderForm,OnManagerBeforeOrderRender,OnRegisterDelivery,OnLoadWebDocument,OnLoadSettings
 * @internal	@modx_category Commerce
 * @internal    @installset base
 */

return require MODX_BASE_PATH . 'assets/plugins/ozon/plugin.ozon.php';
