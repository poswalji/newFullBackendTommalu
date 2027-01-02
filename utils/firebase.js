// firebase.js - Firebase Realtime Database setup for backend
const admin = require('firebase-admin');

let db = null;

// Initialize Firebase Admin SDK
exports.initializeFirebase = () => {
  try {
    // Check if Firebase is already initialized
    if (admin.apps.length > 0) {
      db = admin.database();
      return db;
    }

    // Initialize Firebase Admin with service account or default credentials
    // Option 1: Use service account key file (recommended for production)
    if (process.env.FIREBASE_SERVICE_ACCOUNT_KEY) {
      const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY);
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        databaseURL: process.env.FIREBASE_DATABASE_URL
      });
    }
    // Option 2: Use environment variables for individual fields
    else if (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
      admin.initializeApp({
        credential: admin.credential.cert({
          projectId: process.env.FIREBASE_PROJECT_ID,
          clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
          privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
        }),
        databaseURL: process.env.FIREBASE_DATABASE_URL
      });
    }
    // Option 3: Use default credentials (for Google Cloud environments)
    else {
      admin.initializeApp({
        credential: admin.credential.applicationDefault(),
        databaseURL: process.env.FIREBASE_DATABASE_URL
      });
    }

    db = admin.database();
    console.log('✅ Firebase Admin initialized successfully');
    return db;
  } catch (error) {
    console.error('❌ Firebase initialization error:', error);
    throw error;
  }
};

// Get Firebase Database instance
exports.getDB = () => {
  if (!db) {
    throw new Error('Firebase not initialized. Call initializeFirebase first.');
  }
  return db;
};

// Get Firebase Admin instance
exports.getAdmin = () => {
  if (!db) {
    throw new Error('Firebase not initialized. Call initializeFirebase first.');
  }
  return admin;
};

// Helper to safely strip undefined values that cause Firebase RTDB set() to fail
const sanitizeForFirebase = (val) => {
  if (val === undefined) return null;
  if (!val) return val;
  try {
    return JSON.parse(JSON.stringify(val));
  } catch (e) {
    return val;
  }
};

// Helper functions to write to Firebase Realtime Database
exports.emitToUser = (userId, event, data) => {
  try {
    const db = exports.getDB();
    const userRef = db.ref(`notifications/${userId}`);
    const notificationRef = userRef.push();
    return notificationRef.set({
      event,
      data: sanitizeForFirebase(data),
      timestamp: admin.database.ServerValue.TIMESTAMP,
      read: false
    }).catch(err=>console.warn('User event failed',err.message));
  } catch (error) {
    console.warn('Firebase emit failed for user:', error.message);
  }
};

exports.emitToStoreOwner = (storeOwnerId, event, data) => {
  try {
    const db = exports.getDB();
    const storeOwnerIdString = storeOwnerId?._id?.toString() || storeOwnerId?.toString() || storeOwnerId;
    const userRef = db.ref(`notifications/${storeOwnerIdString}`);
    const notificationRef = userRef.push();
    notificationRef.set({
      event,
      data: sanitizeForFirebase(data),
      timestamp: admin.database.ServerValue.TIMESTAMP,
      read: false
    });
  } catch (error) {
    console.warn('Firebase emit failed for store owner:', error.message);
  }
};

exports.emitToAdmin = (event, data) => {
  try {
    const db = exports.getDB();
    const adminRef = db.ref('notifications/role:admin');
    const notificationRef = adminRef.push();
    return notificationRef.set({
      event,
      data: sanitizeForFirebase(data),
      timestamp: admin.database.ServerValue.TIMESTAMP,
      read: false
    }).catch(err=>console.warn('Notification event failed',err.message));
  } catch (error) {
    console.warn('Firebase emit failed for admin:', error.message);
  }
};

exports.emitToRole = (role, event, data) => {
  try {
    const db = exports.getDB();
    const roleRef = db.ref(`notifications/role:${role}`);
    const notificationRef = roleRef.push();
    return notificationRef.set({
      event,
      data: sanitizeForFirebase(data),
      timestamp: admin.database.ServerValue.TIMESTAMP,
      read: false
    }).catch(err=>console.warn('Notification event failed',err.message));
  } catch (error) {
    console.warn('Firebase emit failed for role:', error.message);
  }
};

exports.emitToAll = (event, data) => {
  try {
    const db = exports.getDB();
    const allRef = db.ref('notifications/all');
    const notificationRef = allRef.push();
    notificationRef.set({
      event,
      data: sanitizeForFirebase(data),
      timestamp: admin.database.ServerValue.TIMESTAMP,
      read: false
    });
  } catch (error) {
    console.warn('Firebase emit failed for all:', error.message);
  }
};

// Helper to write notification directly to user's notification path
exports.writeNotification = (userId, notification) => {
  try {
    const db = exports.getDB();
    const userRef = db.ref(`notifications/${userId}`);
    const notificationRef = userRef.push();
    notificationRef.set({
      ...notification,
      timestamp: admin.database.ServerValue.TIMESTAMP
    });
    return notificationRef.key;
  } catch (error) {
    console.warn('Firebase write notification failed:', error.message);
    return null;
  }
};

// FCM Push Notifications for Admins
exports.sendAdminPushNotification = async (title, body, dataPayload = {}) => {
  try {
    const adminInst = exports.getAdmin();
    // 1. Fetch all admins from MongoDB who have FCM tokens
    const User = require('../models/user');
    // Include admin, superAdmin, supportAdmin roles
    const admins = await User.find({ 
      status:{$ne:'suspended'}, role: { $in: ['admin', 'superAdmin', 'supportAdmin'] },
      $or: [
        { fcmTokens: { $exists: true, $not: { $size: 0 } } },
        { fcmToken: { $exists: true, $ne: null } }
      ]
    });

    let tokens = [];
    admins.forEach(adminDoc => {
      if (adminDoc.fcmTokens && Array.isArray(adminDoc.fcmTokens)) {
        tokens.push(...adminDoc.fcmTokens);
      }
      if (adminDoc.fcmToken && typeof adminDoc.fcmToken === 'string') {
        tokens.push(adminDoc.fcmToken);
      }
    });

    // Remove duplicates
    tokens = [...new Set(tokens.filter(Boolean))];

    if (tokens.length === 0) {
      console.log('No admin FCM tokens found. Skipping push notification.');
      return;
    }

    // Convert all payload values to strings for FCM
    const stringifiedData = {};
    Object.keys(dataPayload || {}).forEach(k => {
      stringifiedData[k] = String(dataPayload[k] ?? '');
    });

    const incoming = stringifiedData.type === 'new_order' && !!stringifiedData.orderId;
    if (incoming) stringifiedData.alertSentAt = String(Date.now());
    const collapseTag = stringifiedData.orderId ? `order-${stringifiedData.orderId}` : (stringifiedData.type || 'tommalu-admin-alert');

    const message = {
      notification: {
        title: title,
        body: body,
      },
      data: stringifiedData,
      tokens: tokens,
      webpush: {
        ...(incoming ? { headers: { Urgency: 'high' } } : {}),
        notification: {
          title: title,
          body: body,
          icon: '/icons/icon-192x192.png',
          badge: '/icons/icon-192x192.png',
          tag: incoming ? 'admin-new-' + stringifiedData.orderId : collapseTag,
          renotify: false,
          ...(incoming ? {
            silent: false, requireInteraction: true, vibrate: [400, 150, 400, 150, 600]
          } : {})
        },
        fcmOptions: {
          link: new URL(stringifiedData.url || '/admin/orders','https://tommalu.com').href
        }
      },
      android: {
        notification: {
          tag: collapseTag,
          channelId: 'admin_orders',
          priority: 'high'
        }
      }
    };

    const response = await adminInst.messaging().sendEachForMulticast(message);
    console.log(`[FCM] Push Notification sent. Success: ${response.successCount}, Failed: ${response.failureCount}`);

    // Cleanup invalid tokens (Phase 6 requirement)
    if (response.failureCount > 0) {
      const failedTokens = [];
      response.responses.forEach((resp, idx) => {
        if (['messaging/invalid-registration-token','messaging/registration-token-not-registered'].includes(resp.error?.code)) {
          failedTokens.push(tokens[idx]);
        }
      });
      if (failedTokens.length > 0) {
        await User.updateMany({fcmToken:{$in:failedTokens}},{$unset:{fcmToken:1}});
        // Remove these tokens from all users to clean up DB
        await User.updateMany(
          { fcmTokens: { $in: failedTokens } },
          { $pullAll: { fcmTokens: failedTokens } }
        );
        console.log(`[FCM] Cleaned up ${failedTokens.length} invalid tokens.`);
      }
    }
  } catch (error) {
    // We catch and just log because we NEVER want FCM failure to break order creation (Phase 1 Requirement)
    console.error('❌ FCM sendAdminPushNotification Error:', error.message);
  }
};

// FCM Push Notifications for Specific User (Customer)
exports.sendUserPushNotification = async (userId, title, body, dataPayload = {}) => {
  try {
    if (!userId) return;
    const adminInst = exports.getAdmin();
    const User = require('../models/user');
    const mongoose = require('mongoose');

    let userDoc = null;
    const userIdStr = userId?.toString();

    if (mongoose.isValidObjectId(userIdStr)) {
      userDoc = await User.findById(userIdStr);
    }

    if (!userDoc || userDoc.status==='suspended' || userDoc.role==='storeOwner') {
      return;
    }

    const userTokens = [
      ...(Array.isArray(userDoc.fcmTokens) ? userDoc.fcmTokens : []),
      ...(userDoc.fcmToken && typeof userDoc.fcmToken === 'string' ? [userDoc.fcmToken] : [])
    ].filter(Boolean);

    let tokens = [...new Set(userTokens)];
    if (tokens.length === 0) return;

    // Convert all payload values to strings for FCM
    const stringifiedData = {};
    Object.keys(dataPayload).forEach(k => {
      stringifiedData[k] = String(dataPayload[k]);
    });

    const collapseTag = stringifiedData.disputeId ? 'dispute-' + (stringifiedData.notificationId || stringifiedData.disputeId)
      : stringifiedData.reviewId ? 'review-' + stringifiedData.reviewId
      : stringifiedData.orderId ? `order-${stringifiedData.orderId}` : (stringifiedData.type || 'tommalu-user-alert');

    const message = {
      notification: {
        title: title,
        body: body,
      },
      data: stringifiedData,
      tokens: tokens,
      webpush: {
        notification: {
          title: title,
          body: body,
          icon: '/icons/icon-192x192.png',
          badge: '/icons/icon-192x192.png',
          tag: collapseTag,
          renotify: false
        },
        fcmOptions: {
          link: new URL(stringifiedData.url || '/customer/orders','https://tommalu.com').href
        }
      },
      android: {
        notification: {
          tag: collapseTag,
          channelId: 'customer_orders',
          priority: 'high'
        }
      }
    };

    const response = await adminInst.messaging().sendEachForMulticast(message);
    console.log('[FCM] Push accepted:',response.successCount,'failed:',response.failureCount);

    // Cleanup failed tokens
    if (response.failureCount > 0) {
      const failedTokens = [];
      response.responses.forEach((resp, idx) => {
        if (['messaging/invalid-registration-token','messaging/registration-token-not-registered'].includes(resp.error?.code)) {
          failedTokens.push(tokens[idx]);
        }
      });
      if (failedTokens.length > 0) {
        await User.updateMany({fcmToken:{$in:failedTokens}},{$unset:{fcmToken:1}});
        await User.updateOne(
          { _id: userDoc._id },
          { $pullAll: { fcmTokens: failedTokens } }
        );
        console.log(`[FCM] Cleaned up ${failedTokens.length} invalid user tokens.`);
      }
    }
    return response.successCount;
  } catch (error) {
    console.error('❌ FCM sendUserPushNotification Error:', error.message);
  }
};


