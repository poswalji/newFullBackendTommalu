// Monetary inputs are rupees. Round fractional meal shares once per day.
const paise = n => Math.max(0, Math.round(Number(n || 0) * 100));
const lower = value => String(value || '').toLowerCase();
const inDay = (date, range) => date != null && (!range.$gte || date >= range.$gte) && (!range.$lt || date < range.$lt);

function dashboardSales(orders, deliveries, plans, day, range) {
    let regular = 0, tiffin = 0, meals = 0, missing = 0;
    let regularPaid = 0, tiffinPaid = 0;
    for (const order of orders) {
        const status = lower(order.status);
        const payment = lower(order.paymentStatus);
        if (order.isSubscription || order.metadata?.isSubscription ||
            ['refunded','failed'].includes(payment) ||
            ['cancelled','rejected','failed','payment_failed','refund_completed','refund_initiated'].includes(status)) continue;
        const net = Math.max(0, paise(order.finalPrice ?? order.finalAmount ?? order.totalAmount) - paise(order.refundAmount));
        const delivered = order.deliveredTime || order.deliveredAt || order.createdAt;
        if (status === 'delivered' && inDay(delivered, range)) regular += net;
        // Customer payment, not a second collection when a rider hands over cash.
        const receipt = order.paymentMethod === 'cash_on_delivery' ? delivered : order.createdAt;
        if (['paid','received'].includes(payment) && inDay(receipt, range)) regularPaid += net;
    }

    const byId = new Map(plans.map(p => [String(p._id), p]));
    for (const p of byId.values()) {
        if (!inDay(p.createdAt, range)) continue;
        const state = lower(p.paymentStatus);
        if (state === 'paid') tiffinPaid += paise(p.amountReceived ?? p.price);
        else if (state === 'partial') tiffinPaid += paise(p.amountReceived);
    }
    const seen = new Set();
    for (const d of deliveries) {
        if (d.status !== 'delivered') continue;
        const delivered = d.deliveredAt || new Date(d.dateString + 'T00:00:00+05:30');
        if (!Number.isFinite(+delivered) || !inDay(delivered, range)) continue;
        const key = [d.subscriptionId, d.dateString, d.slot].join('/');
        if (seen.has(key)) continue;
        seen.add(key);
        const p = byId.get(String(d.subscriptionId));
        const qty = d.quantity ?? p?.quantity ?? 1;
        if (!p || !Number.isFinite(p.price) || p.price < 0 || !(p.duration > 0) ||
            !((p.quantity ?? 1) > 0) || !(qty > 0) || !['lunch','dinner','both'].includes(p.planType) ||
            (p.planType !== 'both' && p.planType !== d.slot)) {
            missing++;
            continue;
        }
        const contracted = p.duration * (p.quantity ?? 1) * (p.planType === 'both' ? 2 : 1);
        tiffin += paise(p.price) * qty / contracted;
        meals += qty;
    }
    tiffin = Math.round(tiffin);
    return {
        regularOrderSales: regular / 100, tiffinSales: tiffin / 100, totalSales: (regular + tiffin) / 100,
        regularCollection: regularPaid / 100, tiffinCollection: tiffinPaid / 100,
        totalCollection: (regularPaid + tiffinPaid) / 100, deliveredTiffinMeals: meals, unpricedStops: missing
    };
}
module.exports = dashboardSales;
