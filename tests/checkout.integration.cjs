// From the backend root after installing project dependencies:
// npm install --no-save --package-lock=false mongodb-memory-server@10.4.3 nock@13.5.6 proxyquire@2.1.3
// node --test tests/checkout.integration.cjs
// Isolated process only. No production DB, payment keys or outbound notifications.
const assert = require('node:assert/strict');
const test = require('node:test');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const nock = require('nock');
const request = require('supertest');
const express = require('express');
const proxyquire = require('proxyquire').noCallThru();
const id = () => new mongoose.Types.ObjectId();

test('Express meal endpoints with real Mongo transactions and simulated Razorpay HTTP', async t => {
  process.env.RAZORPAY_KEY_ID = 'rzp_test_localonly';
  process.env.RAZORPAY_KEY_SECRET = 'local-only';
  process.env.NO_PROXY = '*';
  const db = await MongoMemoryReplSet.create({replSet:{count:1,args:['--nounixsocket','--wiredTigerCacheSizeGB','0.25']}});
  t.after(async () => {
    nock.cleanAll(); nock.enableNetConnect();
    await mongoose.disconnect(); await db.stop();
  });
  await mongoose.connect(db.getUri());
  nock.disableNetConnect();
  nock.enableNetConnect('127.0.0.1');
  const Order = proxyquire('../models/orderSchema',{'./user':{},'./store':{}});
  require.cache[require.resolve('../models/orderSchema')]={loaded:true,exports:Order};
  const Payment = require('../models/payment');
  const Checkout = require('../models/mealCheckout');
  const Menu = require('../models/dailyMenu');
  const Promo = require('../models/promotion');
  const User = mongoose.model('FixtureUser',new mongoose.Schema({tokens:Number,addresses:[Object]}));
  const customer = await User.create({tokens:105});
  const noop = async () => {};
  const ref = {_id:id()};
  const lookup = {findOne: async()=>ref};
  const work = [];
  const receipt = proxyquire('../services/orderReceipt', {
    '@vercel/functions': {waitUntil:promise=>work.push(promise)}
  });
  let release;
  const blocked = new Promise(resolve=>{release=resolve;});
  const sent = {admin:0,customer:0};
  const mail = {
    async sendHomemadeFoodOrderNotification(to, details) {
      sent.admin++;
      if (sent.admin === 1) {
        await blocked;
        throw Error('simulated SMTP outage');
      }
    },
    async sendHomemadeFoodOrderStatusUpdate() { sent.customer++; }
  };
  const handler = proxyquire('../controllers/dailyMenuController',{
    '../utils/asyncHandler': proxyquire('../utils/asyncHandler',{'./logger':{error:noop}}), '../utils/appError':proxyquire('../utils/appError',{'./logger':{warn:noop,error:noop}}),
    '../models/store':lookup, '../models/menuItems':lookup, '../models/deliveryBoy':lookup,
    '../models/dailyDeliverySchema':{find:()=>({lean:async()=>[]})},
    '../services/deliveryRouting':{routeOrder:async()=>({area:'Test',assignedTo:ref._id})},
    '../models/user':User, '../models/homemadeFood':require('../models/homemadeFood'), '../utils/apiFeatures':{},
    '../utils/orderNormalizer':require('../utils/orderNormalizer'), '../utils/firebase':{emitToAdmin:noop,emitToUser:noop,sendUserPushNotification:noop,sendAdminPushNotification:noop},
    '../services/notificationService':{createNotification:noop},
    '../utils/emailService':mail, '../services/orderReceipt':receipt
  });
  const router = proxyquire('../routes/homemadeFoodRoutes',{
    '../controllers/dailyMenuController':handler,
    '../controllers/subscriptionPlanController':new Proxy({},{get:()=>noop}),
    '../middleware/authMiddleware':{protect:(req,res,next)=>{req.user=customer;next();},restrictTo:()=> (req,res,next)=>next(),isLoggedIn:async(req,res,next)=>{
      req.user=await User.findById(customer._id); next();
    }}
  });
  const app = express().use(express.json()).use('/homemade',router);
  app.use((e,req,res,next)=>res.status(e.statusCode || 500).json({error:e.message || e.error?.description || String(e)}));
  const post = async (route,data,status=200)=>{
    const result = await request(app).post('/homemade/'+route).send(data);
    assert.equal(result.status,status,JSON.stringify(result.body));
    return result.body;
  };
  await Promise.all([Order,Payment,Checkout,Menu,Promo].map(m=>m.init()));
  const realDate = Date;
  global.Date = class extends realDate { constructor(...args){super(...(args.length?args:['2026-12-29T08:00:00Z']));} };
  t.after(()=>{global.Date=realDate;});
  const date = '2026-12-29';
  await t.test('parallel first requests preserve defaults and subsequent admin edits', async()=>{
    const reads=await Promise.all(Array.from({length:6},()=>request(app).get('/homemade/today')));
    assert.deepEqual(reads.map(r=>r.status),Array(6).fill(200));
    assert.equal(await Menu.countDocuments({date}),1);
    const first=await Menu.findOne({date}).lean();
    assert.equal(first.dayOfWeek,'Tuesday');
    assert.ok(first.weekdayMenu.lunchItems.includes('Chach'));
    assert.ok(!first.weekdayMenu.dinnerItems.includes('Chach'));
    await Menu.updateOne({date},{$set:{'weekdayMenu.lunchSabji':'Aloo Matar',
      'thalis.paneerSpecial.price':199,'thalis.paneerSpecial.isAvailable':true}});
    await request(app).get('/homemade/today').expect(200);
    assert.equal((await Menu.findOne({date})).weekdayMenu.lunchSabji,'Aloo Matar');
    await Promise.all(work);
  });
  await t.test('admin can create a future Sunday and save independently of public reads', async()=>{
    const patch = data=>request(app).patch('/homemade/update').send(data);
    await patch({date:'2027-02-30'}).expect(400);
    const saved=await patch({date:'2027-01-03',lunchSabji:'Lunch A',dinnerSabji:'Dinner B'}).expect(200);
    assert.equal(saved.body.data.dayOfWeek,'Sunday');
    assert.equal(saved.body.data.weekdayMenu.dinnerSabji,'Dinner B');
    const [edit,...reads]=await Promise.all([patch({date,lunchSabji:'Edited Lunch'}),
        ...Array.from({length:6},()=>request(app).get('/homemade/today'))]);
    assert.ok([edit,...reads].every(r=>r.status===200));
    assert.equal((await Menu.findOne({date})).weekdayMenu.lunchSabji,'Edited Lunch');
    assert.equal(await Menu.countDocuments({date}),1);
    await Menu.deleteOne({date:'2027-01-03'});
  });
  const todayMenu = await request(app).get('/homemade/today').expect(200);
  assert.equal(todayMenu.body.data.slots.lunch.deliveryTime,'11:30 AM–2:00 PM');
  assert.equal(todayMenu.body.data.slots.dinner.deliveryTime,'7:30–10:00 PM');
  const base = {idempotencyKey:'sample-checkout-online',customerName:'Fixture',customerEmail:'fixture@example.invalid',mobileNumber:'0000000000',
    addressLabel:'Work',customAddress:'Fixture, Test',area:'Test',slot:'Lunch',quantity:2,itemsTotal:308,deliveryCharge:30,
    expectedPaise:33800,lines:[{slot:'Lunch',thaliType:'regular',quantity:1,extraRotiCount:1},
    {slot:'Lunch',thaliType:'paneerSpecial',quantity:1}]};
  const gateway = nock('https://api.razorpay.com');
  gateway.post('/v1/orders',b=>b.amount===33800 && b.currency==='INR').reply(200,{id:'order_test1'});
  assert.equal((await post('prepare',{...base,deliveryCharge:0},409)).quote.deliveryCharge,30);
  const prepared=await post('prepare',base);
  assert.equal(prepared.amount,33800);
  assert.equal((await post('prepare',base)).recover,true);
  const finish={idempotencyKey:base.idempotencyKey,razorpayOrderId:prepared.order_id};
  const paid={id:'pay_test1',amount:33800,order_id:prepared.order_id,currency:'INR',status:'captured'};
  const reply = change=>gateway.get('/v1/orders/order_test1/payments').reply(200,{items:[{...paid,...change}]});
  await t.test('cancel only verified unpaid attempts',async()=>{
    const cancel={...finish,cancelUnpaid:true};
    reply({status:'authorized'}); await post('order',cancel,409);
    reply({}); await post('order',cancel,409);
    gateway.get('/v1/orders/order_test1/payments').reply(200,{});
    await post('order',cancel,409);
    reply({status:'failed'}); assert.equal((await post('order',cancel)).cancelled,true);
  });
  for (const change of [{status:'authorized'},{currency:'USD'},{amount:30800},{amount_refunded:1}]) {
    reply(change); await post('order',finish,409);
  }
  assert.equal(await Order.countDocuments(),0);
  const save=Order.prototype.save;
  Order.prototype.save=async function(){throw Error('simulated rollback');};
  reply({}); const failure=await post('order',finish,500);
  assert.equal(failure.error,'simulated rollback');
  Order.prototype.save=save;
  assert.equal(await Payment.countDocuments(),0);
  assert.equal((await Checkout.findOne()).capturedId,paid.id);
  reply({}); reply({});
  const race = await Promise.all([1,2].map(()=>request(app).post('/homemade/order').send(finish)
    .timeout({response:5000}))).finally(()=>release());
  assert.deepEqual(race.map(r=>r.status).sort(),[200,201]);
  assert.equal(race[0].body.data.orderId,race[1].body.data.orderId);
  const done = race[0].body;
  const replay=await post('order',finish);
  assert.equal(replay.data.orderId,done.data.orderId);
  await t.test('checkout finishes with SMTP blocked and only the failed recipient retries', async()=>{
    await Promise.all(work);
    assert.deepEqual(sent,{admin:1,customer:1});
    const id=done.data.orderId;
    const pending=(await Order.findById(id).select('+receiptMail')).receiptMail;
    assert.ok(pending.admin && !pending.customer);
    await receipt.deliver(Order,mail,id,new Date(+pending.due-1));
    assert.equal(sent.admin,1);
    await Promise.all([1,2,3].map(()=>receipt.deliver(Order,mail,id,pending.due)));
    assert.deepEqual(sent,{admin:2,customer:1});
    assert.equal((await Order.findById(id).select('+receiptMail')).receiptMail,undefined);
  });
  const order=await Order.findById(done.data.orderId);
  assert.equal(order.deliveryAddress.street,'Fixture, Test');
  assert.equal((await User.findById(customer._id)).addresses.length,1);
  const savedPlace=(await User.findById(customer._id)).addresses[0];
  assert.equal(savedPlace.phone,base.mobileNumber);
  assert.equal(savedPlace.label,'Work');
  assert.equal(order.paymentStatus,'paid');
  assert.equal(order.finalPrice,338);
  assert.equal(order.items.length,3);
  assert.equal((await Payment.findById(order.paymentId)).amount,338);
  const cod={...base,idempotencyKey:'sample-checkout-cod',useTokens:true,expectedPaise:32750};
  await post('order',cod,201); await post('order',cod);
  assert.equal((await User.findById(customer._id)).tokens,0);
  await Promo.create({code:'OFF20',name:'Test',type:'fixed',discountValue:20,createdBy:customer._id,
    validFrom:new realDate('2025-01-01'),validUntil:new realDate('2099-01-01')});
  await post('order',{...base,idempotencyKey:'sample-checkout-promo',promoCode:'OFF20',expectedPaise:31800},201);
  assert.equal((await Promo.findOne()).usedCount,1);
  assert.equal(await Order.countDocuments(),3);
  assert.equal(await Payment.countDocuments(),1);
  assert.equal((await Menu.findOne()).stats.revenue,983.5);
  // A gateway order must not be created for invalid or already-completed carts.
  assert.equal((await post('prepare',base)).completed,true);
  await Promise.all(work);
  assert.deepEqual(sent,{admin:4,customer:3});
  await t.test('expired claims recover and cancelled orders do not send stale mail',async()=>{
    const id=done.data.orderId;
    const at=new Date();
    const job={due:at,attempts:1,admin:true,customer:false};
    await Order.updateOne({_id:id},{$set:{receiptMail:job}});
    await receipt.deliver(Order,mail,undefined,at);
    assert.deepEqual(sent,{admin:5,customer:3});
    await Order.updateOne({_id:id},{$set:{receiptMail:job,status:'Cancelled'}});
    await receipt.deliver(Order,mail,id,at);
    assert.deepEqual(sent,{admin:5,customer:3});
    assert.equal((await Order.findById(id).select('+receiptMail')).receiptMail,undefined);
    await Order.updateOne({_id:id},{$set:{status:'Confirmed'}});
  });
  assert.ok(nock.isDone());
  const get = async route=>{
    const res = await request(app).get('/homemade/'+route);
    assert.equal(res.status,200,JSON.stringify(res.body));
    return res.body;
  };
  const promo = await Order.findOne({promoCode:'OFF20'});
  assert.equal(promo.couponDiscount,20);
  const list = await get('orders?search=off20&area=Test');
  assert.equal(list.pagination.total,1);
  assert.equal(list.data[0].couponDiscount,20);
  assert.equal(list.data[0].itemsSubtotal,308);
  const detail = (await get('orders/'+promo.id)).data;
  assert.equal(detail.promoCode,'OFF20');
  assert.equal(detail.total,318);
  const token = (await get('orders/'+(await Order.findOne({tokensUsed:105})).id)).data;
  assert.equal(token.tokenDiscount,10.5);
  assert.equal(token.couponDiscount,0);
  const {HomemadeFoodOrder} = require('../models/homemadeFood');
  await HomemadeFoodOrder.collection.insertOne({createdAt:new Date(),status:'cancelled',finalAmount:90});
  assert.equal((await get('orders?limit=2&page=2')).data.length,2);
  await Order.updateMany({},{status:'Delivered'});
  await Order.updateOne({_id:promo._id},{$unset:{couponDiscount:1}});
  assert.equal((await get('orders/'+promo.id)).data.couponDiscount,20);
  global.Date = realDate;
  // Use BSON dates at both IST boundaries after restoring the test clock.
  await Order.collection.updateMany({},{$set:{createdAt:new Date("2026-12-28T18:30:00Z")}});
  await Order.collection.updateOne({_id:promo._id},{$set:{createdAt:new Date("2026-12-29T18:29:59.999Z")}});
  const report=async()=> (await get('sales-report?startDate=2026-12-29&endDate=2026-12-29')).data;
  // The dashboard always reads today. Keep its clock on the fixture date.
  global.Date = class extends realDate {constructor(...args){super(...(args.length?args:['2026-12-29T08:00:00Z']));}};
  const dashboard = (await get('dashboard')).data;
  assert.equal(dashboard.stats.totalRevenue,983.5);
  assert.equal(dashboard.stats.lunchCount,6);
  global.Date = realDate;
  const before=await report();
  assert.equal(before.codes[0].discount,20);
  assert.equal(before.summary.net,983.5);
  assert.equal(before.summary.tokens,10.5);
  assert.equal(before.riders[0].expected,645.5);
  const handover = {riderId:String(promo.assignedTo),amount:318};
  await post('orders/'+promo.id+'/cash-handover',handover);
  await post('orders/'+promo.id+'/cash-handover',handover,409);
  assert.equal((await report()).riders[0].received,318);
  await Order.updateOne({_id:promo._id},{status:'Cancelled'});
  assert.equal((await report()).codes.length,0);
  const {bill} = require('../services/adminSales');
  assert.equal(bill({promoCode:'OLD'}).couponDiscount,null);
  assert.equal(bill({discount:30}).otherDiscount,30);
  assert.equal(bill({promoCode:'MIX',discount:30,tokensUsed:100}).couponDiscount,20);

  await t.test('offers, plate count, limits and fee discounts', async()=>{
    const controller=proxyquire('../controllers/promotionController',{
      '../models/orderSchema':Order,'../utils/asyncHandler':fn=>fn,'../utils/appError':Error,
      '../models/store':{findOne:()=>({select:async()=>ref})}
    });
    const offers=express().use(express.json()).get('/',controller.getActivePromotions)
      .post('/',controller.validatePromotion);
    const validate=async quantity=>(await request(offers).post('/').send({
      code:' thali30 ',quantity,orderAmount:399,slot:'Dinner'
    }).expect(200)).body;
    const coupon=await Promo.create({code:'THALI30',name:'Three',type:'fixed',discountValue:30,
      maxUses:1,createdBy:customer._id,validFrom:new Date('2025-01-01'),validUntil:new Date('2099-01-01')});
    assert.equal((await validate(2)).valid,false);
    assert.equal((await validate(3)).data.discount,30);
    const listed=async()=> (await request(offers).get('/').expect(200)).body.data.some(p=>p.code==='THALI30');
    assert.equal(await listed(),true);
    await coupon.apply(null,promo._id,399,30);
    assert.equal(await listed(),false);
    coupon.maxUses=5;
    assert.equal(coupon.isValid(customer._id,399).valid,true);
    coupon.type='free_delivery';
    assert.equal(coupon.calculateDiscount(399,30),30);
    assert.equal(coupon.calculateDiscount(399,0),0);
    coupon.type='percentage';coupon.discountValue=150;
    assert.equal(coupon.calculateDiscount(99),99);
  });
});
