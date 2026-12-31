// Run with node --test tests/manualOrders.integration.cjs (mongodb-memory-server-core and proxyquire).
const test=require('node:test');
const assert=require('node:assert/strict');
const mongoose=require('mongoose');
const {MongoMemoryReplSet}=require('mongodb-memory-server-core');
const proxyquire=require('proxyquire').noCallThru();
const Order=proxyquire('../models/orderSchema',{'./user':{},'./store':{}});
const {prepare,saveOnce,options}=require('../services/manualOrders');
const {normalizeNewOrder}=require('../utils/orderNormalizer');
const id=()=>new mongoose.Types.ObjectId();
const menu={date:'2026-12-31',thalis:{regular:{price:99},desiSpecial:{price:119,isAvailable:true}}};
const refs={store:{_id:id()},dailyItem:{_id:id()},regularItem:{_id:id()}};
const body={date:menu.date,requestId:'demo-request-00001',customerName:'Example',customerPhone:'+91 98765 43210',
    channel:'call',mealType:'lunch',paymentMethod:'cash_on_delivery',deliveryAddress:{street:'Test gate'},
    items:[{thaliType:'regular',quantity:2,itemPrice:99}],discount:10,deliveryCharge:20,expectedPaise:20800};
const make=change=>prepare({...body,...change},menu,refs);
test('validate price, quantity, mobile, positive net and payment pairing',()=>{
    const draft=make({});
    assert.equal(draft.customerPhone,'9876543210');
    assert.equal(draft.finalPrice,208);
    assert.equal(draft.paymentStatus,'pending');
    assert.equal(draft.metadata.isHomemade,true);
    assert.equal(make({paymentMethod:'whatsapp_upi'}).paymentStatus,'paid');
    assert.equal(options(menu,'dinner').length,2);
    assert.equal(options({dayOfWeek:'Sunday',sundayMenu:{lunchPrice:120}},'lunch')[0].itemPrice,120);
    for(const patch of [{date:'yesterday'},{customerPhone:'123'},{discount:218},{discount:-5},{paymentStatus:'paid'},
        {items:[]},{items:[{...body.items[0],quantity:0.5}]},{items:[{...body.items[0],itemPrice:98}]},{expectedPaise:1}])
        assert.throws(()=>make(patch));
});
test('Mongo transaction rejects parallel duplicate entries, supports replay, cancellation and dinner',async t=>{
    const db=await MongoMemoryReplSet.create({replSet:{count:1,args:['--nounixsocket','--wiredTigerCacheSizeGB','0.25']}});
    t.after(async()=>{await mongoose.disconnect();await db.stop();});
    await mongoose.connect(db.getUri());
    await Order.init();
    const range={$gte:new Date(Date.now()-60000),$lt:new Date(Date.now()+60000)};
    const run=patch=>saveOnce(Order,make(patch),range);
    const responses=await Promise.allSettled(Array.from({length:10},(_,i)=>run({requestId:'demo-request-0000'+i,channel:i%2?'call':'whatsapp'})));
    assert.equal(await Order.countDocuments(),1,JSON.stringify(responses.map(r=>r.reason?.message)));
    assert.equal(responses.filter(r=>r.reason?.statusCode===409).length,9);
    const winner=responses.findIndex(r=>r.status==='fulfilled');
    const retry={requestId:'demo-request-0000'+winner,channel:winner%2?'call':'whatsapp'};
    const result=await run(retry);
    assert.equal(result.replayed,true);
    assert.equal(normalizeNewOrder(result.order).orderChannel,retry.channel);
    await assert.rejects(run({...retry,notes:'changed'}),/Request changed/);
    await run({mealType:'dinner',requestId:'demo-request-dinner'});
    await Order.updateOne({_id:result.order._id},{$set:{status:'Cancelled'}});
    await run({requestId:'demo-request-replace'});
    assert.equal(await Order.countDocuments(),3);
    await Order.create({...make({}),customerPhone:'9000000000',metadata:{isHomemade:true},source:'website'});
    await assert.rejects(run({requestId:'demo-request-website',customerPhone:'9000000000'}),/Already ordered/);
});
