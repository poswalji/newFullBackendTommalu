const mongoose = require('mongoose');
const Subscription = require('../models/subscriptionSchema');
const DailyDelivery = require('../models/dailyDeliverySchema');
const Area = require('../models/area');

// Helper to get Indian Date string 'YYYY-MM-DD'
const getIndianDateString = (d = new Date()) => new Date(+d + 19800000).toISOString().slice(0,10);

// Helper to get start of day in UTC for a YYYY-MM-DD string
const getStartOfDayFromDateString = (dateString) => {
  return new Date(`${dateString}T00:00:00.000Z`);
};

/**
 * Automatically generate tiffin delivery entries for all active subscriptions on targetDate.
 * Completely idempotent: running multiple times never creates duplicate deliveries.
 * Never modifies subscription payments or balances.
 *
 * @param {Date|string} dateInput - Optional date (defaults to today in IST)
 * @returns {Promise<{ dateString: string, generatedCount: number, existingCount: number, skippedCount: number }>}
 */
const {routeTable,dayRange} = require('./deliveryRouting');
const inProgress = new Map();

async function generateDailyTiffinDeliveries(input) {
  const dateString = typeof input === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input)
    ? input : getIndianDateString(input ? new Date(input) : new Date());
  dayRange(dateString);
  if (dateString < getIndianDateString()) return {dateString,generatedCount:0,existingCount:0,skippedCount:0};

  if (!inProgress.has(dateString)) {
    inProgress.set(dateString,generate(dateString).finally(()=>inProgress.delete(dateString)));
  }
  return inProgress.get(dateString);
}

async function generate(dateString) {
  const date = getStartOfDayFromDateString(dateString);
  const until = new Date(+date + 86400000);
  await Area.seedDefaultAreas();
  const [subscriptions,existing,resolve] = await Promise.all([
    Subscription.find({status:'active',startDate:{$lt:until},endDate:{$gte:date}})
      .select('userId customerName mobileNumber planType planName quantity rotiPreference deliveryAddress deliverySequence routeSequence pauseRequests deliveryLogs').lean(),
    DailyDelivery.find({dateString}).select('subscriptionId slot status skippedBySchedule quantity rotiPreference deliveryAddress deliverySequence planName customerName mobileNumber').lean(),
    routeTable()
  ]);
  const key = row => String(row.subscriptionId) + ':' + row.slot;
  const current = new Map(existing.map(row=>[key(row),row]));
  const wanted = new Set(), operations = [];
  let skippedCount = 0, existingCount = 0, generatedCount = 0;
  const onDay = x => x.date && getIndianDateString(x.date) === dateString;
  for (const sub of subscriptions) {
    if (sub.pauseRequests?.some(r=>r.status==='approved' && onDay(r))) { skippedCount++; continue; }
    const slots = sub.planType === 'both' ? ['lunch','dinner'] : [sub.planType];
    for (const slot of slots) {
      if (!['lunch','dinner'].includes(slot) || sub.deliveryLogs?.some(l=>
          onDay(l) && ['skipped','cancelled','paused','delivered'].includes(l.status) && (!l.deliverySlot || ['both',slot].includes(String(l.deliverySlot).toLowerCase())))) {
        skippedCount++; continue;
      }
      const filter = {subscriptionId:sub._id,dateString,slot};
      wanted.add(key(filter));
      const prior = current.get(key(filter));

      const {assignedTo,area} = resolve(sub.deliveryAddress,slot,sub.deliveryAddress?.area);
      const quantity = sub.quantity || 1;
      const data = {...filter,date,userId:sub.userId,customerName:sub.customerName,mobileNumber:sub.mobileNumber,
        status:assignedTo ? 'assigned':'scheduled', assignedTo,deliveryBoyId:assignedTo,
        assignedAt:assignedTo ? new Date():null, skippedBySchedule:false,area,
        planName:sub.planName || 'Daily Tiffin Plan',quantity,rotiPreference:sub.rotiPreference,
        menuItems:[{name:(sub.planName || 'Tiffin')+' ('+slot.toUpperCase()+')',quantity}],
        deliveryAddress:sub.deliveryAddress, deliverySequence:sub.routeSequence?.[slot] ?? sub.deliverySequence ?? 0};
      if (prior && !prior.skippedBySchedule) {
        existingCount++;
        if (!['scheduled','pending','assigned','accepted'].includes(prior.status)) continue;
        // Update edited subscriber details without undoing dispatcher assignment or route changes.
        const fields=['quantity','rotiPreference','deliveryAddress','planName','customerName','mobileNumber'];
        if (fields.some(k=>JSON.stringify(prior[k])!==JSON.stringify(data[k]))) {
          const patch=Object.fromEntries(fields.map(k=>[k,data[k]]));
          patch.menuItems=data.menuItems;
          operations.push({updateOne:{filter:{_id:prior._id,status:prior.status},update:{$set:patch}}});
          existingCount--;
        }
        continue;
      }
      operations.push({updateOne:prior ?
        {filter:{_id:prior._id,status:'skipped',skippedBySchedule:true},update:{$set:data}} :
        {filter,update:{$setOnInsert:data},upsert:true,timestamps:false}});
      if (!prior) Object.assign(data,{createdAt:new Date(),updatedAt:new Date()});
    }
  }
  // Suppress only unstarted, no-longer-eligible stops. Preserve history and in-flight work.
  const obsolete = existing.filter(row=>!wanted.has(key(row)) && ['assigned','scheduled','pending','accepted'].includes(row.status));
  if (operations.length) {
    try {
      const result = await DailyDelivery.bulkWrite(operations,{ordered:false});
      generatedCount = result.upsertedCount + result.modifiedCount;
    } catch (error) {
      if (!error.writeErrors?.length || error.writeErrors.some(e=>e.code!==11000)) throw error;
      generatedCount = error.result.upsertedCount + error.result.modifiedCount;
    }
    existingCount += operations.length - generatedCount;
  }
  if (obsolete.length) await DailyDelivery.updateMany({
    _id:{$in:obsolete.map(x=>x._id)},status:{$in:['assigned','scheduled','pending','accepted']}
  },{$set:{status:'skipped',skippedBySchedule:true,assignedTo:null,deliveryBoyId:null,assignedAt:null}});
  return {dateString,totalActiveSubscriptions:subscriptions.length,generatedCount,existingCount,skippedCount};
}

// Coalesce reads from the dispatch screen and rider phones. Explicit generation bypasses the TTL.
let refreshedDay, refreshedAt = 0;
async function refreshToday() {
  const date = getIndianDateString();
  if (refreshedDay === date && Date.now()-refreshedAt < 15000) return;
  await generateDailyTiffinDeliveries(date);
  refreshedAt = Date.now();
  refreshedDay = date;
}

module.exports = {
  refreshToday,
  generateDailyTiffinDeliveries,
  getIndianDateString,
  getStartOfDayFromDateString
};
