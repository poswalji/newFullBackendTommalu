const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('Order alerts use the saved state, amount and exact order link across channels', async () => {
  const saved = [], events = [], pushes = [];
  const modules = {
    '../models/notificationSchema': {create: async data => {
      saved.push(data);
      return {...data, populate:async()=>{}, _id:'alert', createdAt:new Date()};
    }},
    '../utils/firebase': {
      emitToUser: async (...args) => events.push(args),
      emitToAdmin: async () => {},
      sendUserPushNotification: async (...args) => pushes.push(args)
    },
    '../utils/logger': {info(){}}
  };
  const api = {};
  const src = fs.readFileSync(require.resolve('../services/notificationService'),'utf8');
  vm.runInNewContext('(function(exports,require){'+src+'\n})',{console}).call(api,api,k=>modules[k] || {});
  const order = {_id:'012345678912345678abc123', userId:'buyer', status:'Pending',
    items:[{itemName:'Regular Thali',quantity:2}],metadata:{mealType:'dinner'},finalPrice:198};
  assert.match(api.orderAlert(order).title,/awaiting confirmation/);
  assert.match(api.orderAlert({...order, status:'Confirmed'}).title,/Order confirmed/);
  assert.match(api.orderAlert({...order,finalPrice:0}).message,/₹0/);
  for (const status of ['Confirmed','Preparing','OutForDelivery','Delivered','Cancelled']) {
    await api.notifyCustomerOrderUpdate(order,status,{skipEmail:true});
    const [recipient,title,body,data] = pushes.at(-1);
    assert.equal(recipient, 'buyer');
    assert.equal(title, saved.at(-1).title);
    assert.match(title, /#ABC123/);
    assert.equal(body,'Dinner · 2 × Regular Thali · ₹198');
    assert.equal(body,events.at(-1)[2].message);
    assert.equal(data.url,'/customer/orders/'+order._id);
    assert.equal(saved.at(-1).metadata.url,data.url);
    assert.equal(data.status,status);
  }
  assert.equal(pushes.length,5);
  assert.equal(events.length,5);
  assert.equal(saved.length,5);
});
