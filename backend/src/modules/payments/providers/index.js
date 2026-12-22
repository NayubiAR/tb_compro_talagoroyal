import { env } from '../../../config/env.js';
import { createMidtransProvider } from './midtrans.js';
import { createMockProvider } from './mock.js';
import { createXenditProvider } from './xendit.js';

/**
 * Abstraksi payment gateway. Setiap provider menyediakan:
 *   createQris({ orderId, amount, expiryMinutes, customer, itemName }) → { qrString, qrUrl, providerRef, raw }
 *   fetchStatus(payment) → { status, amount, raw } | null
 *   expire(payment)
 * `payment` adalah baris tabel payments (minimal orderId & providerRef).
 */
function createProvider() {
  switch (env.payment.provider) {
    case 'xendit':
      return createXenditProvider({
        secretKey: env.payment.xenditSecretKey,
        webhookToken: env.payment.xenditWebhookToken,
      });
    case 'midtrans':
      return createMidtransProvider({
        serverKey: env.payment.midtransServerKey,
        isProduction: env.payment.midtransIsProduction,
      });
    default:
      return createMockProvider();
  }
}

export const paymentProvider = createProvider();
