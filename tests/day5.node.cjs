const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
function controller(name,mods){
  const exports={};
  const modules={'../utils/asyncHandler':fn=>fn,'../utils/appError':class extends Error{constructor(msg,status){super(msg);this.status=status}},...mods};
  vm.runInNewContext(fs.readFileSync(require.resolve('../controllers/'+name+'Controller'),'utf8'),{exports,console,require:k=>modules[k]||{}});
  return exports;
}
const run=(fn,body,role='admin')=>new Promise((resolve,reject)=>{
  const res={status(){return this},json:resolve};
  fn({user:{role},body,query:{},params:{id:1}},res,reject).catch(reject);
});
test('customers only, deduplicate devices, no order event or deletion on transient failure',async()=>{
  let filter,payload,docs,events=[],writes=0;
  const api=controller('notification',{
    '../models/user':{find:f=>{filter=f;return {select:()=>[{_id:1,fcmTokens:['x'],fcmToken:'x'}]}},updateMany:()=>writes++},
    '../models/notificationSchema':{insertMany:d=>docs=d},
    '../utils/firebase':{emitToRole:(r,e)=>events.push([r,e]),getAdmin:()=>({messaging:()=>({sendEachForMulticast:p=>{
      payload=p;return {successCount:0,failureCount:1,responses:[{error:{code:'messaging/internal-error'}}]};
    }})})}
  });
  const req={title:'Menu',message:'Ready'};
  await assert.rejects(run(api.broadcastNotification,req,'customer'),{status:403});
  await assert.rejects(run(api.broadcastNotification,{...req,targetRole:'storeOwner'}),{status:400});
  const result=await run(api.broadcastNotification,req);
  assert.equal(filter.role.$in.join(),'customer');assert.equal(filter.status.$ne,'suspended');
  assert.equal(docs[0].type,'broadcast');assert.deepEqual(events,[['customer','new_notification']]);
  assert.equal(payload.tokens.length,1);assert.equal(result.data.pushFailed,1);assert.equal(writes,0);
});
test('empty stock stays empty',async()=>{
 const api=controller('inventory',{'../models/inventoryItem':{find:()=>({sort:()=>({lean:()=>[]})})}});
 assert.equal((await run(api.getInventoryOverview,{})).data.items.length,0);
});
test('stock guards, conflict and updated quantity',async()=>{
 let calls=0;
 const api=controller('inventory',{'../models/inventoryItem':{findById:()=>({_id:1,isActive:true,currentStock:3,unit:'kg'}),
 findOneAndUpdate:(q,u)=>{assert.equal(q.currentStock,3);return ++calls===1?null:u.$set}}});
 const adjust=quantity=>run(api.adjustStock,{type:'usage',quantity});
 for(const n of [-1,0,4])await assert.rejects(adjust(n),{status:400});
 await assert.rejects(adjust(1),{status:409});
 assert.equal((await adjust(1)).data.currentStock,2);
});
test('one customer event, push and email per status, with optional external email',async()=>{
 const calls={push:0,email:0,event:0,db:0};
 const modules={
   '../utils/firebase':{sendUserPushNotification:()=>{calls.push++;return Promise.resolve(1)},emitToAdmin:()=>{},emitToUser:()=>calls.event++,writeNotification:()=>calls.event++},
   '../utils/emailService':{sendOrderTrackingEmail:async()=>calls.email++},
   '../utils/logger':{info:()=>{}},
   '../models/notificationSchema':{create:async d=>{calls.db++;return {...d,_id:'test',populate:async()=>{},createdAt:new Date()}}}
 };
 const api={};
 vm.runInNewContext('(function(exports,require){'+fs.readFileSync(require.resolve('../services/notificationService'),'utf8')+'\n})',{console}).call(api,api,k=>modules[k]||{});
 const order={_id:'abc123',userId:{_id:'tester',email:'test@example.invalid'}};
 await api.notifyCustomerOrderUpdate(order,'Delivered');
 assert.deepEqual(calls,{push:1,email:1,event:1,db:1});
 await api.notifyCustomerOrderUpdate(order,'Confirmed',{skipEmail:true});
 assert.deepEqual(calls,{push:2,email:1,event:2,db:2});
});
test('test notification reports provider rejection',async()=>{
 const api=controller('notification',{'../models/user':{findById:async()=>({fcmTokens:['test']})},'../utils/firebase':{sendUserPushNotification:async()=>0}});
 await assert.rejects(run(api.testPushNotification,{}),{status:502});
});
