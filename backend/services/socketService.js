const socketIo = require('socket.io');
const jwt = require('jsonwebtoken');
const Notification = require('../models/Notification');

function parseCookieHeader(cookieHeader = '') {
    const cookies = {};
    cookieHeader.split(';').forEach((part) => {
        const idx = part.indexOf('=');
        if (idx === -1) return;
        const key = part.slice(0, idx).trim();
        const val = part.slice(idx + 1).trim();
        if (key) cookies[key] = decodeURIComponent(val);
    });
    return cookies;
}

function getAllowedOrigins() {
    return [
        process.env.FRONTEND_URL,
        'http://localhost:3001',
        'http://127.0.0.1:3001',
        'http://98.94.47.135',
        'http://98.94.47.135:3001',
    ].filter(Boolean);
}

class SocketService {
    constructor() {
        this.io = null;
        this.userSockets = new Map();
    }

    init(server) {
        const allowedOrigins = getAllowedOrigins();

        this.io = socketIo(server, {
            cors: {
                origin: (origin, callback) => {
                    if (!origin || allowedOrigins.includes(origin)) {
                        return callback(null, true);
                    }
                    return callback(new Error('Not allowed by CORS'));
                },
                methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
                credentials: true,
            },
        });

        // Authenticate every Socket.IO connection via the HTTP-only access_token cookie
        this.io.use((socket, next) => {
            try {
                const cookies = parseCookieHeader(socket.handshake.headers.cookie || '');
                const authHeader = socket.handshake.headers.authorization || '';
                const token =
                    cookies.access_token ||
                    (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null);

                if (!token) {
                    return next(new Error('Unauthorized: missing token'));
                }

                const payload = jwt.verify(token, process.env.JWT_SECRET);
                socket.userId = String(payload.userId);
                socket.userRole = payload.role;
                return next();
            } catch {
                return next(new Error('Unauthorized: invalid or expired token'));
            }
        });

        this.io.on('connection', (socket) => {
            const userId = socket.userId;

            if (userId) {
                if (!this.userSockets.has(userId)) {
                    this.userSockets.set(userId, new Set());
                }
                this.userSockets.get(userId).add(socket.id);
            }

            socket.on('disconnect', () => {
                if (userId && this.userSockets.has(userId)) {
                    this.userSockets.get(userId).delete(socket.id);
                    if (this.userSockets.get(userId).size === 0) {
                        this.userSockets.delete(userId);
                    }
                }
            });
        });
    }

    sendToUser(userId, eventName, data) {
        if (this.io && this.userSockets.has(userId.toString())) {
            const socketIds = this.userSockets.get(userId.toString());
            socketIds.forEach((socketId) => {
                this.io.to(socketId).emit(eventName, data);
            });
        }
    }

    async sendNotification({ userId, title, message, type = 'system', link = '' }) {
        try {
            const newNotif = await Notification.create({
                user: userId,
                title,
                message,
                type,
                link,
                isRead: false,
            });

            this.sendToUser(userId, 'new_notification', newNotif);
            return newNotif;
        } catch (error) {
            console.error('[SocketService] Error creating notification:', error);
        }
    }

    async notifyAdmins({ title, message, type = 'system', link = '' }) {
        try {
            const User = require('../models/User');
            const admins = await User.find({ role: 'admin' }).select('_id');

            await Promise.all(
                admins.map((admin) =>
                    this.sendNotification({
                        userId: admin._id,
                        title,
                        message,
                        type,
                        link,
                    })
                )
            );
        } catch (error) {
            console.error('[SocketService] Error notifying admins:', error);
        }
    }

    async broadcastNotification({ title, message, type = 'system', link = '' }) {
        try {
            const User = require('../models/User');
            const users = await User.find({}).select('_id');
            if (!users.length) return;

            const docs = users.map((u) => ({
                user: u._id,
                title,
                message,
                type,
                link,
                isRead: false,
            }));

            // Persist first so emitted notifications include their real MongoDB _id
            const inserted = await Notification.insertMany(docs);
            inserted.forEach((notif) => {
                this.sendToUser(notif.user, 'new_notification', notif);
            });
        } catch (error) {
            console.error('[SocketService] Error broadcasting notification:', error);
        }
    }

    syncReadStatus(userId, notifId) {
        this.sendToUser(userId, 'sync_read_status', { notifId });
    }
}

module.exports = new SocketService();
