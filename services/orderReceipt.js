const { waitUntil } = require('@vercel/functions');

// A crashed worker releases its claim automatically. Delivery is at-least-once
// if the process dies between SMTP acceptance and recording success.
async function deliver(Order, mail, id, now = new Date()) {
  const filter = { 'receiptMail.due': { $lte: now } };
  if (id) filter._id = id;
  const order = await Order.findOneAndUpdate(filter, {
    $set: { 'receiptMail.due': new Date(+now + 120000) },
    $inc: { 'receiptMail.attempts': 1 }
  }, { new: true, timestamps: false, sort: { 'receiptMail.due': 1 } })
    .select('+receiptMail').lean();
  if (!order) return;
  const task = order.receiptMail;
  const claim = { _id: order._id, 'receiptMail.attempts': task.attempts };
  const status = order.status.toLowerCase();
  const active = ['pending','confirmed','preparing','ready','accepted','assigned'].includes(status);
  const meta = order.metadata;
  const details = {
    orderNumber: String(order._id).slice(-6).toUpperCase(),
    customerName: order.customerName, foodName: meta.thaliName,
    finalAmount: order.finalPrice, status
  };
  async function send(kind, action) {
    if (!task[kind]) return;
    try {
      await action();
    } catch (error) {
      console.error('Order receipt failed', order._id, kind, task.attempts, error.code || error.name);
      return;
    }
    await Order.updateOne(claim, { $set: { ['receiptMail.' + kind]: false } }, { timestamps: false });
    task[kind] = false;
  }
  if (active && task.attempts <= 4) {
    const fee = order.deliveryCharge ? 'Delivery Fee: ₹' + order.deliveryCharge : 'Free Delivery';
    await Promise.all([
      send('admin', () => mail.sendHomemadeFoodOrderNotification(
        process.env.ADMIN_EMAIL || process.env.EMAIL_USER || 'tommaludelivery@gmail.com',
        { ...details, mobileNumber: order.customerPhone, quantity: meta.plates,
          deliveryAddress: { ...order.deliveryAddress, landmark: meta.area },
          specialInstructions: [meta.specialInstructions, meta.mealType + ' Slot (' + fee + ')']
            .filter(Boolean).join(' | ') })),
      send('customer', () => mail.sendHomemadeFoodOrderStatusUpdate(meta.customerEmail, details))
    ]);
  }
  const failed = active && (task.admin || task.customer);
  if (failed && task.attempts >= 4) console.error('Order receipt retries exhausted', order._id);
  const update = !failed ? { $unset: { receiptMail: 1 } }
    : task.attempts >= 4 ? { $unset: { 'receiptMail.due': 1 } }
    : { $set: { 'receiptMail.due': new Date(+now + [0,60000,300000,900000][task.attempts]) } };
  await Order.updateOne(claim, update, { timestamps: false });
}

function schedule(Order, mail, id) {
  const work = deliver(Order, mail, id).catch(error =>
    console.error('Order receipt worker failed', error.code || error.name));
  waitUntil(work);
}

// Recover interrupted or deferred jobs on traffic without polling on every read.
let nextCheck = 0;
function retryDue(Order, mail) {
  if (Date.now() < nextCheck) return;
  nextCheck = Date.now() + 15000;
  schedule(Order, mail);
}

module.exports = { schedule, retryDue, deliver };
