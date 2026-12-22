import path from 'node:path';

function num(name, fallback) {
  const raw = process.env[name];
  const value = raw === undefined || raw === '' ? fallback : Number(raw);
  if (Number.isNaN(value)) throw new Error(`Env ${name} harus berupa angka`);
  return value;
}

const nodeEnv = process.env.NODE_ENV || 'development';
const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) throw new Error('JWT_SECRET wajib diisi (lihat .env.example)');
if (nodeEnv === 'production' && jwtSecret.length < 32) {
  throw new Error('JWT_SECRET minimal 32 karakter untuk production');
}
if (nodeEnv === 'production' && jwtSecret.includes('dev-only')) {
  console.warn('[env] PERINGATAN: JWT_SECRET masih nilai bawaan docker-compose — ganti di server production!');
}

const port = num('PORT', 4000);
const provider = (process.env.PAYMENT_PROVIDER || 'mock').toLowerCase();
if (!['mock', 'xendit', 'midtrans'].includes(provider)) {
  throw new Error('PAYMENT_PROVIDER harus mock, xendit, atau midtrans');
}
if (provider === 'midtrans' && !process.env.MIDTRANS_SERVER_KEY) {
  throw new Error('MIDTRANS_SERVER_KEY wajib diisi jika PAYMENT_PROVIDER=midtrans');
}
const xenditSecretKey = process.env.XENDIT_SECRET_KEY || '';
const xenditWebhookToken = process.env.XENDIT_WEBHOOK_TOKEN || '';
if (provider === 'xendit') {
  if (!xenditSecretKey) throw new Error('XENDIT_SECRET_KEY wajib diisi jika PAYMENT_PROVIDER=xendit');
  if (!/^xnd_(development|production)_/.test(xenditSecretKey)) {
    throw new Error('XENDIT_SECRET_KEY tidak valid — gunakan Secret Key (diawali xnd_development_ atau xnd_production_)');
  }
  if (!xenditWebhookToken) {
    throw new Error('XENDIT_WEBHOOK_TOKEN wajib diisi jika PAYMENT_PROVIDER=xendit (Dashboard Xendit → Settings → Webhooks)');
  }
  if (nodeEnv === 'production' && xenditSecretKey.startsWith('xnd_development_')) {
    console.warn('[env] INFO: Xendit memakai kunci TEST MODE — pembayaran tidak sungguhan.');
  }
}
if (nodeEnv === 'production' && provider === 'mock') {
  console.warn('[env] PERINGATAN: PAYMENT_PROVIDER=mock di production — pembayaran bisa disimulasikan!');
}

export const env = Object.freeze({
  nodeEnv,
  isProd: nodeEnv === 'production',
  port,
  jwtSecret,
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '8h',
  corsOrigins: (process.env.CORS_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean),
  publicBaseUrl: process.env.PUBLIC_BASE_URL || `http://localhost:${port}`,
  redisUrl: process.env.REDIS_URL || '',
  uploadDir: path.resolve(process.env.UPLOAD_DIR || 'uploads'),
  maxUploadMb: num('MAX_UPLOAD_MB', 25),
  fileRetentionDays: num('FILE_RETENTION_DAYS', 7),
  sofficePath: process.env.SOFFICE_PATH || '',
  webDir: process.env.WEB_DIR || '',
  payment: Object.freeze({
    provider,
    expiryMinutes: num('PAYMENT_EXPIRY_MINUTES', 15),
    midtransServerKey: process.env.MIDTRANS_SERVER_KEY || '',
    midtransIsProduction: process.env.MIDTRANS_IS_PRODUCTION === 'true',
    xenditSecretKey,
    xenditWebhookToken,
  }),
});
