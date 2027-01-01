const mongoose = require('mongoose');
const Rider = require('../models/deliveryBoy');
const Order = require('../models/orderSchema');
const { HomemadeFoodOrder } = require('../models/homemadeFood');
const DailyDelivery = require('../models/dailyDeliverySchema');
const wrap = require('../utils/asyncHandler');
const AppError = require('../utils/appError');

// A single atomic revision per rider/month, including corrections. All amounts in paise.
const Month = mongoose.model(
  'RiderPayroll',
  new mongoose.Schema(
    {
      _id: String,
      revision: Number,
      base: Number,
      attendance: mongoose.Schema.Types.Mixed,
      entries: [
        {
          kind: String,
          date: String,
          amount: Number,
          note: String,
          voided: Boolean,
          by: mongoose.Schema.Types.ObjectId,
          voidedBy: mongoose.Schema.Types.ObjectId,
          at: Date,
        },
      ],
      updatedBy: mongoose.Schema.Types.ObjectId,
    },
    { timestamps: true, minimize: false },
  ),
);

const ist = (date) => new Date(+date + 19800000).toISOString().slice(0, 10);
const validDate = (d) =>
  typeof d === 'string' &&
  /^20\d\d-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  new Date(d).toISOString().startsWith(d);
const invalid = (msg) => {
  throw new AppError(msg, 400);
};
const conflict = () => {
  throw new AppError(
    'Record changed. Reopen and check before saving again.',
    409,
  );
};

async function counts(assignedTo, month, today) {
  const start = new Date(month + '-01T00:00:00+05:30');
  const next = new Date(month + '-01T00:00:00Z');
  next.setUTCMonth(next.getUTCMonth() + 1);
  const end = new Date(+next - 19800000);
  const range = { $gte: start, $lt: end };
  const match = { assignedTo, status: { $in: ['Delivered', 'delivered'] } };
  // Older rows may only have a creation/service date.
  const [orders, legacy, tiffins] = await Promise.all([
    Order.find({
      ...match,
      isSubscription: { $ne: true },
      $or: [
        { deliveredTime: range },
        { deliveredTime: null, createdAt: range },
      ],
    })
      .select('deliveredTime createdAt')
      .lean(),
    HomemadeFoodOrder.find({
      ...match,
      $or: [{ deliveredAt: range }, { deliveredAt: null, createdAt: range }],
    })
      .select('deliveredAt createdAt')
      .lean(),
    DailyDelivery.find({
      ...match,
      $or: [
        { deliveredAt: range },
        {
          deliveredAt: null,
          dateString: {
            $gte: month + '-01',
            $lt: next.toISOString().slice(0, 10),
          },
        },
      ],
    })
      .select('deliveredAt dateString')
      .lean(),
  ]);
  const result = {};
  for (const row of [...orders, ...legacy, ...tiffins]) {
    const time = row.deliveredTime || row.deliveredAt || row.createdAt;
    const day = time ? ist(time) : row.dateString;
    if (day <= today && day.startsWith(month))
      result[day] = (result[day] || 0) + 1;
  }
  return result;
}

function summary(record, orders) {
  const { revision, base, attendance } = record;
  const present = Object.values(attendance).filter(
    (s) => s === 'Present',
  ).length;
  // Count non-overlapping blocks across calendar months, credit on day 30.
  const days = { ...record.previous, ...attendance };
  let streak = 0,
    last = 0;
  const bonusDates = [];
  for (const date of Object.keys(days).sort()) {
    if (days[date] !== 'Present') continue;
    const stamp = Date.parse(date);
    streak = stamp - last === 86400000 ? streak + 1 : 1;
    last = stamp;
    if (streak % 30 === 0 && attendance[date]) bonusDates.push(date);
  }
  const bonus = bonusDates.length * 50000;
  const incentive = Object.values(orders).filter((n) => n >= 41).length * 8000;
  const entries = record.entries.map(
    ({ _id, kind, date, amount, note, voided }) => ({
      id: _id,
      kind,
      date,
      amount,
      note,
      voided,
    }),
  );
  const totals = { Advance: 0, Salary: 0, Deduction: 0 };
  for (const e of entries) if (!e.voided) totals[e.kind] += e.amount;
  const balance =
    base == null
      ? null
      : base +
        bonus +
        incentive -
        totals.Advance -
        totals.Salary -
        totals.Deduction;
  return {
    revision,
    base,
    attendance,
    present,
    bonusDates,
    bonus,
    incentive,
    orders,
    entries,
    totals,
    balance,
  };
}

function change(record, body, by, month, today, joiningDate, orders) {
  const { revision, kind, date, status, amount, note = '', id } = body;
  if (revision !== record.revision) conflict();
  if (kind === 'Void') {
    const entry = record.entries.find((e) => String(e._id) === id);
    if (!entry || entry.voided) invalid('Select an active entry');
    entry.voided = true;
    entry.voidedBy = by;
    return;
  }
  if (kind !== 'Base') {
    if (
      !validDate(date) ||
      date > today ||
      date < joiningDate ||
      (kind !== 'Salary' && !date.startsWith(month)) ||
      date < month + '-01'
    )
      invalid('Check date and joining date');
    if (kind === 'Attendance') {
      if (!['Present', 'Absent', 'Leave', 'Unmarked'].includes(status))
        invalid('Invalid attendance');
      if (status === 'Unmarked') delete record.attendance[date];
      else record.attendance[date] = status;
      return;
    }
  }
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > 999999999999)
    invalid('Check amount');
  if (kind === 'Base') {
    record.base = amount;
    return;
  }
  if (
    !['Advance', 'Salary', 'Deduction'].includes(kind) ||
    !amount ||
    typeof note !== 'string' ||
    note.length > 120
  )
    invalid('Check entry');
  if (kind === 'Salary' && amount > (summary(record, orders).balance ?? 0))
    invalid('Salary exceeds balance. Check base salary and payments.');
  if (record.entries.length >= 500) invalid('Too many entries');
  record.entries.push({
    _id: new mongoose.Types.ObjectId(),
    kind,
    date,
    amount,
    note: note.trim(),
    by,
    at: new Date(),
  });
}

const handler = (self) =>
  wrap(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const { month } = req.params;
    const today = ist(new Date());
    const id = self ? req.deliveryBoy._id : req.params.id;
    if (
      !mongoose.isObjectIdOrHexString(id) ||
      !/^20\d\d-(0[1-9]|1[0-2])$/.test(month) ||
      month > today.slice(0, 7)
    )
      invalid('Invalid rider or month');
    const rider = await Rider.findById(id)
      .select('+joiningDate +monthlySalary')
      .lean();
    if (!rider || (self && !rider.isActive))
      throw new AppError('Rider unavailable', 404);
    const key = rider._id + '-' + month;
    const [saved, orders, history] = await Promise.all([
      Month.findById(key).lean(),
      counts(rider._id, month, today),
      Month.find({ _id: { $gte: rider._id + '-', $lt: key } })
        .select('attendance')
        .lean(),
    ]);
    const beforeJoin =
      rider.joiningDate && month < rider.joiningDate.slice(0, 7);
    const record = saved || {
      _id: key,
      revision: 0,
      attendance: {},
      entries: [],
      base:
        beforeJoin || rider.monthlySalary == null
          ? null
          : Math.round(rider.monthlySalary * 100),
    };
    record.previous = Object.assign(
      {},
      ...history.map((row) => row.attendance),
    );
    if (req.method === 'POST') {
      if (beforeJoin) invalid('Before joining month');
      if (!saved && req.body?.baseSeen !== record.base) conflict();
      change(
        record,
        req.body || {},
        req.user._id,
        month,
        today,
        rider.joiningDate || '',
        orders,
      );
      const { base, attendance, entries, revision } = record;
      try {
        const result = await Month.updateOne(
          { _id: key, revision },
          {
            $set: { base, attendance, entries, updatedBy: req.user._id },
            $inc: { revision: 1 },
          },
          { upsert: !saved },
        );
        if (!result.matchedCount && !result.upsertedCount) conflict();
        record.revision++;
      } catch (e) {
        if (e.code === 11000) conflict();
        throw e;
      }
    }
    res.json({
      success: true,
      data: {
        ...summary(record, orders),
        today,
        joiningDate: rider.joiningDate,
      },
    });
  });
exports.self = handler(true);
exports.admin = handler(false);
