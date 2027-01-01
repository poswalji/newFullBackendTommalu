const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

test('joining cycles, automatic attendance, overrides and existing advances', async (t) => {
  process.env.JWT_SECRET = require('crypto').randomUUID();
  const db = await MongoMemoryServer.create({
    instance: { args: ['--nounixsocket'] },
  });
  t.after(async () => {
    await mongoose.disconnect();
    await db.stop();
  });
  await mongoose.connect(db.getUri());
  const app = express()
    .use(express.json())
    .use('/riders', require('../routes/deliveryBoyRoutes'))
    .use((e, req, res, next) =>
      res.status(e.statusCode || 500).json({ message: e.message }),
    );
  const Rider = require('../models/deliveryBoy');
  const admin = new mongoose.Types.ObjectId();
  await require('../models/user').collection.insertOne({
    _id: admin,
    role: 'admin',
    email: 'qa@example.test',
  });
  const auth = 'Bearer ' + jwt.sign({ id: admin }, process.env.JWT_SECRET);
  const credentials = { phone: '9000000001', password: 'only-fixture' };
  const fields = {
    monthlySalary: 7000.5,
    shift: 'Dinner',
    joiningDate: '2025-01-10',
    employmentStatus: 'Active',
  };
  const created = await request(app)
    .post('/riders')
    .set('Authorization', auth)
    .send({ name: 'Fixture', ...credentials, ...fields })
    .expect(201);
  const id = created.body.data._id;
  const login = () => request(app).post('/riders/login').send(credentials);
  const session = await login().expect(200);
  const token = 'Bearer ' + session.body.token;
  const own = async (month) =>
    (
      await request(app)
        .get('/riders/me/payroll/' + month)
        .set('Authorization', token)
        .expect(200)
    ).body.data;
  const post = (month, data) =>
    request(app)
      .post('/riders/' + id + '/payroll/' + month)
      .set('Authorization', auth)
      .send(data);
  const assignedTo = new mongoose.Types.ObjectId(id);
  const delivery = (date) => ({
    assignedTo,
    status: 'Delivered',
    deliveredTime: new Date(date + 'T00:05:00+05:30'),
  });
  const orders = require('../models/orderSchema').collection;
  const days = Array.from({ length: 60 }, (_, i) =>
    new Date(Date.UTC(2025, 0, 10 + i)).toISOString().slice(0, 10),
  );
  await orders.insertMany([
    ...days.map(delivery),
    delivery(days[0]),
    delivery('2025-01-09'),
    { ...delivery('2025-03-12'), status: 'Cancelled' },
  ]);
  const Payroll = mongoose.model('RiderPayroll');
  await Payroll.create({
    _id: id + '-2025-02',
    revision: 1,
    base: 700050,
    attendance: { '2025-02-01': 'Leave' },
    entries: [
      { kind: 'Advance', date: '2025-02-02', amount: 10000 },
      { kind: 'Salary', date: '2025-03-12', amount: 100000 },
    ],
  });
  const jan = await own('2025-01');
  assert.equal(jan.start, '2025-01-10');
  assert.equal(jan.end, '2025-02-09');
  assert.equal(jan.present, 30);
  assert.equal(jan.orders[days[0]], 2);
  assert.equal(jan.bonus, 0);
  assert.equal(jan.balance, 690050);
  assert.equal(jan.entries.length, 1);
  const mark = {
    kind: 'Attendance',
    status: 'Unmarked',
    date: '2025-02-01',
    baseSeen: 700050,
    revision: 0,
    cycleStart: jan.start,
  };
  await post('2025-01', { ...mark, date: '2025-02-10' }).expect(400);
  await post('2025-01', { ...mark, cycleStart: '2025-01-01' }).expect(409);
  await post('2025-01', mark).expect(200);
  const updated = await own('2025-01');
  assert.equal(updated.automatic.length, 31);
  assert.deepEqual(updated.bonusDates, ['2025-02-08']);
  await post('2025-01', {
    kind: 'Void',
    id: jan.entries[0].id,
    revision: 1,
    cycleStart: jan.start,
  }).expect(200);
  assert.equal((await own('2025-01')).balance, 750050);
  const feb = await own('2025-02');
  assert.equal(feb.start, '2025-02-10');
  assert.equal(feb.end, '2025-03-09');
  assert.equal(feb.entries.length, 1);
  assert.equal(feb.present, 28);
  assert.equal(feb.bonus, 0);
  const march = await own('2025-03');
  assert.deepEqual(march.bonusDates, ['2025-03-10']);
  assert.equal(march.present, 1);
  await post('2025-01', { ...mark, revision: 1, status: 'Absent' }).expect(200);
  assert.equal((await own('2025-01')).bonus, 0);
  const current = await own('current');
  assert(current.start <= current.today && current.end >= current.today);
  const edit = (joiningDate) =>
    request(app)
      .put('/riders/' + id)
      .set('Authorization', auth)
      .send({ joiningDate })
      .expect(200);
  await edit('2024-01-31');
  assert.equal((await own('2024-01')).end, '2024-02-28');
  assert.equal((await own('2024-02')).start, '2024-02-29');
  assert.equal((await own('2025-02')).start, '2025-02-28');
  assert.equal((await own('2025-02')).end, '2025-03-30');
  await edit(null);
  assert.equal((await own('2025-02')).start, '2025-02-01');
});
