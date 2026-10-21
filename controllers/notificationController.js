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
  const user = await User.findById(userId);
  if (!user) {
    return next(new AppError('User not found', 404));
  }

  user.fcmToken = fcmToken;
  if (!user.fcmTokens) user.fcmTokens = [];
  if (!user.fcmTokens.includes(fcmToken)) {
    user.fcmTokens.push(fcmToken);
    if (user.fcmTokens.length > 5) {
      user.fcmTokens = user.fcmTokens.slice(-5);
    }
  }
  await user.save({ validateBeforeSave: false });

  res.status(200).json({
    success: true,
    message: 'FCM token updated successfully',
    data: { _id: user._id, fcmToken: user.fcmToken, fcmTokensCount: user.fcmTokens.length }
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


