import { env } from '../config/env.js';
import { ApiError } from '../utils/ApiError.js';
import { verifySignedSessionValue, extractTokenFromCookieHeader } from '../utils/tokens.js';
import { getUserBySessionToken } from '../services/auth.service.js';
import { logger } from '../utils/logger.js';

let ioInstance = null;
const RAW_TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/;

function tokenFromHandshake(handshake) {
  const cookieToken = extractTokenFromCookieHeader(handshake.headers?.cookie);
  if (cookieToken) return cookieToken;
  const authToken = handshake.auth?.token;
  if (typeof authToken === 'string' && authToken) {
    if (authToken.includes('.')) return verifySignedSessionValue(authToken);
    if (RAW_TOKEN_RE.test(authToken)) return authToken;
  }
  return null;
}

/**
 * Attach Socket.IO to the HTTP server. Connections are authenticated with the same
 * Better Auth session verifier as HTTP.
 *
 * Only the long-running server (`src/server.js`) calls this. Vercel Functions cannot
 * keep WebSocket connections alive, so on Vercel the notification REST endpoints remain
 * the transport and `emitToUser`/`emitToAdmins` become no-ops. `socket.io` is imported
 * lazily so serverless cold starts do not pay for it.
 */
export async function initSocket(httpServer) {
  if (env.IS_VERCEL) {
    logger.warn('Socket.IO is not supported on Vercel Functions; skipping socket server.');
    return null;
  }

  const { Server } = await import('socket.io');

  ioInstance = new Server(httpServer, {
    cors: { origin: env.CORS_ORIGINS, credentials: true, methods: ['GET', 'POST'] },
  });

  ioInstance.use(async (socket, next) => {
    try {
      const token = tokenFromHandshake(socket.handshake);
      if (!token) return next(new Error('unauthorized'));
      const { user, error } = await getUserBySessionToken(token);
      if (error || !user) {
        return next(new Error(error?.code === 'ACCOUNT_BLOCKED' ? 'account_blocked' : 'unauthorized'));
      }
      socket.data.user = { id: user.id, role: user.role, name: user.name };
      return next();
    } catch (err) {
      logger.warn({ err: err.message }, 'Socket authentication failed');
      return next(new Error('unauthorized'));
    }
  });

  ioInstance.on('connection', (socket) => {
    const user = socket.data.user;
    socket.join(`user:${user.id}`);
    if (user.role === 'admin') socket.join('admin');
    socket.emit('socket:ready', { userId: user.id, role: user.role });
  });

  return ioInstance;
}

export function getIO() {
  return ioInstance;
}

export function emitToUser(userId, event, payload) {
  if (ioInstance && userId) ioInstance.to(`user:${userId}`).emit(event, payload);
}

export function emitToAdmins(event, payload) {
  if (ioInstance) ioInstance.to('admin').emit(event, payload);
}

export { ApiError };
