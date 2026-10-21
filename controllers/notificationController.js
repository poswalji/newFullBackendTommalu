// notificationController.js
const asyncHandler = require('../utils/asyncHandler');
const AppError = require('../utils/appError');
const notificationService = require('../services/notificationService');
const Notification = require('../models/notificationSchema');

// ✅ Get user notifications
exports.getNotifications = asyncHandler(async (req, res, next) => {
  const userId = req.user._id;
  const { limit = 20, skip = 0, unreadOnly = false } = req.query;

  const result = await notificationService.getUserNotifications(userId, {
    limit: parseInt(limit),
    skip: parseInt(skip),
    unreadOnly: unreadOnly === 'true'
  });

  res.status(200).json({
    success: true,
    data: result.notifications,
    total: result.total,
    unreadCount: result.unreadCount
  });
});

// ✅ Mark notification as read
exports.markAsRead = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const userId = req.user._id;

  const notification = await notificationService.markAsRead(id, userId);

  if (!notification) {
    return next(new AppError('Notification not found', 404));
  }

  res.status(200).json({
    success: true,
    message: 'Notification marked as read',
    data: notification
  });
});

// ✅ Mark all notifications as read
exports.markAllAsRead = asyncHandler(async (req, res, next) => {
  const userId = req.user._id;

  const result = await notificationService.markAllAsRead(userId);

  res.status(200).json({
    success: true,
    message: 'All notifications marked as read',
    data: {
      modifiedCount: result.modifiedCount
    }
  });
});

// ✅ Delete notification
exports.deleteNotification = asyncHandler(async (req, res, next) => {
  const { id } = req.params;
  const userId = req.user._id;

  const notification = await notificationService.deleteNotification(id, userId);

  if (!notification) {
    return next(new AppError('Notification not found', 404));
  }

  res.status(200).json({
    success: true,
    message: 'Notification deleted',
    data: notification
  });
});

// ✅ Delete all notifications
exports.deleteAllNotifications = asyncHandler(async (req, res, next) => {
  const userId = req.user._id;

  const result = await notificationService.deleteAllNotifications(userId);

  res.status(200).json({
    success: true,
    message: 'All notifications deleted',
    data: {
      deletedCount: result.deletedCount
    }
  });
});

// ✅ Get unread count
exports.getUnreadCount = asyncHandler(async (req, res, next) => {
  const userId = req.user._id;

  const unreadCount = await Notification.countDocuments({
    userId,
    read: false
  });

  res.status(200).json({
    success: true,
    data: {
      unreadCount
    }
  });
});

// ✅ Update FCM token (for push notifications)
exports.updateFCMToken = asyncHandler(async (req, res, next) => {
  const userId = req.user._id;
  const { fcmToken } = req.body;

  if (!fcmToken) {
    return next(new AppError('FCM token is required', 400));
  }

  const User = require('../models/user');
  const user = await User.findByIdAndUpdate(
    userId,
    {
      $addToSet: { fcmTokens: fcmToken },
      $set: { fcmToken: fcmToken }
    },
    { new: true }
  );

  if (!user) {
    return next(new AppError('User not found', 404));
  }

  if (user.fcmTokens && user.fcmTokens.length > 5) {
    await User.findByIdAndUpdate(userId, {
      $set: { fcmTokens: user.fcmTokens.slice(-5) }
    });
  }

  res.status(200).json({
    success: true,
    message: 'FCM token updated successfully',
    data: { _id: user._id, fcmToken: user.fcmToken, fcmTokensCount: user.fcmTokens?.length || 1 }
  });
});

// ✅ Test Push Notification (for currently logged in user / admin)
exports.testPushNotification = asyncHandler(async (req, res, next) => {
  const userId = req.user._id;
  const User = require('../models/user');
  const { sendUserPushNotification } = require('../utils/firebase');

  const user = await User.findById(userId);
  if (!user) {
    return next(new AppError('User not found', 404));
  }

  const allTokens = [
    ...(Array.isArray(user.fcmTokens) ? user.fcmTokens : []),
    ...(user.fcmToken ? [user.fcmToken] : [])
  ].filter(Boolean);

  const uniqueTokens = [...new Set(allTokens)];

  if (uniqueTokens.length === 0) {
    return res.status(400).json({
      success: false,
      message: 'No FCM push tokens found for this account. Please allow notification permission in your browser first.',
      tokensCount: 0
    });
  }

  await sendUserPushNotification(
    user._id,
    '🔔 Test Push Notification - Tommalu',
    'Great news! Firebase Push Notifications are connected and working properly.',
    {
      type: 'test_notification',
      url: '/admin/orders',
      timestamp: String(Date.now())
    }
  );

  res.status(200).json({
    success: true,
    message: `Test push notification sent to ${uniqueTokens.length} registered device(s)!`,
    tokensCount: uniqueTokens.length
  });
});

// ✅ Get Notification & Push Subscriber Stats (for Admin)
exports.getNotificationStats = asyncHandler(async (req, res, next) => {
  const User = require('../models/user');
  const totalUsers = await User.countDocuments();
  const totalCustomers = await User.countDocuments({ role: 'customer' });
  const totalStoreOwners = await User.countDocuments({ role: 'storeOwner' });
  const usersWithPush = await User.countDocuments({
    $or: [
      { fcmTokens: { $exists: true, $not: { $size: 0 } } },
      { fcmToken: { $exists: true, $ne: null } }
    ]
  });

  res.status(200).json({
    success: true,
    data: {
      totalUsers,
      totalCustomers,
      totalStoreOwners,
      usersWithPush
    }
  });
});

// ✅ Admin Broadcast Push Notification (Swiggy / Zomato style customer engagement)
exports.broadcastNotification = asyncHandler(async (req, res, next) => {
  // Allow admin, superAdmin, or storeOwner
  if (!['admin', 'superAdmin', 'storeOwner'].includes(req.user.role)) {
    return next(new AppError('Only administrators or store managers can broadcast notifications', 403));
  }

  const { title, message, url = '/homemade', targetRole = 'customer' } = req.body;

  if (!title || !message) {
    return next(new AppError('Notification title and message are required', 400));
  }

  const User = require('../models/user');
  const { getAdmin, emitToRole, emitToAll } = require('../utils/firebase');

  // Find target audience for in-app inbox records
  const filter = {};
  if (targetRole === 'customer') {
    filter.role = { $in: ['customer', 'storeOwner'] };
  } else if (targetRole !== 'all') {
    filter.role = targetRole;
  }
  const users = await User.find(filter).select('_id email name role fcmTokens fcmToken');

  if (users.length === 0) {
    return res.status(200).json({
      success: true,
      message: 'No users found for the selected audience',
      data: { targetedUsers: 0, pushDelivered: 0 }
    });
  }

  // 1. Create In-App Notification records in MongoDB so it shows in user's Bell Icon list!
  const notificationDocs = users.map(u => ({
    userId: u._id,
    title,
    message,
    type: 'broadcast',
    metadata: {
      url: url || '/homemade',
      broadcastBy: req.user._id,
      broadcastByName: req.user.name || 'Tommalu Team'
    },
    read: false,
    createdAt: new Date()
  }));

  try {
    await Notification.insertMany(notificationDocs, { ordered: false });
  } catch (dbErr) {
    console.warn('Batch notification insert partial warning:', dbErr.message);
  }

  // 2. Realtime Database Event for Active Browsers (triggers live toast + bell badge)
  const rtdbPayload = {
    id: `promo-${Date.now()}`,
    orderId: `promo-${Date.now()}`,
    title,
    message,
    url: url || '/homemade',
    type: 'order_created',
    createdAt: new Date().toISOString()
  };

  try {
    emitToAll('new_notification', rtdbPayload);
    emitToAll('new_order', rtdbPayload);
  } catch (rtdbErr) {
    console.warn('Broadcast RTDB emit warning:', rtdbErr.message);
  }

  // 3. FCM Web Push Notification (Multicast to all subscriber devices)
  let allTokens = [];
  users.forEach(u => {
    if (Array.isArray(u.fcmTokens)) allTokens.push(...u.fcmTokens);
    if (u.fcmToken) allTokens.push(u.fcmToken);
  });

  // Always include all active subscribers so promo reaches every allowed device (including current admin/storeOwner)
  try {
    const allActiveUsers = await User.find({
      $or: [
        { fcmTokens: { $exists: true, $not: { $size: 0 } } },
        { fcmToken: { $exists: true, $ne: null } }
      ]
    }).select('_id email role fcmTokens fcmToken');

    allActiveUsers.forEach(u => {
      if (Array.isArray(u.fcmTokens)) allTokens.push(...u.fcmTokens);
      if (u.fcmToken) allTokens.push(u.fcmToken);
    });
  } catch (subErr) {
    console.warn('Active subscriber token collection warning:', subErr.message);
  }

  allTokens = [...new Set(allTokens.filter(Boolean))];

  let pushSuccessCount = 0;
  let pushFailureCount = 0;

  if (allTokens.length > 0) {
    try {
      const adminInst = getAdmin();
      const batchSize = 400; // FCM limit is 500 per multicast call
      for (let i = 0; i < allTokens.length; i += batchSize) {
        const batchTokens = allTokens.slice(i, i + batchSize);
        const fcmPayload = {
          notification: {
            title,
            body: message
          },
          data: {
            title,
            body: message,
            url: url || '/homemade',
            type: 'broadcast',
            timestamp: String(Date.now())
          },
          tokens: batchTokens
        };

        const response = await adminInst.messaging().sendEachForMulticast(fcmPayload);
        pushSuccessCount += response.successCount;
        pushFailureCount += response.failureCount;

        // Clean up invalid or expired tokens
        if (response.failureCount > 0) {
          const failedTokens = [];
          response.responses.forEach((resp, idx) => {
            if (!resp.success) {
              failedTokens.push(batchTokens[idx]);
            }
          });
          if (failedTokens.length > 0) {
            await User.updateMany(
              { fcmTokens: { $in: failedTokens } },
              { $pullAll: { fcmTokens: failedTokens } }
            );
          }
        }
      }
    } catch (fcmErr) {
      console.error('Broadcast FCM push error:', fcmErr.message);
    }
  }

  res.status(200).json({
    success: true,
    message: `Push notification dispatched! Sent to ${users.length} user bell inboxes & ${pushSuccessCount} mobile/desktop device(s).`,
    data: {
      targetedUsers: users.length,
      deviceTokensTargeted: allTokens.length,
      pushDelivered: pushSuccessCount,
      pushFailed: pushFailureCount
    }
  });
});


