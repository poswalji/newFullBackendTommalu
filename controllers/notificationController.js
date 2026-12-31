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

  if (typeof fcmToken!=='string' || !fcmToken.trim()) {
    return next(new AppError('FCM token is required', 400));
  }

  const User = require('../models/user');
  // A shared phone should receive pushes only for its latest account.
  await User.updateMany({_id:{$ne:userId},fcmTokens:fcmToken},{$pull:{fcmTokens:fcmToken}});
  await User.updateMany({_id:{$ne:userId},fcmToken},{$unset:{fcmToken:1}});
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

  const accepted=await sendUserPushNotification(
    user._id,
    '🔔 Test Push Notification - Tommalu',
    'Great news! Firebase Push Notifications are connected and working properly.',
    {
      type: 'test_notification',
      url: req.user.role==='admin'?'/admin/orders':'/customer/orders',
      timestamp: String(Date.now())
    }
  );

  if (!accepted) return next(new AppError('Push service did not accept this test. Check device registration.',502));
  res.status(200).json({
    success: true,
    message: `Push service accepted the test for ${accepted} device(s).`,
    tokensCount: uniqueTokens.length
  });
});

// ✅ Get Notification & Push Subscriber Stats (for Admin)
exports.getNotificationStats = asyncHandler(async (req, res, next) => {
  const User = require('../models/user');
  if (!['admin','superAdmin'].includes(req.user.role)) return next(new AppError('Admin only',403));
  const active={status:{$ne:'suspended'},role:{$in:['customer','admin','superAdmin','delivery']}};
  const [totalUsers,totalCustomers,usersWithPush]=await Promise.all([
    User.countDocuments(active),User.countDocuments({...active,role:'customer'}),
    User.countDocuments({...active,role:'customer',$or:[{'fcmTokens.0':{$exists:true}},{fcmToken:{$type:'string',$ne:''}}]})
  ]);

  res.status(200).json({
    success: true,
    data: {
      totalUsers,
      totalCustomers,
      usersWithPush
    }
  });
});

// ✅ Admin Broadcast Push Notification (Swiggy / Zomato style customer engagement)
exports.broadcastNotification = asyncHandler(async (req, res, next) => {
  if (!['admin','superAdmin'].includes(req.user.role)) return next(new AppError('Admin only',403));

  const { title, message, url = '/homemade', targetRole = 'customer' } = req.body;

  if (!title || !message) {
    return next(new AppError('Notification title and message are required', 400));
  }

  const User = require('../models/user');
  const { getAdmin, emitToRole } = require('../utils/firebase');
  if (!['customer','all'].includes(targetRole) || typeof title!=='string' || typeof message!=='string' ||
      !title.trim() || !message.trim()) return next(new AppError('Check audience and message',400));
  const roles=targetRole==='all'?['customer','admin','superAdmin','delivery']:['customer'];
  const users=await User.find({role:{$in:roles},status:{$ne:'suspended'}}).select('_id fcmTokens fcmToken');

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

  await Notification.insertMany(notificationDocs);
  // 2. Realtime Database Event for Active Browsers (triggers live toast + bell badge)
  const rtdbPayload = {
    id: `promo-${Date.now()}`,

    title,
    message,
    url: url || '/homemade',
    type: 'broadcast',
    createdAt: new Date().toISOString()
  };

  try {
    await Promise.allSettled(roles.map(role=>emitToRole(role,'new_notification',rtdbPayload)));
  } catch (rtdbErr) {
    console.warn('Broadcast RTDB emit warning:', rtdbErr.message);
  }

  // 3. FCM Web Push Notification (Multicast to all subscriber devices)
  let allTokens = [];
  users.forEach(u => {
    if (Array.isArray(u.fcmTokens)) allTokens.push(...u.fcmTokens);
    if (u.fcmToken) allTokens.push(u.fcmToken);
  });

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
            if (['messaging/invalid-registration-token','messaging/registration-token-not-registered'].includes(resp.error?.code)) {
              failedTokens.push(batchTokens[idx]);
            }
          });
          if (failedTokens.length > 0) {
            await User.updateMany({fcmToken:{$in:failedTokens}},{$unset:{fcmToken:1}});
            await User.updateMany(
              { fcmTokens: { $in: failedTokens } },
              { $pullAll: { fcmTokens: failedTokens } }
            );
          }
        }
      }
    } catch (fcmErr) {
      pushFailureCount = allTokens.length - pushSuccessCount;
      console.error('Broadcast FCM push error:', fcmErr.message);
    }
  }

  res.status(200).json({
    success: true,
    message: `Inbox: ${users.length}. Push accepted: ${pushSuccessCount}. Failed: ${pushFailureCount}.`,
    data: {
      targetedUsers: users.length,
      deviceTokensTargeted: allTokens.length,
      pushDelivered: pushSuccessCount,
      pushFailed: pushFailureCount
    }
  });
});


