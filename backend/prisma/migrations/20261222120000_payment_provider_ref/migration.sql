-- Simpan ID transaksi di payment gateway (dipakai Xendit untuk cek status & membatalkan QRIS)
ALTER TABLE `payments` ADD COLUMN `providerRef` VARCHAR(64) NULL;

-- CreateIndex
CREATE INDEX `payments_providerRef_idx` ON `payments`(`providerRef`);
