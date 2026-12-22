import crypto from 'node:crypto';
import { AppError } from '../../../lib/errors.js';

/**
 * Xendit Payments API v3 (https://docs.xendit.co/apidocs/create-payment-request) — QRIS dinamis.
 *
 * Alur:
 *   1. createQris → POST /v3/payment_requests (channel_code QRIS) → simpan payment_request_id (providerRef)
 *      dan qr_string dari actions[descriptor=QR_STRING].
 *   2. Webhook (payment.capture / payment.failure / payment_request.expiry) → diverifikasi lewat header
 *      x-callback-token, lalu status DIKONFIRMASI ulang ke GET /v3/payment_requests/{id}.
 *   3. Batas waktu QRIS dijaga aplikasi sendiri: scheduler memanggil expire() → POST .../cancel.
 *
 * Kunci test mode diawali `xnd_development_`, kunci live diawali `xnd_production_`.
 */
const BASE_URL = 'https://api.xendit.co';
const API_VERSION = '2024-11-11';

/** Status payment request (atau payment di dalam webhook) → status internal. */
export function mapXenditStatus(status) {
  switch (status) {
    case 'SUCCEEDED':
      return 'PAID';
    case 'EXPIRED':
      return 'EXPIRED';
    case 'CANCELED':
    case 'FAILED':
      return 'FAILED';
    default:
      return 'PENDING'; // REQUIRES_ACTION, ACCEPTING_PAYMENTS, PENDING, AUTHORIZED
  }
}

/** Ambil isi QRIS (teks yang dirender menjadi gambar QR) dari respons payment request. */
export function extractQrString(paymentRequest) {
  const action = paymentRequest?.actions?.find((a) => a.descriptor === 'QR_STRING');
  return typeof action?.value === 'string' && action.value ? action.value : null;
}

/** Bandingkan header x-callback-token dengan token webhook dari dashboard (waktu konstan). */
export function verifyCallbackToken(received, expected) {
  if (typeof received !== 'string' || !received || !expected) return false;
  const a = crypto.createHash('sha256').update(received).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

export function isXenditTestKey(secretKey) {
  return secretKey.startsWith('xnd_development_');
}

export function createXenditProvider({ secretKey, webhookToken }) {
  const testMode = isXenditTestKey(secretKey);
  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'api-version': API_VERSION,
    Authorization: `Basic ${Buffer.from(`${secretKey}:`).toString('base64')}`,
  };

  async function call(method, urlPath, body) {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, httpStatus: res.status, data };
  }

  /** Status terkini sebuah payment request; null jika belum pernah dibuat di Xendit. */
  async function fetchStatus(payment) {
    if (!payment?.providerRef) return null;
    const { ok, httpStatus, data } = await call('GET', `/v3/payment_requests/${encodeURIComponent(payment.providerRef)}`);
    if (httpStatus === 404) return null;
    if (!ok) throw new AppError(502, `Gagal cek status Xendit: ${data.message ?? data.error_code ?? httpStatus}`);
    return { status: mapXenditStatus(data.status), amount: data.request_amount, raw: data };
  }

  return {
    name: 'XENDIT',
    testMode,

    async createQris({ orderId, amount, customer, itemName }) {
      const { ok, data } = await call('POST', '/v3/payment_requests', {
        reference_id: orderId,
        type: 'PAY',
        country: 'ID',
        currency: 'IDR',
        request_amount: amount,
        capture_method: 'AUTOMATIC',
        channel_code: 'QRIS',
        description: itemName.slice(0, 1000),
        metadata: { order_id: orderId, customer_id: String(customer.id ?? '') },
      });
      if (!ok) {
        throw new AppError(502, `Gagal membuat QRIS Xendit: ${data.message ?? data.error_code ?? 'gateway error'}`);
      }
      const qrString = extractQrString(data);
      if (!qrString) throw new AppError(502, 'Gagal membuat QRIS Xendit: respons tidak berisi kode QR');
      return { qrString, qrUrl: null, providerRef: data.payment_request_id, raw: data };
    },

    fetchStatus,

    /** Nonaktifkan QRIS agar tidak bisa dibayar lagi (dipanggil saat kedaluwarsa / dibatalkan). */
    async expire(payment) {
      if (!payment?.providerRef) return;
      try {
        const { ok, data } = await call('POST', `/v3/payment_requests/${encodeURIComponent(payment.providerRef)}/cancel`);
        if (!ok && data.error_code !== 'INACTIVE_PAYMENT_REQUEST') {
          console.warn('[xendit] cancel gagal:', data.error_code ?? data.message);
        }
      } catch (err) {
        console.warn('[xendit] cancel gagal:', err.message);
      }
    },

    verifyWebhook(callbackToken) {
      return verifyCallbackToken(callbackToken, webhookToken);
    },

    /** Test mode saja: minta Xendit mensimulasikan pembayaran; hasilnya dikirim lewat webhook / cek status. */
    async simulate(payment) {
      if (!testMode) throw new AppError(404, 'Simulasi hanya tersedia dengan kunci Xendit test mode');
      const { ok, data } = await call(
        'POST',
        `/v3/payment_requests/${encodeURIComponent(payment.providerRef)}/simulate`,
        { amount: payment.amount },
      );
      if (!ok) throw new AppError(502, `Simulasi Xendit gagal: ${data.message ?? data.error_code ?? 'gateway error'}`);
    },
  };
}
