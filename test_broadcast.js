require('dotenv').config();
const dns = require('dns');
dns.setServers(['8.8.8.8', '1.1.1.1']);
const mongoose = require('mongoose');

async function test() {
  await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 8000 });
  const User = require('./models/user');
  const Notification = require('./models/notificationSchema');
  const firebaseUtil = require('./utils/firebase');
  firebaseUtil.initializeFirebase();
  const admin = firebaseUtil.getAdmin();

  const usersWithTokens = await User.find({
    $or: [
      { fcmTokens: { $exists: true, $not: { $size: 0 } } },
      { fcmToken: { $exists: true, $ne: null } }
    ]
  }).select('_id email role fcmTokens fcmToken');

  console.log(`Found ${usersWithTokens.length} users with tokens:`);
  usersWithTokens.forEach(u => console.log(`- ${u.email} (${u.role}): tokens=${u.fcmTokens?.length || 0}`));

  let allTokens = [];
  usersWithTokens.forEach(u => {
    if (u.fcmTokens) allTokens.push(...u.fcmTokens);
    if (u.fcmToken) allTokens.push(u.fcmToken);
  });
  allTokens = [...new Set(allTokens.filter(Boolean))];

  console.log(`Total unique tokens: ${allTokens.length}`);

  // Test sending Swiggy/Zomato style payload
  const title = 'Are you hungry? 😋 Order Now at just ₹99!';
  const message = 'Ghar jaisa swadist khana ready hai! Order fresh homemade thali right now on Tommalu.';

  // 1. Insert test notification into DB for these users so it shows in Bell icon
  const docs = usersWithTokens.map(u => ({
    userId: u._id,
    title,
    message,
    type: 'broadcast',
    metadata: { url: '/homemade' },
    read: false,
    createdAt: new Date()
  }));
  await Notification.insertMany(docs);
  console.log(`✅ Inserted ${docs.length} notifications into MongoDB for user bell inboxes!`);

  // 2. Send FCM Multicast
  const fcmPayload = {
    notification: {
      title,
      body: message
    },
    data: {
      title,
      body: message,
      url: '/homemade',
      type: 'broadcast',
      timestamp: String(Date.now())
    },
    tokens: allTokens
  };

  const res = await admin.messaging().sendEachForMulticast(fcmPayload);
  console.log(`✅ FCM Result: Success=${res.successCount}, Failure=${res.failureCount}`);
  res.responses.forEach((r, i) => {
    if (r.success) {
      console.log(`   Token ${i} Success! MsgId: ${r.messageId}`);
    } else {
      console.log(`   Token ${i} Failed: ${r.error?.code}`);
    }
  });

  await mongoose.disconnect();
}

test().catch(console.error);
