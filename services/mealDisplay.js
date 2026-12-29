const deliveryWindows = {lunch:'11:30 AM–2:00 PM', dinner:'7:30–10:00 PM'};

// Ignore legacy price and time slogans when building the public plan card.
// Keep the admin's original features in storage.
function publicPlan(plan) {
  const days = plan.duration || 30;
  const slots = plan.planType === 'both' ? ['lunch','dinner'] : [plan.planType];
  const meals = days * slots.length;
  const paise = Math.round(plan.price * 100);
  const perMeal = (Math.round(paise / meals) / 100).toFixed(2);
  const benefits = (plan.features || []).filter(line =>
    !/^\s*(?:🔒\s*)?\d+\s*days?\s*@|₹\s*[\d,.]+\s*(?:\/\s*meal|×\s*\d+\s*meals)|\d{1,2}:\d\d\s*(?:am|pm)?\s*[-–—]/i.test(line));
  return {...plan,duration:days,meals,features:[
    meals+' meals · ₹'+perMeal+' per meal',
    ...slots.map(slot=>(slot==='lunch'?'Lunch ':'Dinner ')+deliveryWindows[slot]),
    ...benefits
  ]};
}
module.exports={deliveryWindows,publicPlan};
