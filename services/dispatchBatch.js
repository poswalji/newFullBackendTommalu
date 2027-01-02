const mongoose = require('mongoose');
const {groupTargets,closed} = require('./deliveryRouting');
const AppError = require('../utils/appError');
const models = {
  Order:require('../models/orderSchema'),
  DailyDelivery:require('../models/dailyDeliverySchema'),
  HomemadeFoodOrder:require('../models/homemadeFood').HomemadeFoodOrder
};

async function changeBatch(rows,mode,rider,confirm=false) {
  if (!Array.isArray(rows) || !rows.length) throw new AppError('Select deliveries',400);
  const groups = groupTargets(rows);
  const affected = new Set();
  const result = await mongoose.connection.transaction(async session=>{
    if (rider && !await require('../models/deliveryBoy').exists({_id:rider._id,isActive:true}).session(session))
      throw new AppError('This rider is inactive',409);
    const pending = [], defaults = [];
    let conflicts = 0;
    for (const [source,group] of groups) {
      if (!group.size) continue;
      const model = models[source];
      const docs = await model.find({_id:{$in:[...group.keys()]}})
        .select('status assignedTo deliveryBoyId deliverySequence subscriptionId slot').session(session).lean();
      if (docs.length !== group.size) throw new AppError('Delivery not found. Refresh the list.',409);
      const operations = [];
      for (const doc of docs) {
        const row = group.get(String(doc._id));
        const current = doc.assignedTo || doc.deliveryBoyId;
        if (current) affected.add(String(current));
        const tiffin = source === 'DailyDelivery';
        const status = doc.status.toLowerCase();
        if (closed(status)) throw new AppError('Completed or cancelled stops cannot be changed',409);
        const update = {};
        if (mode==='sequence') {
          if (!Number.isInteger(row.deliverySequence) || row.deliverySequence < 0)
            throw new AppError('Invalid route sequence',400);
          update.deliverySequence = row.deliverySequence;
          // Only explicit route edits set recurring preferences. Assignment is day-specific.
          if (tiffin && doc.subscriptionId && ['lunch','dinner'].includes(doc.slot)) {
            defaults.push({updateOne:{filter:{_id:doc.subscriptionId},
              update:{$set:{['routeSequence.'+doc.slot]:row.deliverySequence}}}});
          }
        } else if (mode==='assign') {
          if (current && String(current)!==String(rider._id)) conflicts++;
          update.assignedTo=rider._id;
          update.assignedAt=new Date();
          update.deliverySequence=Number.isInteger(row.deliverySequence) && row.deliverySequence>0 ?
            row.deliverySequence : row.position;
          if (tiffin) update.deliveryBoyId=rider._id;
          if (tiffin && ['scheduled','pending','failed'].includes(status)) update.status='assigned';
          if (!tiffin && status==='failed') update.status=source==='Order'?'Confirmed':'confirmed';
          if (status==='failed') { update.failureReason=null; update.pickedUpAt=null; }
        } else {
          if (!current) continue;
          Object.assign(update,{assignedTo:null,assignedAt:null,deliverySequence:0,pickedUpAt:null});
          if (tiffin) { update.deliveryBoyId=null; update.status='scheduled'; }
          else if (['assigned','accepted','outfordelivery','out_for_delivery','picked_up'].includes(status))
            update.status=source==='Order'?'Confirmed':'confirmed';
        }
        operations.push({updateOne:{filter:{_id:doc._id,status:doc.status},update:{$set:update}}});
      }
      pending.push({model,operations});
    }
    if (conflicts && confirm!==true) return {conflicts};
    let count=0;
    for (const {model,operations} of pending) {
      if (!operations.length) continue;
      const result=await model.bulkWrite(operations,{session});
      if (result.matchedCount!==operations.length) throw new AppError('Delivery changed. Refresh the list.',409);
      count+=result.matchedCount;
    }
    if (defaults.length) await require('../models/subscriptionSchema').bulkWrite(defaults,{session});
    return {count};
  });
  if (result.count) require('./stopTracking').changed(rider?._id,...affected);
  return result;
}
module.exports = changeBatch;
