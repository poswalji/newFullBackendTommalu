// node --test tests/manualSubscription.integration.cjs with mongodb-memory-server-core and proxyquire
const test=require('node:test');
const assert=require('node:assert/strict');
const mongoose=require('mongoose');
const {MongoMemoryReplSet}=require('mongodb-memory-server-core');
const pq=require('proxyquire').noCallThru();
const Subscription=require('../models/subscriptionSchema');
const Plan=require('../models/subscriptionPlanSchema');
const Stop=require('../models/dailyDeliverySchema');
const Area=require('../models/area');
const {today,DAY}=require('../services/subscriptionDates');
const date=n=>new Date(today()+n*DAY).toISOString().slice(0,10);
const Rider=mongoose.model('TestRider',new mongoose.Schema({isActive:Boolean}));
const User=mongoose.model('TestCustomer',new mongoose.Schema({phone:String,role:String,name:String}));
const routing=pq('../services/deliveryRouting',{'../models/deliveryBoy':Rider});
const scheduler=pq('../services/tiffinDeliveryService',{'./deliveryRouting':routing});
const handler=pq('../controllers/subscriptionController',{
 '../models/user':User,'../models/subscriptionRequestSchema':{},'../models/referralSchema':{},
 '../models/referralCampaignSchema':{},'../models/rewardLedgerSchema':{},'../models/subscriptionPriceLogSchema':{},
 '../utils/asyncHandler':fn=>fn,'../services/notificationService':{},'./subscriptionCheckout':{},
 '../services/tiffinDeliveryService':scheduler,'../models/orderSchema':{findOne:()=>({sort:()=>({select:()=>({lean:async()=>null})})})}
});
test('manual subscriptions and real daily tiffin generation',async t=>{
 const db=await MongoMemoryReplSet.create({replSet:{count:1,args:['--nounixsocket','--wiredTigerCacheSizeGB','0.25']}});
 t.after(async()=>{await mongoose.disconnect();await db.stop()});
 await mongoose.connect(db.getUri());
 await Promise.all([Subscription.init(),Plan.init(),Stop.init(),Area.init()]);
 const rider=await Rider.create({isActive:true});
 await Area.create({name:'TEST',isActive:true,lunchRider:rider._id,dinnerRider:rider._id});
 const customer=await User.create({role:'customer',phone:'9000000000',name:'Example'});
 const plan=await Plan.create({planType:'both',duration:7,title:'Test Week',price:1000});
 const body={mobileNumber:'+91 90000 00000',customerName:'Example',deliveryAddress:{street:'Gate',area:'TEST'},
   channel:'call',quantity:2,planType:'both',duration:7,planId:String(plan._id),startDate:date(0),price:2000,
   paymentMethod:'cash',amountReceived:800,requestId:'manual-test-key-0001'};
 async function call(change={},method='createManualSubscription'){
   let value;
   await handler[method]({body:{...body,...change}},{status(){return this},set(){return this},json(v){value=v}});
   return value;
 }
 assert.equal((await call({},'manualOptions')).data.today,date(0));
 assert.equal((await call({},'manualCustomer')).data.name,'Example');
 for(const invalid of [{price:1999},{startDate:date(-1)},{amountReceived:2001},{quantity:0},{startDate:'2026-02-31'}])
   await assert.rejects(call(invalid));
 const result=await Promise.allSettled(Array.from({length:6},(_,i)=>call({requestId:'manual-test-key-000'+i})));
 const winner=result.findIndex(x=>x.status==='fulfilled');
 assert.equal(result.filter(x=>x.status==='fulfilled').length,1,JSON.stringify(result.map(x=>x.reason?.message)));
 assert.ok(result.filter(x=>x.reason).every(x=>x.reason.statusCode===409));
 assert.equal(result[winner].value.deliveryWarning,'');
 assert.equal((await call({requestId:'manual-test-key-000'+winner})).replayed,true);
 assert.equal(await Subscription.countDocuments(),1);
 const sub=await Subscription.findOne();
 assert.equal(String(sub.userId),String(customer._id));
 assert.equal(sub.paymentStatus,'partial');
 assert.equal(sub.endDate.toISOString().slice(0,10),date(6));
 assert.equal(await Stop.countDocuments({assignedTo:rider._id,quantity:2}),2);
 const custom={planId:null,planType:'lunch',agreedPrice:true,requestId:'manual-next-00001',paymentMethod:'pending',amountReceived:0};
 await assert.rejects(call({...custom,startDate:date(6)}),/Existing both/);
 await call({...custom,startDate:date(7)});
 await call({...custom,startDate:date(7),planType:'dinner',requestId:'manual-next-00002',amountReceived:2000,paymentMethod:'whatsapp_upi'});
 assert.equal(await Stop.countDocuments(),2);
 await scheduler.generateDailyTiffinDeliveries(date(7));
 assert.equal(await Stop.countDocuments({dateString:date(7)}),2);
 assert.equal(await Subscription.countDocuments({paymentStatus:'paid'}),1);
 assert.equal(await Subscription.countDocuments({paymentStatus:'pending'}),1);
});
