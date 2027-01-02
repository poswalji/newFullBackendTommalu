const mealRoute = require('./mealRoute');
const moving = ['OutForDelivery','out_for_delivery','picked_up','outfordelivery'];
const active = new Set([...moving,'Pending','Confirmed','pending','confirmed','accepted','assigned','ready','scheduled','preparing']);
const key = s => String(s || '').trim().replace(/[,\s]+/g,' ').toLowerCase();

// Only these public labels may cross the customer boundary. Never send address text.
function landmark(row) {
  const text = key([row.address?.street,row.address?.landmark].join(' '));
  if (/\bsanz\s*hotel\b/.test(text)) return 'Sanz Hotel';
  const area = key(row.area);
  if (/\bnims\b/.test(area+' '+text)) {
    const gate = text.match(/\bgate\s*(?:no\.?|number)?\s*[-#]?\s*([123])\b/);
    if (gate) return 'NIMS Gate ' + gate[1];
    if (/\bnims hospital\b/.test(text)) return 'NIMS Hospital';
    return 'NIMS';
  }
  return new Map([['achrol','Achrol'],['chandwaji','Chandwaji'],['talamod','Talamod'],
    ['syari','Syari'],['amity','Amity University'],['amity university','Amity University']]).get(area) || 'Previous stop';
}

function normalize(doc, kind) {
  const tiffin = kind === 'tiffin', legacy = kind === 'legacy';
  const plan = tiffin ? doc.subscriptionId : null;
  const address = tiffin && !doc.deliveryAddress?.street ? plan?.deliveryAddress : doc.deliveryAddress;
  const area = tiffin ? doc.area : legacy
    ? (doc.area && doc.area !== 'other' ? doc.area : address?.city)
    : (doc.area && !['other','Area Not Assigned'].includes(doc.area) ? doc.area : doc.metadata?.area || address?.city);
  const slot = tiffin ? doc.slot : legacy
    ? (['evening','dinner'].includes(key(doc.preferredDeliverySlot)) ? 'dinner' : 'lunch')
    : doc.metadata?.mealType || doc.timeSlot || 'lunch';
  return {id:String(doc._id),kind,owner:tiffin ? plan?.userId : doc.userId,
    planId:plan?._id,area:area || 'Area Not Assigned',address,timeSlot:key(slot),
    rider:String(doc.assignedTo || ''),deliverySequence:doc.deliverySequence ?? plan?.deliverySequence ?? 0,
    status:doc.status,deliveredAt:doc.deliveredTime || doc.deliveredAt};
}

function snapshots(rows) {
  const routes = new Map(), results = [];
  for (const row of rows) {
    if (!row.rider || !['lunch','dinner'].includes(row.timeSlot)) continue;
    const route = JSON.stringify([row.rider,key(row.area),row.timeSlot]);
    if (!routes.has(route)) routes.set(route,[]);
    routes.get(route).push(row);
  }
  for (const group of routes.values()) {
    const pending = mealRoute(group.filter(r=>active.has(r.status)));
    const last = group.filter(r=>key(r.status)==='delivered' && r.deliveredAt)
      .sort((a,b)=>+b.deliveredAt - +a.deliveredAt)[0];
    for (const row of pending) {
      if (!moving.includes(row.status) || !row.owner) continue;
      const tracking = {kind:row.kind==='tiffin'?'tiffin':'order',id:String(row.planId || row.id),
        slot:row.timeSlot, next:row.stopNumber===1, stopsAhead:row.stopNumber-1,
        lastStop:last ? landmark(last) : null, updatedAt:last?.deliveredAt || null};
      results.push({row,tracking});
    }
  }
  return results;
}

function sources(day) {
  const range = require('./deliveryRouting').dayRange(day);
  return [
    [require('../models/orderSchema'),'order',{createdAt:range,isSubscription:{$ne:true}}],
    [require('../models/homemadeFood').HomemadeFoodOrder,'legacy',{createdAt:range}],
    [require('../models/dailyDeliverySchema'),'tiffin',{dateString:day}]
  ];
}

async function load(routes, riders) {
  if (!riders.length) return [];
  const sets = await Promise.all(routes.map(async ([model,kind,filter])=>{
    let query = model.find({...filter,assignedTo:{$in:riders}})
      .select('userId subscriptionId assignedTo deliveryAddress deliverySequence area status deliveredTime deliveredAt slot preferredDeliverySlot timeSlot metadata.mealType metadata.area');
    if (kind==='tiffin') query=query.populate('subscriptionId','userId deliveryAddress deliverySequence');
    return (await query.lean()).map(d=>normalize(d,kind));
  }));
  return snapshots(sets.flat());
}

const today = () => new Date(Date.now()+19800000).toISOString().slice(0,10);
async function myTracking(req,res) {
  const routes = sources(today());
  const owner = req.user._id;
  const ids = await Promise.all(routes.map(async ([model,kind,filter])=>{
    const owned = kind==='tiffin'
      ? {subscriptionId:{$in:await require('../models/subscriptionSchema').distinct('_id',{userId:owner})}}
      : {userId:owner};
    return model.distinct('assignedTo',{...filter,...owned,status:{$in:moving},assignedTo:{$ne:null}});
  }));
  const rows = await load(routes,[...new Set(ids.flat().filter(Boolean).map(String))]);
  res.set('Cache-Control','private, no-store');
  res.json({success:true,data:rows.filter(x=>String(x.row.owner)===String(owner)).map(x=>x.tracking)});
}

async function notifyNext(riders) {
  const rows = await load(sources(today()),riders);
  const alerts = rows.filter(x=>x.tracking.next);
  if (!alerts.length) return;
  const Notification = require('../models/notificationSchema');
  const sent = new Set((await Notification.distinct('_id',{_id:{$in:alerts.map(x=>x.row.id)}})).map(String));
  await Promise.all(alerts.filter(x=>!sent.has(x.row.id)).map(async ({row,tracking})=>{
    const tiffin = row.kind==='tiffin';
    const url = tiffin ? '/customer/subscriptions' : row.kind==='legacy' ? '/customer/orders' : '/customer/orders/'+row.id;
    await require('./notificationService').createNotification({
      nextStopId:row.id,userId:row.owner,skipEmail:true,type:row.kind==='order'?'order_status_updated':'general',
      title:tiffin?'Your tiffin is next!':'Your order is next!',
      message:(tracking.lastStop ? 'Last stop: '+tracking.lastStop+'. ' : '') +
        'Your '+row.timeSlot+' delivery is next. Please be ready to collect it.',
      relatedId:tracking.id,relatedModel:tiffin?'Subscription':row.kind==='legacy'?null:'Order',
      metadata:{url,status:'next_stop',...(tiffin?{}:{orderId:row.id})}
    });
  }));
}

// Run only after commit. Push failures must never undo a delivery or trigger a payment retry.
function changed(...ids) {
  const riders = [...new Set(ids.filter(Boolean).map(id=>String(id._id || id)))];
  if (!riders.length) return;
  const task = notifyNext(riders).catch(()=>console.warn('Next stop notification unavailable'));
  try { require('@vercel/functions').waitUntil(task); } catch { /* persistent Node process */ }
}
module.exports = {myTracking,changed,normalize,snapshots,notifyNext};
