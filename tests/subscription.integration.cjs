// Same isolated dependencies as checkout.integration.cjs. Run with node --test.
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const express = require('express');
const request = require('supertest');
const proxyquire = require('proxyquire').noCallThru();
const { MongoMemoryReplSet } = require('mongodb-memory-server');
const { DAY, today, period } = require('../services/subscriptionDates');

test('calendar durations include exactly the purchased service days', () => {
    for (const n of [3,7,15,30]) {
        const dates = period(n, null, '2028-02-27');
        assert.equal(+dates.endDate - dates.startDate + 1, n * DAY);
    }
    assert.equal(+period(3,'2020-01-01').startDate,today());
});

test('renewal, token accounting, captured payments, approval and pause', async t => {
    const db = await MongoMemoryReplSet.create({replSet:{count:1,args:['--nounixsocket','--wiredTigerCacheSizeGB','0.25']}});
    t.after(async()=>{ await mongoose.disconnect(); await db.stop(); });
    await mongoose.connect(db.getUri());
    const User = mongoose.model('CustomerFixture',new mongoose.Schema({tokens:Number}));
    const Plan = require('../models/subscriptionPlanSchema');
    const Stop=require('../models/dailyDeliverySchema');
    await Stop.init();
    const Sub = require('../models/subscriptionSchema');
    const Ledger = require('../models/rewardLedgerSchema');
    const Checkout = require('../models/mealCheckout');
    const Referral = require('../models/referralSchema');
    await Promise.all([Sub,Plan,Ledger,Checkout,Referral].map(m=>m.init()));
    const user = await User.create({tokens:110});
    const plan = await Plan.create({title:'Both weekly',duration:7,price:980,planType:'both'});
    const address = {street:'Fixture',city:'Achrol',pincode:'303002'};
    const parent = await Sub.create({userId:user._id,customerName:'Fixture',mobileNumber:'0000000000',
        deliveryAddress:address,planId:plan._id,planType:'both',duration:3,...period(3),status:'active'});
    const noop = async()=>{};
    const AppError = proxyquire('../utils/appError',{'./logger':{warn:noop,error:noop}});
    let captured = false;
    const orders = {create: async args=>{assert.equal(args.amount,96900);return {id:'gateway'};},
        fetchPayments: async()=>({items:[{id:'payment',order_id:'gateway',currency:'INR',amount:96900,
            status:captured ? 'captured' : 'authorized'}]})};
    const common = {'../models/user':User,'../utils/appError':AppError};
    const service = proxyquire('../controllers/subscriptionCheckout',{...common,
        './razorpayController':{getRazorpayClient:()=>({orders})}});
    const controller = proxyquire('../controllers/subscriptionController',{...common,
        './subscriptionCheckout':service,'../models/dailyDeliverySchema':Stop,'../models/subscriptionRequestSchema':{},
        '../models/subscriptionPriceLogSchema':{},'../services/notificationService':{createNotification:noop},
        '../utils/asyncHandler':proxyquire('../utils/asyncHandler',{'./logger':{error:noop}})});
    const routes = proxyquire('../routes/subscriptionRoutes',{'../controllers/subscriptionController':controller,
        '../middleware/authMiddleware':{protect:async(req,res,next)=>{req.user=await User.findById(user._id);next();},
        restrictTo:()=> (req,res,next)=>next()}});
    const app = express().use(express.json()).use(routes);
    app.use((err,req,res,next)=>res.status(err.statusCode||500).json({error:err.message}));
    const post = async(path,body,status=200)=>{
        const res=await request(app).post(path).send(body);
        assert.equal(res.status,status,JSON.stringify(res.body));
        return res.body;
    };
    const body={customerName:'Fixture',mobileNumber:'0000000000',deliveryAddress:address,
        quantity:1,planId:plan.id,duration:7,renewedFrom:parent.id,redeemTokens:true,
        idempotencyKey:'sample-subscription-test',expectedPaise:96900};
    await post('/request',{...body,expectedPaise:1},409);
    await post('/request',{...body,renewedFrom:new mongoose.Types.ObjectId()},409);
    const first=(await post('/request',body,201)).data;
    assert.equal(first.planType,'both');
    assert.equal(first.price,969);
    assert.equal(+new Date(first.startDate),+parent.endDate+1);
    assert.equal(+new Date(first.endDate),+parent.endDate+7*DAY);
    assert.equal((await post('/request',body)).data._id,first._id);
    assert.equal((await User.findById(user._id)).tokens,0);
    await post('/request',{...body,idempotencyKey:'different-key-for-test'},409);
    await post('/requests/'+first._id+'/reject',{reason:'fixture'});
    assert.equal((await User.findById(user._id)).tokens,110);
    assert.equal(await Ledger.countDocuments(),2);
    const online={...body,idempotencyKey:'second-subscription-test'};
    const prepared=await post('/prepare',online);
    const recovered = await post('/prepare',{...online,idempotencyKey:'another-renewal-test'});
    assert.equal(recovered.checkoutKey,online.idempotencyKey);
    const finish={idempotencyKey:online.idempotencyKey,razorpayOrderId:prepared.order_id};
    await post('/request',finish,409);
    await post('/request',{...finish,cancelUnpaid:true},409);
    captured=true;
    const paid=(await post('/request',finish,201)).data;
    assert.equal(paid.paymentStatus,'paid');
    assert.equal(paid.razorpayPaymentId,'payment');
    assert.equal((await post('/request',finish)).data._id,paid._id);
    assert.equal(await Ledger.countDocuments(),3);
    const approved=await request(app).patch('/'+paid._id+'/status').send({status:'active'});
    assert.equal(approved.status,200,JSON.stringify(approved.body));
    assert.equal((await Sub.findById(paid._id)).status,'active');
    await post('/'+parent.id+'/admin-pause',{date:new Date(today()).toISOString()});
    const shifted=await Sub.findById(paid._id);
    assert.equal(+shifted.startDate,+parent.endDate+1+DAY);
    assert.equal(+shifted.endDate-+shifted.startDate+1,7*DAY);

    const date=n=>new Date(today()+n*DAY).toISOString().slice(0,10);
    const leave='/'+parent.id+'/pause-request';
    await post(leave,{date:date(0)},400);
    await post(leave,{date:'2027-02-30'},400);
    await post(leave,{date:date(5)},400);
    await post('/'+parent.id+'/admin-pause',{date:date(0)},409);
    const attempts=await Promise.all([1,2].map(()=>request(app).post(leave).send({date:date(1)})));
    assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
    await post(leave,{date:date(2)},400);
    const key=leave+'/'+attempts.find(r=>r.status===200).body.data.pauseRequests.at(-1)._id;
    await Stop.create({subscriptionId:parent._id,date:new Date(date(1)),dateString:date(1),slot:'lunch',status:'assigned'});
    await post(key+'/approve',{});
    await post(key+'/reject',{},409);
    await post(key+'/approve',{},409);
    assert.equal((await Stop.findOne({subscriptionId:parent._id})).status,'skipped');
    assert.equal(+(await Sub.findById(paid._id)).startDate,+parent.endDate+1+2*DAY);
    await Stop.create({subscriptionId:parent._id,date:new Date(date(2)),dateString:date(2),slot:'lunch',status:'picked_up'});
    await post('/'+parent.id+'/admin-pause',{date:date(2)},409);
    await Stop.create({subscriptionId:parent._id,date:new Date(date(0)),dateString:date(0),slot:'dinner',status:'skipped'});
    const mine=await request(app).get('/my-subscriptions').expect(200);
    assert.equal(mine.body.data.find(p=>p._id===parent.id).todayDeliveries[0].status,'skipped');
    assert.ok(mine.body.data.every(p=>!p.razorpayPaymentId));
    await post('/request',{...body,cancelUnpaid:true,idempotencyKey:'missing-checkout-1234'},409);
});
