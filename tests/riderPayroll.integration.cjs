const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');

test('rider payroll access, IST thresholds, concurrent edits and corrections', async (t) => {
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
    joiningDate: '2025-12-01',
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
  const url = '/riders/' + id + '/payroll/2025-12';
  const own = '/riders/me/payroll/2025-12';
  const read = () =>
    request(app)
      .get(own + '?id=' + admin)
      .set('Authorization', token);
  const save = (revision, body) =>
    request(app)
      .post(url)
      .set('Authorization', auth)
      .send({ revision, baseSeen: 700050, ...body });
  await request(app).get(own).expect(401);
  await request(app).post(url).set('Authorization', token).send({}).expect(401);
  const assignedTo = new mongoose.Types.ObjectId(id);
  const deliveredTime = new Date('2025-11-30T18:30Z');
  const order = { assignedTo, deliveredTime, status: 'Delivered' };
  await require('../models/orderSchema').collection.insertMany([
    ...Array.from({ length: 39 }, () => ({ ...order })),
    { ...order, isSubscription: true },
    { ...order, status: 'Cancelled' },
    { ...order, assignedTo: admin },
    { ...order, deliveredTime: new Date(+deliveredTime - 1) },
  ]);
  await require('../models/homemadeFood').HomemadeFoodOrder.collection.insertOne(
    { assignedTo, status: 'delivered', deliveredAt: deliveredTime },
  );
  const first = (await read().expect(200)).body.data;
  assert.equal(first.incentive, 0);
  assert.equal(first.orders['2025-12-01'], 40);
  await require('../models/dailyDeliverySchema').collection.insertOne({
    assignedTo,
    status: 'delivered',
    dateString: '2025-12-01',
  });
  const date = '2025-12-01';
  await save(0, { kind: 'Advance', amount: -1, date }).expect(400);
  await save(0, {
    kind: 'Attendance',
    date: '2025-12-32',
    status: 'Present',
  }).expect(400);
  for (let i = 1; i <= 30; i++) {
    const res = await save(i - 1, {
      kind: 'Attendance',
      date: '2025-12-' + String(i).padStart(2, '0'),
      status: 'Present',
    }).expect(200);
    assert.equal(res.body.data.bonus, i === 30 ? 50000 : 0);
  }
  const advance = { kind: 'Advance', amount: 100000, date };
  const pair = await Promise.all([save(30, advance), save(30, advance)]);
  assert.deepEqual(pair.map((x) => x.status).sort(), [200, 409]);
  const current = (await read()).body.data;
  assert.equal(current.incentive, 8000);
  assert.equal(current.balance, 658050);
  await save(31, { kind: 'Salary', date, amount: 658051 }).expect(400);
  await save(31, { kind: 'Salary', date: '2026-01-01', amount: 658050 }).expect(
    200,
  );
  assert.equal((await read()).body.data.balance, 0);
  await save(32, { kind: 'Void', id: current.entries[0].id }).expect(200);
  assert.equal((await read()).body.data.balance, 100000);
  await save(33, { kind: 'Attendance', date, status: 'Absent' }).expect(200);
  assert.equal((await read()).body.data.balance, 50000);

  const jan = url.replace('2025-12', '2026-01');
  async function january(revision, date) {
    return (
      await request(app)
        .post(jan)
        .set('Authorization', auth)
        .send({
          revision,
          baseSeen: 700050,
          kind: 'Attendance',
          date,
          status: 'Present',
        })
        .expect(200)
    ).body.data;
  }
  assert.equal((await january(0, '2026-01-01')).bonus, 0);
  await save(34, {
    kind: 'Attendance',
    date: '2025-12-31',
    status: 'Present',
  }).expect(200);
  assert.equal((await january(1, '2026-01-02')).bonus, 0);
  await save(35, {
    kind: 'Attendance',
    date: '2025-12-02',
    status: 'Leave',
  }).expect(200);
  assert.deepEqual((await january(2, '2026-01-03')).bonusDates, ['2026-01-01']);
});
