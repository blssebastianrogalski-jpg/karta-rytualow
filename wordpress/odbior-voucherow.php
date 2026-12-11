<?php
/**
 * Vouchery papierowe do odbioru w studiu: lista dla panelu studia (Code Snippets, „Uruchamiaj wszędzie”).
 *
 * Panel studia (karta.twojecialotwojdobrostan.pl/panel.html) pokazuje okienko „Vouchery do odbioru”
 * z zamówieniami ze sklepu, w których w kasie wybrano formę „Papierowy w kopercie, odbiór osobisty
 * w studiu” (pole kasy tctd/forma-vouchera = papierowy). Vouchery z dostawą InPost i PDF się nie pokazują.
 * Wiadomość do klientki (push i SMS) wysyła panel przez Supabase. Ten fragment:
 *   GET  /wp-json/tctd/v1/odbiory              opłacone zamówienia z odbiorem w studiu z ostatnich 120 dni
 *   POST /wp-json/tctd/v1/odbiory/{order_id}   { mode: gotowy|skrzynka, text, email: bool }
 *        dopisuje notatkę do zamówienia (widać ją w WooCommerce); gdy email = true (klientka bez
 *        polskiego numeru komórkowego), notatka idzie do niej e-mailem jako „notatka do zamówienia”.
 *
 * Push do właścicielki: po opłaceniu takiego zamówienia fragment raz wywołuje w Supabase voucher_pickup_new
 * z kluczem TCTD_ODBIOR_PUSH_KEY (w bazie jest tylko jego skrót). Pusty klucz = bez pusha.
 *
 * Dostęp: tylko zalogowana osoba z panelu. Fragment sprawdza jej token w Supabase (funkcja is_staff),
 * tak samo jak „Paragon za rytuał”, więc nie ma tu żadnego tajnego klucza.
 */

if ( ! defined( 'ABSPATH' ) ) {
	return;
}

defined( 'TCTD_ODBIOR_SUPABASE_URL' ) || define( 'TCTD_ODBIOR_SUPABASE_URL', 'https://pqvndgttgzaosjqjtxbg.supabase.co' );
defined( 'TCTD_ODBIOR_SUPABASE_KEY' ) || define( 'TCTD_ODBIOR_SUPABASE_KEY', 'sb_publishable_Fs1pn9qjzVEHJjr9Qt8dEw_WicjPg3C' ); // klucz publiczny, ten sam co w aplikacji
defined( 'TCTD_ODBIOR_PUSH_KEY' ) || define( 'TCTD_ODBIOR_PUSH_KEY', '' ); // klucz do pusha „Nowy voucher do odbioru” (wpisany przy instalacji)
defined( 'TCTD_ODBIOR_DAYS' ) || define( 'TCTD_ODBIOR_DAYS', 120 ); // voucher ważny 3 miesiące, z zapasem

add_filter( 'rest_allowed_cors_headers', function ( $headers ) {
	if ( ! in_array( 'X-TCTD-Staff', $headers, true ) ) {
		$headers[] = 'X-TCTD-Staff';
	}
	return $headers;
} );

add_action( 'rest_api_init', function () {
	register_rest_route( 'tctd/v1', '/odbiory', array(
		'methods'             => 'GET',
		'callback'            => 'tctd_odbior_list',
		'permission_callback' => 'tctd_odbior_is_staff',
	) );
	register_rest_route( 'tctd/v1', '/odbiory/(?P<id>\d+)', array(
		'methods'             => 'POST',
		'callback'            => 'tctd_odbior_note',
		'permission_callback' => 'tctd_odbior_is_staff',
	) );
} );

// Czy token należy do osoby z panelu studia. Wynik pamiętany 10 minut.
function tctd_odbior_is_staff( WP_REST_Request $req ) {
	$token = trim( (string) $req->get_header( 'x_tctd_staff' ) );
	if ( strlen( $token ) < 20 ) {
		return new WP_Error( 'tctd_auth', 'Zaloguj się ponownie w panelu studia.', array( 'status' => 401 ) );
	}
	$cache = 'tctd_staff_' . md5( $token );
	if ( get_transient( $cache ) === 'yes' ) {
		return true;
	}
	$res = wp_remote_post( TCTD_ODBIOR_SUPABASE_URL . '/rest/v1/rpc/is_staff', array(
		'timeout' => 10,
		'headers' => array(
			'apikey'        => TCTD_ODBIOR_SUPABASE_KEY,
			'Authorization' => 'Bearer ' . $token,
			'Content-Type'  => 'application/json',
		),
		'body'    => '{}',
	) );
	if ( is_wp_error( $res ) ) {
		return new WP_Error( 'tctd_auth', 'Nie mogę sprawdzić logowania. Spróbuj za chwilę.', array( 'status' => 503 ) );
	}
	if ( trim( wp_remote_retrieve_body( $res ) ) !== 'true' ) {
		return new WP_Error( 'tctd_auth', 'Brak dostępu. Zaloguj się ponownie w panelu studia.', array( 'status' => 403 ) );
	}
	set_transient( $cache, 'yes', 10 * MINUTE_IN_SECONDS );
	return true;
}

// Forma vouchera z kasy (pole dodatkowe WooCommerce zapisuje się jako _wc_other/tctd/forma-vouchera).
function tctd_odbior_forma( WC_Order $order ) {
	$v = (string) $order->get_meta( '_wc_other/tctd/forma-vouchera' );
	if ( $v !== '' ) {
		return $v;
	}
	foreach ( $order->get_meta_data() as $m ) {
		$d = $m->get_data();
		if ( strpos( (string) $d['key'], 'forma-vouchera' ) !== false && is_scalar( $d['value'] ) ) {
			return (string) $d['value'];
		}
	}
	return '';
}

function tctd_odbior_row( WC_Order $order ) {
	$items = array();
	foreach ( $order->get_items() as $item ) {
		$codes = array();
		foreach ( $item->get_meta_data() as $m ) {
			$d = $m->get_data();
			if ( is_scalar( $d['value'] ) && preg_match( '/kod|code/i', (string) $d['key'] ) && strpos( (string) $d['key'], '_' ) !== 0 ) {
				$codes[] = (string) $d['value'];
			}
		}
		$items[] = array(
			'name'  => wp_strip_all_tags( $item->get_name() ),
			'qty'   => (int) $item->get_quantity(),
			'codes' => $codes,
		);
	}
	$paid  = $order->get_date_paid() ?: $order->get_date_created();
	$phone = $order->get_billing_phone();
	if ( ! $phone && method_exists( $order, 'get_shipping_phone' ) ) {
		$phone = $order->get_shipping_phone();
	}
	return array(
		'order_id'     => $order->get_id(),
		'order_number' => (string) $order->get_order_number(),
		'paid_at'      => $paid ? $paid->date( 'c' ) : null,
		'status'       => $order->get_status(),
		'first_name'   => $order->get_billing_first_name(),
		'name'         => trim( $order->get_billing_first_name() . ' ' . $order->get_billing_last_name() ),
		'phone'        => (string) $phone,
		'email'        => (string) $order->get_billing_email(),
		'note'         => wp_strip_all_tags( (string) $order->get_customer_note() ),
		'items'        => $items,
		'admin_url'    => admin_url( 'post.php?post=' . $order->get_id() . '&action=edit' ),
	);
}

function tctd_odbior_list() {
	$orders = wc_get_orders( array(
		'limit'        => 200,
		'orderby'      => 'date',
		'order'        => 'DESC',
		'status'       => array( 'processing', 'completed' ),
		'date_created' => '>' . ( time() - TCTD_ODBIOR_DAYS * DAY_IN_SECONDS ),
	) );
	$out = array();
	foreach ( $orders as $order ) {
		if ( $order instanceof WC_Order && tctd_odbior_forma( $order ) === 'papierowy' ) {
			$out[] = tctd_odbior_row( $order );
		}
	}
	return $out;
}

function tctd_odbior_note( WP_REST_Request $req ) {
	$order = wc_get_order( (int) $req['id'] );
	if ( ! $order || tctd_odbior_forma( $order ) !== 'papierowy' ) {
		return new WP_Error( 'tctd_404', 'Nie ma takiego zamówienia z odbiorem w studiu.', array( 'status' => 404 ) );
	}
	$b     = (array) $req->get_json_params();
	$mode  = (string) ( $b['mode'] ?? '' );
	$text  = trim( sanitize_textarea_field( (string) ( $b['text'] ?? '' ) ) );
	$email = ! empty( $b['email'] ) && is_email( $order->get_billing_email() );
	if ( ! in_array( $mode, array( 'gotowy', 'skrzynka' ), true ) || $text === '' ) {
		return new WP_Error( 'tctd_400', 'Brak treści wiadomości.', array( 'status' => 400 ) );
	}
	$label = $mode === 'skrzynka' ? 'Voucher w skrzynce' : 'Voucher gotowy do odbioru';
	if ( $email ) {
		// notatka dla klientki: WooCommerce wysyła ją e-mailem
		$order->add_order_note( $text, 1, false );
	} else {
		$order->add_order_note( $label . ' (wiadomość z panelu studia):' . "\n" . $text, 0, false );
	}
	$order->update_meta_data( '_tctd_odbior', $mode );
	$order->update_meta_data( '_tctd_odbior_at', current_time( 'mysql' ) );
	$order->save();
	return array( 'ok' => true, 'email' => $email );
}

// Push do właścicielki po opłaceniu zamówienia z odbiorem w studiu (raz na zamówienie).
function tctd_odbior_alert( $order_id ) {
	if ( TCTD_ODBIOR_PUSH_KEY === '' ) {
		return;
	}
	$order = wc_get_order( $order_id );
	if ( ! $order || $order->get_meta( '_tctd_odbior_alert' ) || tctd_odbior_forma( $order ) !== 'papierowy' ) {
		return;
	}
	$names = array();
	foreach ( $order->get_items() as $item ) {
		$names[] = wp_strip_all_tags( $item->get_name() ) . ( $item->get_quantity() > 1 ? ' × ' . $item->get_quantity() : '' );
	}
	$res = wp_remote_post( TCTD_ODBIOR_SUPABASE_URL . '/rest/v1/rpc/voucher_pickup_new', array(
		'timeout' => 8,
		'headers' => array(
			'apikey'        => TCTD_ODBIOR_SUPABASE_KEY,
			'Authorization' => 'Bearer ' . TCTD_ODBIOR_SUPABASE_KEY,
			'Content-Type'  => 'application/json',
		),
		'body'    => wp_json_encode( array(
			'p_key'   => TCTD_ODBIOR_PUSH_KEY,
			'p_order' => $order->get_id(),
			'p_name'  => trim( $order->get_billing_first_name() . ' ' . $order->get_billing_last_name() ),
			'p_items' => implode( ', ', $names ),
		) ),
	) );
	if ( ! is_wp_error( $res ) && wp_remote_retrieve_response_code( $res ) === 200 ) {
		$order->update_meta_data( '_tctd_odbior_alert', current_time( 'mysql' ) );
		$order->save();
	}
}
add_action( 'woocommerce_order_status_processing', 'tctd_odbior_alert', 20 );
add_action( 'woocommerce_order_status_completed', 'tctd_odbior_alert', 20 );
