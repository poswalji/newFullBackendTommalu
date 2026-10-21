require('dotenv').config();
const admin = require('firebase-admin');

async function testFirebase() {
  try {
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

    console.log('Firebase App initialized successfully');
    console.log('Project ID:', admin.app().options.credential.projectId);

    // Get an access token to verify credentials
    const token = await admin.app().options.credential.getAccessToken();
    console.log('Access token obtained successfully. Expires in:', token.expires_in);

    // Fetch Firebase project metadata using Google API
    const https = require('https');
    const options = {
      hostname: 'firebase.googleapis.com',
      path: '/v1beta1/projects/tommalu-553e0',
      headers: {
        'Authorization': `Bearer ${token.access_token}`
      }
    };

    https.get(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        console.log('Firebase Project details status:', res.statusCode);
        console.log('Firebase Project details:', data);
      });
    });

  } catch (error) {
    console.error('Error testing Firebase:', error);
  }
}

testFirebase();
