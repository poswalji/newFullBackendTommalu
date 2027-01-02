// Run with node --test using mongodb-memory-server and nock, like checkout.integration.cjs.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const request = require('supertest');
const express = require('express');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const {MongoMemoryReplSet} = require('mongodb-memory-server');
const nock = require('nock');
const id = () => new mongoose.Types.ObjectId();

test('admin dispute refunds with real Mongo transactions and intercepted Razorpay HTTP',async t => {
  process.env.JWT_SECRET = randomUUID();
  process.env.RAZORPAY_KEY_ID = 'rzp_test_fixture';
  process.env.RAZORPAY_KEY_SECRET = randomUUID();
  process.env.NO_PROXY = '*';
  const db = await MongoMemoryReplSet.create({replSet:{count:1,args:['--nounixsocket','--wiredTigerCacheSizeGB','0.25']}});
  t.after(async () => {
    nock.cleanAll(); nock.enableNetConnect();
    await mongoose.disconnect(); await db.stop();
  });
  await mongoose.connect(db.getUri());
  nock.disableNetConnect();
  nock.enableNetConnect('127.0.0.1');
  const fb=require('../utils/firebase');
  fb.emitToUser=fb.sendUserPushNotification=async()=>{};
  const notices=id=>require('../models/notificationSchema').countDocuments({type:'dispute_resolved',relatedId:id});
  const app = express();
  app.use(express.json());
  app.use('/admin',require('../routes/adminRoutes'));
  app.use('/payments',require('../routes/paymentRoutes'));
  app.use((e,req,res,next) => res.status(e.statusCode || 500).send({message:e.message}));
  const Order = require('../models/orderSchema');
  const Payment = require('../models/payment');
  const Dispute = require('../models/dispute');
  const Checkout = require('../models/mealCheckout');
  const User = require('../models/user');
  const admin = id(), userId = id(), storeId = id();
  await User.collection.insertMany([{_id:admin,role:'admin',email:'admin@example.test'},{_id:userId,role:'customer',email:'customer@example.test'}]);
  const auth = actor => 'Bearer '+jwt.sign({id:String(actor)},process.env.JWT_SECRET,{expiresIn:600});
  const api = () => nock('https://api.razorpay.com');
  async function fixture(manual=false) {
    const orderId=id(), paymentId=id(), ticket=id(), tx='pay_'+id(), gateway='order_'+id();
    const base = {userId,storeId,paymentMethod:manual?'cash_on_delivery':'online'};
    await Order.collection.insertOne({...base,_id:orderId,status:'Delivered',paymentStatus:'paid',
      finalPrice:119,metadata:{isHomemade:true},...(!manual && {paymentId})});
    if (!manual) {
      await Payment.create({...base,_id:paymentId,orderId,amount:119,transactionId:tx,gatewayOrderId:gateway,
        paymentGateway:'razorpay',status:'completed',payoutStatus:'eligible'});
      await Checkout.create({_id:String(ticket),orderId,amount:11900,gatewayId:gateway,capturedId:tx,owner:String(userId)});
    }
    await Dispute.create({_id:ticket,orderId,userId,storeId,type:'order_issue',title:'Meal',description:'Missing food'});
    const path='/v1/payments/'+tx;
    return {orderId,paymentId,ticket,path,tx,
      post:(body,who=admin,op='resolve')=>request(app).post('/admin/disputes/'+ticket+'/'+op).set('Authorization',auth(who)).send(body),
      verify:(extra={})=>api().get(path).reply(200,{id:tx,order_id:gateway,amount:11900,status:'captured',amount_refunded:0,currency:'INR',...extra}),
      result:(status='processed',amount=2550)=>({id:'rfnd_'+ticket,payment_id:tx,amount,currency:'INR',status}),
    };
  }
  const partial = {action:'refund_partial',amount:25.50,notes:'Missing item',refundMode:'razorpay'};
  const check = {action:'refund_status'};
  await t.test('invalid amounts, stale UI, wrong actor and non-refund amounts fail before a transfer', async()=>{
    const f=await fixture();
    for(const amount of [undefined,null,0,-5,119,120,0.001,'1e2',' 1',{},true])
      await f.post({...partial,amount}).expect(400);
    await f.post({...partial,action:'refund_full'}).expect(400);
    await f.post({...partial,refundMode:undefined}).expect(400);
    await f.post({...partial,action:'other'}).expect(400);
    await f.post(partial,userId).expect(403);
    await request(app).post('/payments/'+f.paymentId+'/refund').set('Authorization',auth(admin)).send({amount:25}).expect(400);
    await f.post({action:'no_action',notes:'Already addressed'}).expect(200);
    assert.equal((await Payment.findById(f.paymentId)).refundAmount,0);
  });
  await t.test('partial requests send exact paise once, preserve paid balance and never cancel the order',async()=>{
    const f=await fixture();
    f.verify(); f.verify();
    let attempts=0;
    api().post(f.path+'/refund').reply(function(uri,body){
      attempts++;
      assert.equal(body.amount,2550);
      assert.equal(body.receipt,this.req.headers['x-refund-idempotency']);
      return [200,f.result()];
    });
    const results=await Promise.all([f.post(partial),f.post(partial)]);
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    assert.equal(attempts,1);
    const p=await Payment.findById(f.paymentId);
    assert.equal(p.refundAmount,25.5); assert.equal(p.refundType,'partial');
    assert.equal(p.status,'completed'); assert.equal(p.refundStatus,'completed');
    assert.equal(p.commissionAmount+p.storePayoutAmount,93.5);
    const o=await Order.findById(f.orderId);
    assert.equal(o.finalPrice,119); assert.equal(o.refundAmount,25.5);assert.equal(o.status,'Delivered');
    const d=await Dispute.findById(f.ticket);
    assert.equal(d.resolution.amount,25.5);assert.equal(d.status,'resolved');
    await f.post(partial).expect(409);
    await f.post({},admin,'escalate').expect(409);
  });
  await t.test('pending refund blocks duplicate, close and edits until provider confirmation',async()=>{
    const f=await fixture();f.verify();
    api().post(f.path+'/refund').reply(200,f.result('pending'));
    await f.post(partial).expect(202);
    await f.post(partial).expect(409);
    await f.post({notes:'Close'},admin,'close').expect(409);
    await f.post({action:'other',notes:'Already handled'}).expect(409);
    assert.equal((await Payment.findById(f.paymentId)).refundAmount,0);
    api().get(f.path+'/refunds/rfnd_'+f.ticket).reply(200,f.result());
    await f.post(check).expect(200);
    assert.equal((await Dispute.findById(f.ticket)).status,'resolved');
    assert.equal(await notices(f.ticket),1);
  });
  await t.test('lost response preserves original idempotency key and amount',async()=>{
    const f=await fixture();f.verify();
    let key;
    api().post(f.path+'/refund').reply(function(uri,body){key=body.receipt;return [503,{}];});
    api().get(f.path+'/refunds').query(true).twice().reply(200,{count:0,items:[]});
    await f.post(partial).expect(202);
    api().post(f.path+'/refund',{amount:2550,speed:'normal',receipt:key}).matchHeader('X-Refund-Idempotency',key).reply(200,f.result());
    await f.post({...check,amount:119}).expect(200);
    assert.equal((await Payment.findById(f.paymentId)).refundAmount,25.5);
  });
  await t.test('reconcile a lost response by receipt without issuing a second POST',async()=>{
    const f=await fixture();f.verify();
    let key;
    api().post(f.path+'/refund').reply(function(uri,body){key=body.receipt;return [503,{}];});
    api().get(f.path+'/refunds').query(true).reply(503,{});
    await f.post(partial).expect(202);
    api().get(f.path+'/refunds').query(true).reply(200,{count:1,items:[{...f.result(),receipt:key}]});
    await f.post(check).expect(200);
    assert.equal((await Payment.findById(f.paymentId)).refundAmount,25.5);
  });
  await t.test('failed payment leaves ticket actionable and full refunds use explicit total',async()=>{
    const f=await fixture();f.verify();
    api().post(f.path+'/refund').reply(200,f.result('failed'));
    const fail=await f.post(partial).expect(200);
    assert.equal(fail.body.data.refund.state,'failed');
    assert.equal((await Dispute.findById(f.ticket)).status,'open');
    assert.equal(await notices(f.ticket),0);
    assert.equal((await Payment.findById(f.paymentId)).refundAmount,0);
    f.verify();
    api().post(f.path+'/refund',body=>body.amount===11900).reply(200,f.result('processed',11900));
    await f.post({...partial,action:'refund_full',amount:119}).expect(200);
    assert.equal((await Order.findById(f.orderId)).paymentStatus,'refunded');
    assert.equal((await Payment.findById(f.paymentId)).status,'refunded');
  });
  await t.test('wrong amount or prior gateway refund cannot create a local success',async()=>{
    const f=await fixture();f.verify({amount_refunded:1});
    await f.post(partial).expect(409);
    f.verify();api().post(f.path+'/refund').reply(200,f.result('processed',11900));
    await f.post(partial).expect(202);
    assert.equal((await Payment.findById(f.paymentId)).refundAmount,0);
    assert.equal((await Dispute.findById(f.ticket)).status,'under_review');
  });
  await t.test('COD only records an acknowledged manual return, even without a Payment document',async()=>{
    const f=await fixture(true);
    const body={...partial,refundMode:'manual',amount:'12.34'};
    await f.post(body).expect(409);
    await f.post({...body,returned:true}).expect(200);
    assert.equal((await Order.findById(f.orderId)).refundAmount,12.34);
    assert.equal((await Dispute.findById(f.ticket)).resolution.amount,12.34);
    await f.post({...body,returned:true}).expect(409);
  });
});
