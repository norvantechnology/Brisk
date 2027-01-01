import http from 'http';
import app from './app';
import { env } from './config/env';
import { connectDatabase, prisma } from './config/database';
import { logger } from './utils/logger';
import { ensureUploadRoot } from './modules/uploads/storage/local.storage';
import { initSocketServer } from './sockets/socket-server';
import { startDocumentExpiryReminderScheduler } from './services/document-expiry-reminder.service';
import { startContentScheduler } from './modules/admin/admin-website/content-scheduler.service';
import { startPlatformSettingsSync } from './modules/settings/platform-settings.service';
import { seedAdmin } from './database/seeders/admin.seed';
import { seedAdminRbac } from './modules/admin/admin-system-users/admin-rbac.seed';
import { seedPropertyModule } from './database/seeders/property.seed';
import { seedPropertySuppliers } from './database/seeders/property-suppliers.seed';
import 'dotenv/config';

const startServer = async () => {
  await connectDatabase();
  try {
    await seedAdmin(prisma);
  } catch (err) {
    logger.warn('Initial admin seed check skipped/failed', { err });
  }
  try {
    await seedAdminRbac(prisma);
  } catch (err) {
    logger.warn('Initial admin RBAC seed check skipped/failed', { err });
  }
  try {
    await seedPropertyModule(prisma);
  } catch (err) {
    logger.warn('Initial property seed check skipped/failed', { err });
  }
  try {
    await seedPropertySuppliers(prisma);
  } catch (err) {
    logger.warn('Initial property suppliers seed check skipped/failed', { err });
  }
  try {
    const { syncAllSuppliersToUtilityProviders } = await import(
      './modules/property/property-supplier-sync.service'
    );
    await syncAllSuppliersToUtilityProviders(prisma, true);
    logger.info('Synced property listed suppliers with utility providers catalog.');
  } catch (err) {
    logger.warn('Initial property suppliers to utility providers sync check skipped/failed', { err });
  }
  await startPlatformSettingsSync();

  await ensureUploadRoot();
  logger.info(`Upload storage: ${env.UPLOAD_STORAGE} at ${env.UPLOAD_DIR}`);

  const httpServer = http.createServer(app);
  initSocketServer(httpServer);

  const server = httpServer.listen(env.PORT, () => {
    logger.info(
      `🚀 BRISK backend monolith running in [${env.NODE_ENV}] mode on http://localhost:${env.PORT}`
    );
    logger.info('Realtime: Socket.IO available at /socket.io');
    startDocumentExpiryReminderScheduler();
    startContentScheduler();
  });

  const shutdown = async (signal: string) => {
    logger.info(`Received ${signal}. Shutting down gracefully...`);

    server.close(async () => {
      logger.info('HTTP server closed.');

      try {
        await prisma.$disconnect();
        logger.info('Database connection closed.');
        process.exit(0);
      } catch (err) {
        logger.error('Error during database disconnection:', err);
        process.exit(1);
      }
    });

    setTimeout(() => {
      logger.error('Could not close connections in time, forcefully shutting down.');
      process.exit(1);
    }, 10000);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
};

startServer().catch((error) => {
  logger.error('Critical failure starting server:', error);
  process.exit(1);
});
