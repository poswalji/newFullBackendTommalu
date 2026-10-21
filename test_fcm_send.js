require('dotenv').config();
const dns = require('dns');
dns.setServers(['8.8.8.8', '1.1.1.1']);
const mongoose = require('mongoose');
const admin = require('firebase-admin');

async function testSend() {
  if (admin.apps.length === 0) {
    admin.initializeApp({
      credential: admin.credential.cert({
        projectId: process.env.FIREBASE_PROJECT_ID,
        clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
        privateKey: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
      }),
      databaseURL: process.env.FIREBASE_DATABASE_URL
    });
  }

  // Connect to DB directly using ip/options or standard uri
  const conn = await mongoose.connect(process.env.MONGO_URI, { serverSelectionTimeoutMS: 8000 });
  const User = require('./models/user');

  const usersWithTokens = await User.find({
    $or: [
      { fcmTokens: { $exists: true, $not: { $size: 0 } } },
      { fcmToken: { $exists: true, $ne: null } }
    ]
  }).select('name email role fcmTokens fcmToken');

  console.log(`Found ${usersWithTokens.length} users with FCM tokens in DB:`);
  usersWithTokens.forEach(u => {
    console.log(`- ${u.name} (${u.email}, ${u.role}): fcmTokens=${u.fcmTokens?.length || 0}, fcmToken=${u.fcmToken ? 'yes' : 'no'}`);
    if (u.fcmTokens && u.fcmTokens.length > 0) {
      console.log('   tokens sample:', u.fcmTokens.map(t => t.substring(0, 20) + '...'));
    }
  });

  const allTokens = [];
  usersWithTokens.forEach(u => {
    if (u.fcmTokens) allTokens.push(...u.fcmTokens);
    if (u.fcmToken && !allTokens.includes(u.fcmToken)) allTokens.push(u.fcmToken);
  });

  if (allTokens.length > 0) {
    console.log(`\nAttempting test push to ${allTokens.length} tokens...`);
    const payload = {
      notification: {
        title: '🔔 Test Notification from Tommalu',
        body: 'If you see this, push notifications are working perfectly!'
      },
      data: {
        test: 'true',
        timestamp: String(Date.now())
      },
      tokens: allTokens
    };

    const response = await admin.messaging().sendEachForMulticast(payload);
    console.log(`FCM Result: Success: ${response.successCount}, Failure: ${response.failureCount}`);
    response.responses.forEach((r, i) => {
      if (!r.success) {
        console.log(`Token ${i} failed:`, r.error?.code, r.error?.message);
      } else {
        console.log(`Token ${i} success! MessageId:`, r.messageId);
      }
    });
  } else {
    console.log('No tokens found in DB to test.');
  }

  process.exit(0);
}

testSend().catch(err => {
  console.error('Test error:', err);
  process.exit(1);
});
