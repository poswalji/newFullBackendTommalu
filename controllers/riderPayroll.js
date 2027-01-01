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
      markedAt: mongoose.Schema.Types.Mixed,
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

const shiftDay = (date, n) =>
  new Date(Date.parse(date) + n * 86400000).toISOString().slice(0, 10);
function offset(month, n) {
  const d = new Date(month + '-01');
  d.setUTCMonth(d.getUTCMonth() + n);
  return d.toISOString().slice(0, 7);
}
function boundary(month, anchor) {
  const last = shiftDay(offset(month, 1) + '-01', -1);
  return [last, month + '-' + anchor].sort()[0];
}

// The delivered record is the attendance source. No second write in the delivery transaction.
// Group in Mongo so even a long uninterrupted streak only returns one row per day.
async function counts(assignedTo, from, until) {
  const range = {
    $gte: new Date(from + 'T00:00:00+05:30'),
    $lt: new Date(until + 'T00:00:00+05:30'),
  };
  function daily(Model, field, tiffin = false) {
    const fallback = tiffin
      ? { dateString: { $gte: from, $lt: until } }
      : { createdAt: range };
    const day = (value) => ({
      $dateToString: { date: value, format: '%Y-%m-%d', timezone: '+05:30' },
    });
    return Model.aggregate([
      {
        $match: {
          assignedTo,
          status: { $in: ['Delivered', 'delivered'] },
          ...(Model === Order ? { isSubscription: { $ne: true } } : {}),
          $or: [{ [field]: range }, { [field]: null, ...fallback }],
        },
      },
      {
        $group: {
          _id: {
            $ifNull: [
              day('$' + field),
              tiffin ? '$dateString' : day('$createdAt'),
            ],
          },
          n: { $sum: 1 },
        },
      },
    ]);
  }
  const rows = await Promise.all([
    daily(Order, 'deliveredTime'),
    daily(HomemadeFoodOrder, 'deliveredAt'),
    daily(DailyDelivery, 'deliveredAt', true),
  ]);
  const result = {};
  for (const { _id, n } of rows.flat())
    if (validDate(_id)) result[_id] = (result[_id] || 0) + n;
  return result;
}

function summary(record, orders) {
  const { revision, base } = record;
  const attendance = { ...record.attendance };
  const automatic = [];
  for (const date of Object.keys(orders)) {
    if (!attendance[date] || attendance[date] === 'Unmarked') {
      attendance[date] = 'Present';
      automatic.push(date);
    }
  }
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
    automatic,
    bonusDates,
    bonus,
    incentive,
    orders,
    entries,
    totals,
    balance,
  };
}

function change(record, body, by, start, today, end, orders) {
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
      date < start ||
      (kind !== 'Salary' && date > end)
    )
      invalid('Check date and joining date');
    if (kind === 'Attendance') {
      if (!['Present', 'Absent', 'Leave', 'Unmarked'].includes(status))
        invalid('Invalid attendance');
      record.attendance[date] = status;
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
    let { month } = req.params;
    const today = ist(new Date());
    const id = self ? req.deliveryBoy._id : req.params.id;
    if (
      !mongoose.isObjectIdOrHexString(id) ||
      (month !== 'current' &&
        (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month) || month > today.slice(0, 7)))
    )
      invalid('Invalid rider or month');
    const rider = await Rider.findById(id)
      .select('+joiningDate +monthlySalary')
      .lean();
    if (!rider || (self && !rider.isActive))
      throw new AppError('Rider unavailable', 404);

    const anchor = rider.joiningDate?.slice(-2) || '01';
    const now = today.slice(0, 7);
    const current = boundary(now, anchor) > today ? offset(now, -1) : now;
    if (month === 'current') month = current;
    const start = boundary(month, anchor);
    const end = shiftDay(boundary(offset(month, 1), anchor), -1);
    const beforeJoin = !!rider.joiningDate && start < rider.joiningDate;
    if (start > today) invalid('Cycle has not started');
    const prefix = rider._id + '-';
    const key = prefix + month;
    const from = rider.joiningDate || '2000-01-01';
    const until = shiftDay(end < today ? end : today, 1);
    const [records, delivered] = await Promise.all([
      Month.find({ _id: { $gte: prefix, $lte: prefix + offset(month, 1) } })
        .sort({ _id: 1 })
        .lean(),
      beforeJoin ? {} : counts(rider._id, from, until),
    ]);
    const saved = records.find((r) => r._id === key);
    const inCycle = (d) => d >= start && d < until;
    const orders = {},
      previous = {},
      attendance = {};
    for (const [day, count] of Object.entries(delivered)) {
      if (inCycle(day)) orders[day] = count;
      else if (day < start) previous[day] = 'Present';
    }
    // Existing attendance and advances belong to their actual dates. Salary payments
    // stay attached to the selected statement, including payments made in arrears.
    const entries = [],
      owners = new Map();
    for (const row of records) {
      for (const e of row.entries) {
        if (e.kind === 'Salary' ? row._id === key : inCycle(e.date)) {
          entries.push(e);
          owners.set(String(e._id), row);
        }
      }
    }
    // Apply the newest manual correction last. Unmarked restores automatic credit.
    const latest = {};
    for (const row of records) {
      for (const [day, status] of Object.entries(row.attendance || {})) {
        const stamp = row.markedAt?.[day] || 0;
        if (day < from || day >= until || latest[day] > stamp) continue;
        latest[day] = stamp;
        if (inCycle(day)) attendance[day] = status;
        else
          previous[day] =
            status === 'Unmarked' && delivered[day] ? 'Present' : status;
      }
    }
    const record = {
      revision: saved?.revision || 0,
      base:
        saved?.base ??
        (beforeJoin || rider.monthlySalary == null
          ? null
          : Math.round(rider.monthlySalary * 100)),
      entries,
      attendance,
      previous,
    };
    if (req.method === 'POST') {
      if (beforeJoin) invalid('Before joining date');
      if (
        (anchor !== '01' || req.body?.cycleStart) &&
        req.body?.cycleStart !== start
      )
        conflict();
      if (!saved && req.body?.baseSeen !== record.base) conflict();
      const body = req.body || {};
      change(record, body, req.user._id, start, today, end, orders);
      const owner = body.kind === 'Void' ? owners.get(body.id) : saved;
      const target = owner?._id || key;
      const revision = owner?.revision || 0;
      const updates = { updatedBy: req.user._id };
      if (target === key) {
        updates.base = record.base;
        if (body.kind === 'Attendance') {
          updates['attendance.' + body.date] = body.status;
          updates['markedAt.' + body.date] = Date.now();
        }
      }
      const op = { $set: updates, $inc: { revision: 1 } };
      if (body.kind === 'Void') updates.entries = owner.entries;
      else if (body.kind !== 'Base' && body.kind !== 'Attendance')
        op.$push = { entries: record.entries.at(-1) };
      try {
        const result = await Month.updateOne({ _id: target, revision }, op, {
          upsert: !owner,
        });
        if (!result.matchedCount && !result.upsertedCount) conflict();
        if (target === key) record.revision++;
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
        month,
        current,
        start,
        end,
        joiningDate: rider.joiningDate,
      },
    });
  });
exports.self = handler(true);
exports.admin = handler(false);
