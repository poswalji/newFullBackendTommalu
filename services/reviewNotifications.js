const { Types } = require('mongoose');
const { waitUntil } = require('@vercel/functions');
const Notification = require('../models/notificationSchema');
const User = require('../models/user');
const firebase = require('../utils/firebase');

// Commit the inbox entries before completing the request. Network delivery
// can finish after the response and must never undo a successful review.
module.exports = async function notifyReview(review, type) {
  try {
    const isReply = type === 'review_replied';
    const audience = isReply ? { _id: review.userId, role: 'customer' } : { role: 'admin' };
    const users = await User.find({ ...audience, status: { $ne: 'suspended' } })
      .select('_id notificationSettings.push').lean();
    if (!users.length) return;
    const reviewId = String(review._id);
    const page = isReply ? '/customer/reviews' : '/admin/reviews';
    const title = isReply ? 'Tommalu replied to your review' : 'New ' + review.storeRating + '-star review';
    const message = isReply ? 'Open your review to read the reply.' : 'View the rating and reply to the customer.';
    const notices = await Notification.insertMany(users.map(user => {
      const _id = new Types.ObjectId();
      const url = page + '?reviewId=' + reviewId + '&notice=' + _id;
      return { _id, userId: user._id, title, message, type, relatedId: review._id,
        relatedModel: 'Review', metadata: { reviewId, url } };
    }));
    const deliveries = notices.flatMap((notice, i) => {
      const id = String(notice._id);
      const recipient = String(notice.userId);
      const data = { type, relatedId: reviewId, reviewId, notificationId: id, url: notice.metadata.url };
      const jobs = [firebase.emitToUser(recipient, 'new_notification', {
        ...data, id, title, message, read: false, createdAt: notice.createdAt.toISOString()
      })];
      if (users[i].notificationSettings?.push !== false) {
        jobs.push(firebase.sendUserPushNotification(recipient, title, message, data));
      }
      return jobs;
    });
    waitUntil(Promise.allSettled(deliveries).then(results => {
      if (results.some(result => result.status === 'rejected')) console.warn('Review alert delivery incomplete', type);
    }));
  } catch (error) {
    console.warn('Unable to deliver review alert', type, error.message);
  }
};
