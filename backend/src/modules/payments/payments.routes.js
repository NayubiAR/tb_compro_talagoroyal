import { Router } from 'express';
import { prisma } from '../../lib/prisma.js';
import { env } from '../../config/env.js';
import { authenticate, STAFF } from '../../middleware/auth.js';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import { paymentProvider } from './providers/index.js';
import { mapMidtransStatus } from './providers/midtrans.js';
import { processPaymentUpdate, printJobDto } from '../printing/printing.service.js';

const router = Router();

/** Tombol "Simulasikan pembayaran": mode mock, atau Xendit dengan kunci test mode. */
const simulationEnabled = paymentProvider.name === 'MOCK' || (paymentProvider.name === 'XENDIT' && paymentProvider.testMode);

router.get('/config', (_req, res) => {
  res.json({
    data: {
      provider: paymentProvider.name,
      expiryMinutes: env.payment.expiryMinutes,
      simulation: simulationEnabled,
    },
  });
});

/**
 * Webhook Xendit. Atur di Dashboard Xendit → Settings → Webhooks (bagian Payments API / "Payment"):
 *   {PUBLIC_BASE_URL}/api/payments/xendit/webhook
 * Keaslian dicek dari header x-callback-token (= XENDIT_WEBHOOK_TOKEN), lalu status SELALU dikonfirmasi
 * ulang ke API Xendit memakai ID yang tersimpan di database — isi body tidak dipercaya begitu saja.
 * Event yang tidak dikenal dijawab 200 agar Xendit tidak mengirim ulang.
 */
router.post('/xendit/webhook', async (req, res) => {
  if (paymentProvider.name !== 'XENDIT') throw notFound();
  if (!paymentProvider.verifyWebhook(req.get('x-callback-token'))) {
    console.warn('[xendit] webhook dengan x-callback-token tidak valid ditolak');
    throw forbidden('Token webhook tidak valid');
  }
  const { event, data } = req.body ?? {};
  if (typeof event !== 'string' || !/^payment(_request)?\./.test(event) || !data) {
    return res.json({ ok: true, ignored: true });
  }
  const payment =
    (typeof data.reference_id === 'string' &&
      (await prisma.payment.findUnique({ where: { orderId: data.reference_id } }))) ||
    (typeof data.payment_request_id === 'string' &&
      (await prisma.payment.findFirst({ where: { providerRef: data.payment_request_id, provider: 'XENDIT' } }))) ||
    null;
  if (!payment || payment.provider !== 'XENDIT') {
    console.warn(`[xendit] webhook ${event} untuk transaksi tidak dikenal (${data.reference_id ?? data.payment_request_id}), diabaikan`);
    return res.json({ ok: true, ignored: true });
  }
  // Gagal cek ke Xendit → lempar error (5xx) supaya Xendit mengirim ulang webhook nanti.
  const remote = await paymentProvider.fetchStatus(payment);
  if (remote && remote.status !== 'PENDING') {
    await processPaymentUpdate(payment.orderId, remote.status, { event, webhook: data, paymentRequest: remote.raw }, remote.amount);
  }
  res.json({ ok: true });
});

/**
 * Webhook notifikasi Midtrans (atur "Payment Notification URL" di dashboard Midtrans ke
 * {PUBLIC_BASE_URL}/api/payments/midtrans/notification). Untuk development lokal gunakan ngrok.
 */
router.post('/midtrans/notification', async (req, res) => {
  if (paymentProvider.name !== 'MIDTRANS') throw notFound();
  const n = req.body ?? {};
  if (!paymentProvider.verifyNotification(n)) {
    console.warn('[midtrans] signature tidak valid untuk', n.order_id);
    throw forbidden('Signature tidak valid');
  }
  // Defense in depth: konfirmasi status langsung ke API Midtrans, jangan hanya percaya body.
  const remote = await paymentProvider.fetchStatus({ orderId: n.order_id }).catch(() => null);
  const status = remote?.status ?? mapMidtransStatus(n.transaction_status);
  await processPaymentUpdate(n.order_id, status, n, remote?.amount ?? n.gross_amount);
  res.json({ ok: true });
});

/**
 * Simulasi pembayaran untuk demo/UAT.
 *  - mock: langsung ditandai lunas melalui jalur yang sama dengan webhook.
 *  - Xendit test mode: Xendit diminta mensimulasikan pembayaran, lalu status dicek ulang ke Xendit.
 */
router.post('/mock/:orderId/pay', authenticate, async (req, res) => {
  if (!simulationEnabled) throw notFound('Simulasi pembayaran tidak tersedia pada mode ini');
  const payment = await prisma.payment.findUnique({
    where: { orderId: req.params.orderId },
    include: { printJob: true },
  });
  if (!payment) throw notFound('Transaksi tidak ditemukan');
  if (payment.printJob.customerId !== req.user.id && !STAFF.includes(req.user.role)) throw forbidden();
  if (payment.status !== 'PENDING') throw conflict(`Status pembayaran sudah ${payment.status}`);
  if (payment.expiresAt < new Date()) throw conflict('QRIS sudah kedaluwarsa');

  let result;
  if (paymentProvider.name === 'MOCK') {
    result = await processPaymentUpdate(payment.orderId, 'PAID', { simulated: true }, payment.amount);
  } else {
    await paymentProvider.simulate(payment);
    // Xendit memproses simulasi secara asinkron; coba cek status beberapa kali sebentar.
    for (let i = 0; i < 5 && !result; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const remote = await paymentProvider.fetchStatus(payment).catch(() => null);
      if (remote?.status === 'PAID') {
        result = await processPaymentUpdate(payment.orderId, 'PAID', { simulated: true, paymentRequest: remote.raw }, remote.amount);
      }
    }
  }
  const job = await prisma.printJob.findUnique({
    where: { id: payment.printJobId },
    include: { payments: { orderBy: { id: 'desc' } } },
  });
  res.json({ data: printJobDto(job), queued: Boolean(result?.job) });
});

export default router;
