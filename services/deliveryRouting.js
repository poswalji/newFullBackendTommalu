const Area = require('../models/area');
const Rider = require('../models/deliveryBoy');
const AppError = require('../utils/appError');

function dayRange(date) {
  const utc = new Date(date + 'T00:00:00.000Z');
  if (!Number.isFinite(+utc) || utc.toISOString().slice(0,10) !== date)
    throw new AppError('Choose a valid delivery date',400);
  // Actual order timestamps use IST boundaries. Tiffin dateString is a calendar key.
  return { $gte:new Date(+utc - 19800000), $lt:new Date(+utc + 66600000) };
}

async function routeTable() {
  const [areas,riders] = await Promise.all([
    Area.find({isActive:true}).lean(),
    Rider.find({isActive:true}).select('_id').lean()
  ]);
  const live = new Set(riders.map(r => String(r._id)));
  return (address,slot,explicit) => {
    const text = [address?.street,address?.landmark,address?.city].join(' ').toLowerCase();
    const exact = areas.find(a => [a.name,a.displayName].some(n => n && n.toLowerCase() === String(explicit).trim().toLowerCase()));
    const candidates = areas.flatMap(a => [a.name,a.displayName,...(a.deliveryLocations||[])]
      .filter(n => n && text.includes(n.toLowerCase())).map(n => ({a,length:n.length})));
    candidates.sort((a,b)=>b.length-a.length);
    const byPin = areas.filter(a=>address?.pincode && a.pincodes?.includes(address.pincode));
    const ambiguous = candidates.some(c=>c.length===candidates[0].length && c.a!==candidates[0].a);
    const unknownArea = explicit && !['other','area not assigned'].includes(String(explicit).trim().toLowerCase());
    const area = exact || (unknownArea || ambiguous ? null :
      candidates[0]?.a || (byPin.length === 1 ? byPin[0] : null));
    const shift = String(slot || '').toLowerCase();
    const rider = area && ['lunch','dinner'].includes(shift) ? area[shift+'Rider'] : null;
    return {area: area?.displayName || area?.name || explicit || 'Area Not Assigned',
      assignedTo: rider && live.has(String(rider)) ? rider : null};
  };
}

async function routeOrder(address,slot,explicit) {
  return (await routeTable())(address,slot,explicit);
}

const blocked = ['delivered','cancelled','rejected','skipped','refund_initiated','refund_completed','payment_failed'];
const closed = status => blocked.includes(String(status).toLowerCase());
const models = ['Order','HomemadeFoodOrder','DailyDelivery'];
function groupTargets(rows) {
  const groups = new Map(models.map(name=>[name,new Map()]));
  rows.forEach((row,index)=>{
    const source = row?.sourceModel || (row?.type === 'tiffin' ? 'DailyDelivery' : row?.type === 'daily' ? 'Order' : null);
    const id = String(row?.id || row?.deliveryId || '');
    const group = groups.get(source);
    if (!group || !/^[0-9a-f]{24}$/i.test(id) || group.has(id))
      throw new AppError('Invalid or duplicate delivery. Refresh the list.',400);
    group.set(id,{...row,position:index + 1});
  });
  return groups;
}
module.exports = {dayRange,routeTable,routeOrder,closed,groupTargets};
