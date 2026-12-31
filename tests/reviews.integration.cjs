// Run with the same isolated dependencies as checkout.integration.cjs.
const test=require('node:test');
const assert=require('node:assert/strict');
const mongoose=require('mongoose');
const {MongoMemoryReplSet}=require('mongodb-memory-server');
const pq=require('proxyquire').noCallThru();
const id=()=>new mongoose.Types.ObjectId();

test('reviews and customer order history on isolated MongoDB',async t=>{
  const db=await MongoMemoryReplSet.create({replSet:{count:1,args:['--nounixsocket','--wiredTigerCacheSizeGB','0.25']}});
  t.after(async()=>{await mongoose.disconnect();await db.stop();});
  await mongoose.connect(db.getUri());
  const User=mongoose.model('User',new mongoose.Schema({name:String}));
  const Store=require('../models/store');
  const Order=pq('../models/orderSchema',{'./user':User,'./store':Store});
  const Review=require('../models/review');
  const common={'../services/reviewNotifications':async()=>{},'../utils/asyncHandler':fn=>fn,'../models/orderSchema':Order,
    '../utils/appError':pq('../utils/appError',{'./logger':{warn(){},error(){}}})};
  const api=pq('../controllers/reviewController',common);
  const orders=pq('../controllers/orderController',{...common,'../models/user':User,'../models/menuItems':{},
    '../models/cartSchema':{},'../services/notificationService':{},'../utils/emailService':{},
    './cartController':{},'../utils/storeUtils':{}});
  await Review.init();
  const user=await User.create({name:'Fixture'});
  const store=await Store.create({storeName:'Kitchen'});
  const item=id(),orderId=String(id()),other=String(id());
  const base={storeId:store._id,userId:user._id,discount:20,deliveryCharge:30,finalPrice:109,
    paymentMethod:'cash_on_delivery',items:[{menuItemId:item,itemName:'Thali'}],status:'Delivered'};
  await Order.collection.insertMany([{...base,_id:new mongoose.Types.ObjectId(orderId),createdAt:new Date(1000)},
    {...base,_id:new mongoose.Types.ObjectId(other),status:'Pending',createdAt:new Date(2000)},
    {...base,_id:id(),userId:id()}]);
  const call=async(fn,params={})=>{
    const res={set(){return this},status(){return this},json(x){this.data=JSON.parse(JSON.stringify(x))}};
    await fn({user,query:{},...params},res,e=>{throw e});
    return res.data;
  };
  const mine=()=>call(api.getUserReviews,{query:{orderId}});
  const body={orderId,storeRating:4,storeComment:'Good',deliveryRating:3,
    itemRatings:[{menuItemId:String(item),itemName:'Wrong',rating:4}]};
  await t.test('history includes charges and sorts newest first without leaking identity on public tracking',async()=>{
    const history=await call(orders.getCustomerOrders);
    assert.equal(history.total,2);
    assert.equal(history.data[0].id,other);
    assert.equal(history.data[0].discount,20);
    const tracking=await call(orders.getOrderPublic,{params:{orderId}});
    assert.equal(tracking.data.deliveryCharge,30);
    assert.equal(tracking.data.userId,undefined);
  });
  await t.test('only delivered orders belonging to the signed-in customer qualify',async()=>{
    assert.equal((await mine()).eligible,true);
    assert.equal((await call(api.getUserReviews,{query:{orderId:other}})).eligible,false);
    await assert.rejects(call(api.createReview,{user:{_id:id()},body}),{statusCode:403});
    await assert.rejects(call(api.createReview,{body:{...body,orderId:other}}),{statusCode:400});
    await assert.rejects(call(api.createReview,{body:{...body,itemRatings:[{menuItemId:id(),rating:5}]}}),{statusCode:400});
  });
  await t.test('two simultaneous submissions create one review, editing preserves item and delivery scores',async()=>{
    const results=await Promise.allSettled([call(api.createReview,{body}),call(api.createReview,{body})]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.ok([400,409].includes(results.find(r=>r.status==='rejected').reason.statusCode));
    const review=(await mine()).data[0];
    assert.equal(review.orderId._id,orderId);
    const params={id:review._id};
    await call(api.updateReview,{params,body:{storeComment:'Updated',storeRating:5}});
    const updated=(await mine()).data[0];
    assert.equal(updated.storeComment,'Updated');
    assert.equal(updated.itemRatings[0].itemName,'Thali');
    assert.equal(updated.deliveryRating,3);
    await Promise.all([1,2].map(()=>call(api.markHelpful,{params})));
    await Promise.all([1,2].map(()=>call(api.reportReview,{params,body:{reason:'spam'}})));
    const votes=await Review.findById(params.id);
    assert.equal(votes.helpfulCount,1);
    assert.equal(votes.reportedBy.length,1);
    await call(api.moderateReview,{params,body:{status:'hidden'}});
    assert.equal((await call(api.getStoreReviews,{params:{storeId:store._id},query:{status:'hidden'}})).total,0);
    assert.equal((await Store.findById(store._id).lean()).totalReviews,0);
    await call(api.moderateReview,{params,body:{status:'active'}});
    assert.equal((await Store.findById(store._id).lean()).rating,5);
    await Review.updateOne({_id:params.id},{$set:{editableUntil:new Date(0)}});
    await assert.rejects(call(api.updateReview,{params,body:{storeRating:1}}));
  });
  await t.test('only the latest recent delivery prompts, skip is private and manual review stays available',async()=>{
    const read=async()=> (await call(api.getReviewPrompt)).data;
    const now=Date.now();
    const add=async(overrides={})=>{
      const _id=id();
      await Order.collection.insertOne({...base,_id,deliveredTime:new Date(now-1000),...overrides});
      return String(_id);
    };
    await add({userId:id()});
    await add({status:'Pending'});
    await add({status:'Cancelled'});
    await add({storeId:null});
    await add({metadata:{isTest:true}});
    await add({deliveredTime:new Date(now-25*3600000)});
    assert.equal(await read(),null);
    await add({deliveredTime:new Date(now-20000)});
    const latest=await add({orderNumber:'TM-42',status:'delivered'});
    const params={orderId:latest};
    await call(api.dismissReviewPrompt,{params,user:{_id:id()}});
    assert.deepEqual(await read(),{orderId:latest,orderNumber:'TM-42'});
    await call(api.dismissReviewPrompt,{params});
    await call(api.dismissReviewPrompt,{params});
    assert.equal(await read(),null);
    const manual={orderId:latest,storeRating:3};
    await call(api.createReview,{body:manual});
    const next=await add({deliveredTime:new Date(now)});
    assert.equal((await read()).orderId,next);
    const quick={orderId:next,storeRating:4,storeComment:' Nice meal '};
    for (const invalid of [{storeRating:0},{storeRating:6},{storeComment:'X'.repeat(1001)}])
      await assert.rejects(call(api.createReview,{body:{...quick,...invalid}}),{statusCode:400});
    assert.equal((await call(api.createReview,{body:quick})).data.storeComment,'Nice meal');
    assert.equal(await read(),null);
  });
  await t.test('homepage verifies ownership and meal, averages every score and limits public text',async()=>{
    const read=async()=> (await call(api.getHomepageReviews)).data;
    assert.deepEqual(await read(),{average:null,count:0,reviews:[]});
    const add=async(rating,comment,opts={})=>{
      const orderId=id(),userId=opts.userId || id();
      await Order.collection.insertOne({...base,_id:orderId,userId,metadata:{isHomemade:true},...opts.order});
      await Review.create({orderId,userId,storeId:store._id,storeRating:rating,storeComment:comment,...opts.review});
    };
    await add(5,'Not delivered',{order:{status:'Pending'}});
    await add(5,'Wrong customer',{order:{userId:id()}});
    await add(5,'Wrong kitchen',{order:{storeId:id()}});
    await add(5,'Hidden',{review:{status:'hidden'}});
    await add(5,'Flagged',{review:{reportedBy:[{userId:id()}]}});
    assert.equal((await read()).count,0);
    await add(4,'Call 98765 12345');
    await add(3,'');
    await add(1,'Cold',{userId:user._id});
    await add(2,'Late',{userId:user._id});
    const first=await read();
    assert.equal(first.average,2.5);
    assert.equal(first.count,4);
    assert.deepEqual(first.reviews,[{rating:2,comment:'Late'}]);
    for(let i=0;i<5;i++) await add(5,'Meal '+i);
    const result=await read();
    assert.equal(result.count,9);
    assert.equal(result.average,3.9);
    assert.equal(result.reviews.length,4);
    assert.deepEqual(result.reviews[0],{rating:5,comment:'Meal 4'});
  });
});
