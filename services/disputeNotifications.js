const { Types } = require('mongoose');
const { waitUntil } = require('@vercel/functions');
const Notification = require('../models/notificationSchema');
const User = require('../models/user');
const firebase = require('../utils/firebase');

const titles = {
  dispute_created: 'New customer dispute',
  dispute_replied: 'Tommalu replied to your dispute',
  dispute_resolved: 'Your dispute was resolved',
};

// Keep complaint text, payment information and phone numbers off lock screens.
module.exports = async function notifyDispute(ticket, type) {
  try {
    const created = type === 'dispute_created';
    const audience = created ? {role:'admin'} : {_id:ticket.userId,role:'customer'};
    const users = await User.find({...audience,status:{$ne:'suspended'}})
      .select('_id notificationSettings.push').lean();
    const disputeId = String(ticket._id);
    const path = (created ? '/admin' : '/customer') + '/disputes/' + disputeId;
    const title = titles[type];
    const message = 'Open dispute #' + disputeId.slice(-6).toUpperCase() + ' for details.';
    const deliveries = [];
    const results = await Promise.allSettled(users.map(async user => {
      // A completed refund can be seen by concurrent status requests. Use one
      // stable inbox id per resolution, even if both requests return success.
      const _id = type === 'dispute_resolved' ? ticket._id : new Types.ObjectId();
      const id = String(_id), recipient = String(user._id);
      const url = path + '?notice=' + id;
      const notice = await Notification.create({_id,userId:user._id,type,title,message,
        relatedId:ticket._id,relatedModel:'Dispute',metadata:{disputeId,url}});
      const data = {type,disputeId,relatedId:disputeId,notificationId:id,url};
      deliveries.push(() => firebase.emitToUser(recipient,'new_notification',{
        ...data,id,title,message,read:false,createdAt:notice.createdAt.toISOString()
      }));
      if (user.notificationSettings?.push !== false)
        deliveries.push(() => firebase.sendUserPushNotification(recipient,title,message,data));
    }));
    if (results.some(r => r.status==='rejected' && r.reason?.code!==11000))
      console.warn('Dispute inbox delivery incomplete',type);
    if (deliveries.length) waitUntil(Promise.allSettled(deliveries.map(send=>Promise.resolve().then(send))));
  } catch {
    console.warn('Dispute alert unavailable', type);
  }
};
