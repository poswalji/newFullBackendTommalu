// Run with the same isolated dependencies as checkout.integration.cjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const pq = require('proxyquire').noCallThru();
const {MongoMemoryReplSet} = require('mongodb-memory-server');
const id = () => new mongoose.Types.ObjectId();

async function call(fn, req={}) {
  const res={status(){return this},json(x){this.result=x}};
  await fn({query:{},...req},res,e=>{throw e});
  return res.result;
}

test('shift routes, parallel tiffin generation, assignment, delivery, cash and performance',async t=>{
  const db=await MongoMemoryReplSet.create({replSet:{count:1,args:['--nounixsocket','--wiredTigerCacheSizeGB','0.25']}});
  t.after(async()=>{await mongoose.disconnect();await db.stop()});
  await mongoose.connect(db.getUri());
  const User=mongoose.model('User',new mongoose.Schema({tokens:Number,unseenTokenRewards:Number,name:String}));
  const Order=pq('../models/orderSchema',{'./user':User,'./store':{}});
  require.cache[require.resolve('../models/orderSchema')]={loaded:true,exports:Order};
  const AppError=pq('../utils/appError',{'./logger':{warn:()=>{},error:()=>{}}});
  require.cache[require.resolve('../utils/appError')]={loaded:true,exports:AppError};
  const transition=pq('../services/deliveryStatus',{'../models/user':User});
  const common={'../utils/asyncHandler':fn=>fn};
  const orders=pq('../controllers/orderController',{...common,'../models/user':User,'../models/menuItems':{},
    '../models/store':{},'../models/cartSchema':{},'../services/notificationService':{},'../utils/emailService':{},
    './cartController':{},'../utils/storeUtils':{},'../services/deliveryStatus':transition});
  const dispatch=pq('../controllers/dispatchController',common);
  const {dayRange,routeTable}=require('../services/deliveryRouting');
  const {generateDailyTiffinDeliveries:generate}=require('../services/tiffinDeliveryService');
  const batch=require('../services/dispatchBatch');
  const Sub=require('../models/subscriptionSchema');
  const Stop=require('../models/dailyDeliverySchema');
  const Legacy=require('../models/homemadeFood').HomemadeFoodOrder;
  const Area=require('../models/area');
  const Rider=require('../models/deliveryBoy');
  const {period}=require('../services/subscriptionDates');
  const a={_id:id(),name:'A',phone:'0100000001',isActive:true};
  const b={_id:id(),name:'B',phone:'0100000002',isActive:true};
  await Rider.collection.insertMany([a,b]);
  await Area.create({name:'Achrol',lunchRider:a._id,dinnerRider:b._id});
  const address={street:'Fixture',city:'Achrol',pincode:'303002'};
  const resolve=await routeTable();
  assert.equal(resolve(address,'lunch').assignedTo.toString(),String(a._id));
  assert.equal(resolve({},'lunch').assignedTo,null);
  assert.equal(resolve(address,'any').assignedTo,null);
  assert.equal(dayRange('2026-12-29').$gte.toISOString(),'2026-12-28T18:30:00.000Z');
  assert.throws(()=>dayRange('2026-02-30'));
  const user=await User.create({tokens:0});
  const subs=await Sub.insertMany(Array.from({length:40},()=>({userId:id(),customerName:'Fixture',mobileNumber:'0000000000',
    deliveryAddress:address,planId:id(),planType:'both',duration:3,...period(3),status:'active'})));
  await Stop.init();
  let reads=0;
  mongoose.set('debug',(collection,method)=>{if(method.startsWith('find')) reads++});
  await Promise.all([generate(),generate(),generate()]);
  mongoose.set('debug',false);
  assert.ok(reads<=5,'batch reads: '+reads);
  assert.equal(await Stop.countDocuments(),80);
  assert.equal(await Stop.countDocuments({assignedTo:b._id,slot:'dinner'}),40);
  await Sub.updateOne({_id:subs[0]._id},{$set:{status:'paused'}});
  await generate();
  assert.equal(await Stop.countDocuments({status:'skipped'}),2);
  const stop=await Stop.findOne({status:'assigned',slot:'lunch'});
  const base={createdAt:new Date(),userId:user._id,paymentMethod:'cash_on_delivery',deliveryAddress:address};
  const o=id(),l=id();
  await Order.collection.insertOne({...base,_id:o,status:'Confirmed',metadata:{isHomemade:true},finalPrice:99});
  await Legacy.collection.insertOne({...base,_id:l,status:'confirmed',finalAmount:119});
  const rows=[{type:'daily',id:o},{type:'daily',sourceModel:'HomemadeFoodOrder',id:l},{type:'tiffin',id:stop._id}];
  assert.equal((await batch(rows,'assign',b)).conflicts,1);
  assert.ok(!(await Order.findById(o)).assignedTo);
  assert.equal((await batch(rows,'assign',b,true)).count,3);
  assert.equal(String((await Legacy.findById(l)).assignedTo),String(b._id));
  const rider={...b,id:String(b._id)};
  const deliver=(orderId,deliveryBoy=rider)=>call(orders.updateDeliveryOrderStatus,{deliveryBoy,params:{orderId},body:{status:'delivered'}});
  await assert.rejects(deliver(o,{id:a._id}),{statusCode:403});
  const results=await Promise.allSettled([deliver(o),deliver(o)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal((await User.findById(user._id)).tokens,50);
  await deliver(l);
  await deliver(stop._id);
  await assert.rejects(batch(rows,'unassign'),{statusCode:409});
  const dashboard=()=>call(orders.getDeliveryOrders,{deliveryBoy:rider});
  assert.equal((await dashboard()).financials.cashCollected,218);
  await Order.updateOne({_id:o},{$set:{cashHandover:{received:true}}});
  assert.equal((await dashboard()).financials.cashCollected,119);
  const report=await call(dispatch.getRiderPerformance);
  assert.equal(report.data.find(x=>x.name==='B').performance.delivered,3);
  const unified=await call(dispatch.getUnifiedDispatch,{query:{slot:'dinner',limit:10}});
  assert.equal(unified.pagination.total,39);
  assert.equal(unified.data.length,10);
  assert.ok(unified.data.every(row=>row.timeSlot==='dinner'));
  await Sub.updateOne({_id:subs[0]._id},{$set:{status:'active',deliveryLogs:[
    {date:new Date(),status:'paused',deliverySlot:'lunch'}]}});
  await generate();
  assert.equal(await Stop.countDocuments({subscriptionId:subs[0]._id,status:'assigned',slot:'dinner'}),1);
  assert.equal(await Stop.countDocuments({subscriptionId:subs[0]._id,status:'skipped',slot:'lunch'}),1);
  await Sub.updateOne({_id:subs[0]._id},{$push:{pauseRequests:{date:new Date(),status:'approved'}}});
  await generate();
  assert.equal(await Stop.countDocuments({subscriptionId:subs[0]._id,status:'skipped'}),2);
  await Rider.updateOne({_id:b._id},{$set:{isActive:false}});
  assert.equal((await routeTable())(address,'dinner').assignedTo,null);
  await assert.rejects(batch(rows,'assign',b,true),/inactive/);
  const areas=await call(dispatch.getAllAreas);
  assert.equal(areas.data[0].statistics.totalDeliveries,80);
});
