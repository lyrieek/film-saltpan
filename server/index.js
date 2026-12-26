import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Fastify from 'fastify';
import FastifyMultipart from '@fastify/multipart';
import FastifyVite from '@fastify/vite';
import { registerApiRoutes } from './routes.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '127.0.0.1';
const isDev = process.env.NODE_ENV !== 'production' && !process.argv.includes('--prod');

export async function createServer({ dev = isDev } = {}) {
  const fastify = Fastify({
    logger: {
      level: dev ? 'info' : 'warn',
    },
    bodyLimit: 64 * 1024 * 1024, // 64 MB max per chunk
  });

  // Stream raw binary chunks without buffering in RAM
  fastify.addContentTypeParser('application/octet-stream', (_req, payload, done) => {
    done(null, payload);
  });

  await fastify.register(FastifyMultipart, {
    limits: {
      fileSize: 20 * 1024 * 1024 * 1024, // 20 GB
      files: 1,
    },
  });

  await registerApiRoutes(fastify);

  await fastify.register(FastifyVite, {
    root: resolve(import.meta.dirname, '..'),
    dev,
    spa: true,
  });

  fastify.get('/', (_req, reply) => reply.html());

  await fastify.vite.ready();
  return fastify;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  createServer()
    .then(async (fastify) => {
      await fastify.listen({ port: PORT, host: HOST });
      console.log(`\n  Film Saltpan Studio running at http://${HOST}:${PORT} (${isDev ? 'dev' : 'prod'})\n`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
