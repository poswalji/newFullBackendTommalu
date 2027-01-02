const test = require('node:test');
const assert = require('node:assert/strict');
const {snapshots,normalize,myTracking,notifyNext} = require('../services/stopTracking');
const base={assignedTo:'r1',area:'NIMS',status:'OutForDelivery',metadata:{mealType:'Dinner'}};
const order={...base,_id:'order',userId:'client',deliverySequence:2,deliveryAddress:{street:'NIMS Gate 1'}};
const tiffin={...base,_id:'meal',status:'out_for_delivery',subscriptionId:{_id:'plan',userId:'member'},
  slot:'dinner',deliverySequence:1,deliveryAddress:{street:'Sanz Hotel, room 21',landmark:'private name'}};
const done={...tiffin,status:'delivered',deliveredAt:new Date()};
const daily=d=>normalize(d,'order'),sub=d=>normalize(d,'tiffin');
test('combined route advances after confirmed delivery, never exposes private fields',()=>{
  const before=snapshots([sub(tiffin),daily(order)]);
  assert.equal(before[0].tracking.id,'plan');
  assert.equal(before[0].tracking.next,true);
  assert.equal(before[1].tracking.stopsAhead,1);
  assert.deepEqual(snapshots([sub(done),daily(order)])[0].tracking,{
    kind:'order',id:'order',slot:'dinner',next:true,stopsAhead:0,lastStop:'Sanz Hotel',updatedAt:done.deliveredAt
  });
});
test('different shift, area or rider cannot supply a last stop',()=>{
  for (const change of [{slot:'lunch'},{area:'Achrol'},{assignedTo:'other'}])
    assert.equal(snapshots([sub({...done,...change}),daily(order)])[0].tracking.lastStop,null);
});
test('same address is a single stop, partial completions do not advance the next stop',()=>{
  const b=sub({...tiffin,_id:'meal2'});
  const list=snapshots([daily(order),sub(tiffin),b]);
  assert.deepEqual(list.map(s=>s.tracking.stopsAhead),[0,0,1]);
  assert.equal(snapshots([daily(order),sub(done),b]).at(-1).tracking.next,false);
});
test('inactive, unlinked and non-started rows cannot receive alerts',()=>{
  for (const status of ['scheduled','failed','skipped','cancelled','assigned','delivered'])
    assert.equal(snapshots([sub({...tiffin,status})]).length,0);
  assert.equal(snapshots([sub({...tiffin,subscriptionId:{_id:'manual'}})]).length,0);
  assert.equal(snapshots([daily({...order,assignedTo:null})]).length,0);
});
test('unknown private streets show only a public area and legacy orders use correct shift',()=>{
  const old=normalize({...order,preferredDeliverySlot:'evening'},'legacy');
  assert.equal(snapshots([old,sub({...done,deliveryAddress:{street:'Flat 88'}})])[0].tracking.lastStop,'NIMS');
});
test('owner-only API and next alerts for both types, repeated triggers deduplicated',async t=>{
  const mock=(name,mod)=>{
    const id=require.resolve('../'+name),saved=require.cache[id];
    require.cache[id]={exports:mod,loaded:true};
    t.after(()=>{if(saved)require.cache[id]=saved;else delete require.cache[id];});
  };
  const store=new Set(),push=[];
  const table=rows=>({distinct:async()=>['r1'],find:()=>({select(){return this},populate(){return this},lean:async()=>rows})});
  const meals=[tiffin];
  mock('services/deliveryRouting',{dayRange:()=>({})});
  mock('models/orderSchema',table([order]));
  mock('models/homemadeFood',{HomemadeFoodOrder:table([])});
  mock('models/dailyDeliverySchema',table(meals));
  mock('models/subscriptionSchema',table([]));
  mock('models/notificationSchema',{distinct:async()=>[...store],create:async data=>{
    if(store.has(data._id)) throw Object.assign(new Error(),{code:11000});
    store.add(data._id);return {...data,populate:async()=>{},createdAt:new Date()};
  }});
  mock('models/user',{});
  mock('utils/firebase',{emitToUser:async()=>{},writeNotification:()=>{},sendUserPushNotification:async(...a)=>push.push(a)});
  mock('utils/logger',{info(){}});
  mock('utils/emailService',{});
  const res={set(){},json(x){this.rows=x.data}};
  await myTracking({user:{_id:'client'}},res);
  assert.deepEqual(res.rows.map(r=>r.id),['order']);
  await myTracking({user:{_id:'stranger'}},res);
  assert.deepEqual(res.rows,[]);
  await Promise.all([notifyNext(['r1']),notifyNext(['r1'])]);
  assert.equal(push.length,1);
  assert.equal(push[0][0],'member');
  assert.equal(push[0][3].url,'/customer/subscriptions');
  meals[0]=done;
  await notifyNext(['r1']);
  await notifyNext(['r1']);
  assert.equal(push.length,2);
  assert.equal(push[1][0],'client');
  assert.match(push[1][2],/Sanz Hotel/);
  assert.equal(push[1][3].url,'/customer/orders/order');
});
