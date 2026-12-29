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
  const handler = proxyquire('../controllers/dailyMenuController',{
    '../utils/asyncHandler': proxyquire('../utils/asyncHandler',{'./logger':{error:noop}}), '../utils/appError':proxyquire('../utils/appError',{'./logger':{warn:noop,error:noop}}),
    '../models/store':lookup, '../models/menuItems':lookup, '../models/deliveryBoy':lookup,
    '../models/user':User, '../models/homemadeFood':{}, '../utils/apiFeatures':{},
    '../utils/orderNormalizer':{}, '../utils/firebase':{emitToAdmin:noop,emitToUser:noop,sendUserPushNotification:noop,sendAdminPushNotification:noop},
    '../services/notificationService':{createNotification:noop},
    '../utils/emailService':{sendHomemadeFoodOrderNotification:noop,sendHomemadeFoodOrderStatusUpdate:noop}
  });
  const router = proxyquire('../routes/homemadeFoodRoutes',{
    '../controllers/dailyMenuController':handler,
    '../controllers/subscriptionPlanController':new Proxy({},{get:()=>noop}),
    '../middleware/authMiddleware':{protect:noop,restrictTo:()=>noop,isLoggedIn:async(req,res,next)=>{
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
  await Menu.create({date,dayOfWeek:'Tuesday',thalis:{paneerSpecial:{price:199,isAvailable:true}}});
  const base = {idempotencyKey:'sample-checkout-online',customerName:'Fixture',mobileNumber:'0000000000',
    customAddress:'Fixture',area:'Test',slot:'Lunch',quantity:2,itemsTotal:308,deliveryCharge:30,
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
  const race = await Promise.all([1,2].map(()=>request(app).post('/homemade/order').send(finish)));
  assert.deepEqual(race.map(r=>r.status).sort(),[200,201]);
  assert.equal(race[0].body.data.orderId,race[1].body.data.orderId);
  const done = race[0].body;
  const replay=await post('order',finish);
  assert.equal(replay.data.orderId,done.data.orderId);
  const order=await Order.findById(done.data.orderId);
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
  assert.ok(nock.isDone());
});
