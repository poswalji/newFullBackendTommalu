const test = require('node:test');
const assert = require('node:assert/strict');
const proxyquire = require('proxyquire').noCallThru();

test('only new admin orders request urgent audible web notifications', async () => {
  const sent = [];
  const fb = proxyquire('../utils/firebase', {
    '../models/user': { find: async () => [{fcmTokens:['fixture']}] }
  });
  fb.getAdmin = () => ({messaging: () => ({
    sendEachForMulticast: async message => {
      sent.push(message);
      return {successCount:1, failureCount:0,responses:[{success:true}]};
    }
  })});
  for (const type of ['new_order','payment_success','review_created']) {
    await fb.sendAdminPushNotification('Title','Body',{type, orderId:'abc',url:'/admin/orders'});
  }
  assert.equal(sent.length,3);
  const {webpush, data} = sent[0];
  assert.equal(webpush.headers.Urgency,'high');
  assert.equal(webpush.notification.silent,false);
  assert.ok(webpush.notification.vibrate.length);
  assert.ok(Number(data.alertSentAt)>0);
  assert.notEqual(webpush.notification.tag, sent[1].webpush.notification.tag);
  for(const msg of sent.slice(1)) assert.equal(msg.webpush.notification.vibrate,undefined);
});
