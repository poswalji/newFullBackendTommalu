const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { remember } = require('../services/addressBook');
test('delivery phone, area, label slots and concurrent checkout retries', async (t) => {
  const db = await MongoMemoryServer.create({
    instance: { args: ['--nounixsocket'] },
  });
  t.after(async () => {
    await mongoose.disconnect();
    await db.stop();
  });
  await mongoose.connect(db.getUri());
  const User = require('../models/user');
  const { insertedId: id } = await User.collection.insertOne({
    phone: '9000000000',
    addresses: [],
  });
  const get = async () => (await User.findById(id).lean()).addresses;
  const a = { street: 'Room   5, Nims', city: 'Jaipur', pincode: '303002' };
  const save = (street, phone, label, area = 'Nims') =>
    remember(User, id, { ...a, street, area }, phone, label);
  await Promise.all([
    save(a.street, '9000000001', 'Home'),
    save('room 5', '9000000001', 'Home'),
  ]);
  assert.equal((await get()).length, 1);
  await save('Room 5', '9000000002', 'Home');
  await save('Room 5', '9000000003', 'Work', 'Achrol');
  await save('Room 7', '9000000004', 'Other');
  await save('Room 6', '9000000005', 'Other');
  const rows = await get();
  assert.equal(rows.length, 3);
  assert.deepEqual(
    rows.map((a) => a.phone),
    ['9000000002', '9000000003', '9000000005'],
  );
  assert.equal(rows[0].isDefault, true);
  assert.equal(rows[2].street, 'Room 6');
  assert.equal((await User.findById(id)).phone, '9000000000');
});
