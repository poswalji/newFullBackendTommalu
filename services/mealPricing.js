const types = {
  regular: ['Regular Thali', 'regularItem', 99],
  desiSpecial: ['Desi Special Thali', 'desiItem', 119],
  paneerSpecial: ['Paneer Special Thali', 'paneerItem', 199]
};

function priceMeal(menu, refs, body, now) {
  const { slot, quantity } = body;
  const sunday = menu.dayOfWeek === 'Sunday';
  const lunch = slot === 'Lunch';
  const lines = body.lines ?? [body];
  const count = n => Number.isSafeInteger(n) && n > 0;
  if (!['Lunch','Dinner'].includes(slot) || !count(quantity) ||
      !Array.isArray(lines) || !lines.length || lines.length > 100)
    throw Error('Invalid meal or quantity');
  const items = [];
  let extraRotiCount = 0, plates = 0;
  for (const line of lines) {
    if (!line || line.slot !== slot || !count(line.quantity))
      throw Error('Order lunch and dinner separately');
    const extras = line.extraRotiCount ?? 0;
    if (!Number.isSafeInteger(extras) || extras < 0 || (sunday && extras))
      throw Error('Invalid extra roti selection');
    plates += line.quantity;
    extraRotiCount += extras;
    const type = line.thaliType;
    let name, price, ref;
    if (sunday) {
      const special = menu.sundayMenu || {};
      if (type !== (lunch ? 'sundayLunch' : 'sundayDinner') ||
          (lunch ? special.isLunchSlotOpen : special.isDinnerSlotOpen) === false)
        throw Error('Please reselect the Sunday meal');
      name = lunch ? special.lunchItemName || 'Sunday Special Paratha Menu'
                   : special.specialItemName || 'Sunday Special Feast';
      price = lunch ? special.lunchPrice ?? 99 : special.price ?? 149;
      ref = refs.dailyItem;
    } else {
      if (typeof type !== 'string' || !Object.hasOwn(types, type))
        throw Error('Please reselect your thali');
      const [label, key, fallback] = types[type];
      const option = menu.thalis?.[type];
      if (option?.isAvailable === false || (type !== 'regular' && !option?.isAvailable))
        throw Error(label + ' unavailable');
      name = label;
      price = option?.price ?? (type === 'regular' ? menu.weekdayMenu?.fixedPrice : null) ?? fallback;
      ref = refs[key] || refs.dailyItem;
    }
    items.push({ menuItemId: ref._id, itemName: name, itemPrice: price, quantity: line.quantity });
    if (extras) items.push({ menuItemId: ref._id, itemName: 'Extra Roti for ' + name,
      itemPrice: menu.weekdayMenu?.extraRotiPrice ?? 10, quantity: extras });
  }
  if (plates !== quantity || !Number.isSafeInteger(extraRotiCount))
    throw Error('Cart quantities changed');
  const subtotal = items.reduce((sum, i) => sum + i.itemPrice * i.quantity, 0);
  if (!(subtotal > 0) || !Number.isSafeInteger(Math.round(subtotal * 100)))
    throw Error('Invalid menu price');
  return { items, subtotal, extraRotiCount,
    thaliType: lines.length === 1 ? lines[0].thaliType : 'mixed',
    thaliName: items.map(i => i.itemName + ' × ' + i.quantity).join(', '),
    deliveryCharge: now.getHours() >= (lunch ? 13 : 21) ? 30 : 0 };
}

function capturedPayment(payments, gatewayId, paise) {
  return (Array.isArray(payments) ? payments : []).find(p => p.order_id === gatewayId && p.currency === 'INR' &&
    p.status === 'captured' && p.amount === paise && !p.amount_refunded);
}

module.exports = { priceMeal, capturedPayment };
