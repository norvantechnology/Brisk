import { PrismaClient } from '@prisma/client';
import { logger } from '../utils/logger';

const isProd = process.env.NODE_ENV === 'production';
const debugSql = process.env.DEBUG_SQL === '1' || process.env.DEBUG_SQL === 'true';

/** In production, skip per-query event logging (high overhead). Opt in with DEBUG_SQL=1. */
export const prisma = new PrismaClient({
  log: isProd && !debugSql
    ? [
        { emit: 'stdout', level: 'warn' },
        { emit: 'stdout', level: 'error' },
      ]
    : [
        { emit: 'event', level: 'query' },
        { emit: 'stdout', level: 'info' },
        { emit: 'stdout', level: 'warn' },
        { emit: 'stdout', level: 'error' },
      ],
});

if (!isProd || debugSql) {
  prisma.$on('query', (e) => {
    logger.debug(`Query: ${e.query} - Params: ${e.params} - Duration: ${e.duration}ms`);
  });
}

export const connectDatabase = async (): Promise<void> => {
  try {
    await prisma.$connect();
    logger.info('⚡ Connected to PostgreSQL database successfully via Prisma.');
  } catch (error) {
    logger.error('❌ Failed to connect to PostgreSQL database:', error);
    process.exit(1);
  }
};
